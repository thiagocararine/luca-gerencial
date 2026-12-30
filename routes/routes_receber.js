// routes/routes_receber.js
// Contas a Receber — conferência dos títulos em aberto no ERP (sei), só leitura.
// Reproduz as regras do app "Contas a Pagar e Receber" do Qlik Sense:
//  - título em aberto = receber.rc_status vazio (cancelado e baixado ficam de fora);
//  - formas Boleto e Carteira (rc_formap);
//  - sem clientes funcionários (clientes.cl_seguim 'FUNCIONARIO' / 'FUNCIONARIO MENDES');
//  - sem as contas internas (códigos de cliente fixos, abaixo);
//  - só títulos lançados nos últimos 700 dias (filtro de carga do Qlik);
//  - vencido = vencimento antes de hoje.
// Cada regra pode ser desligada na tela; o que ela tira aparece contado à parte.

const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const { authenticateToken } = require('../middlewares');
const dbConfig = require('../dbConfig');

const seiPool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE_SEI,
    charset: 'utf8mb4',
    timezone: 'local',
    dateStrings: true
});
const gerencialPool = mysql.createPool(dbConfig);

const FILIAIS = {
    TNASC: 'Parada Angélica',
    LCMAT: 'Nova Campinas',
    LUCAM: 'Santa Cruz',
    VMNAF: 'Piabetá'
};
const FORMAS_PADRAO = ['06-Boleto', '07-Carteira'];
const CONTAS_INTERNAS = ['1-MARTS', '6410-MARTS', '77993-TNASC', '30867-TNASC', '74586-LUCAM', '76002-VMNAF', '11163-LUCAM'];
const SEGUIMENTOS_FUNCIONARIO = ['FUNCIONARIO', 'FUNCIONARIO MENDES'];
const DIAS_LANCAMENTO_QLIK = 700;
const MAX_TITULOS = 20000;
const FAIXAS = [
    { ate: 0, nome: 'A vencer' },
    { ate: 30, nome: '1 a 30 dias' },
    { ate: 60, nome: '31 a 60 dias' },
    { ate: 90, nome: '61 a 90 dias' },
    { ate: 180, nome: '91 a 180 dias' },
    { ate: 365, nome: '181 a 365 dias' },
    { ate: Infinity, nome: 'Mais de 1 ano' }
];

// Mesmo padrão de permissão do Contas a Pagar (routes_financeiro.js).
const checkPerm = (permNecessaria) => async (req, res, next) => {
    try {
        const [userRows] = await gerencialPool.query(
            `SELECT u.id_perfil, pa.nome_perfil FROM cad_user u JOIN perfis_acesso pa ON u.id_perfil = pa.id WHERE u.ID = ?`,
            [req.user.userId]
        );
        if (!userRows.length) return res.status(403).json({ error: 'Usuário não encontrado ou sem perfil associado.' });
        const { id_perfil, nome_perfil } = userRows[0];
        if (['Administrador', 'Financeiro'].includes(nome_perfil)) return next();
        const [permRows] = await gerencialPool.query(
            `SELECT 1 FROM perfil_permissoes WHERE id_perfil = ? AND nome_modulo = ? AND permitido = 1`,
            [id_perfil, permNecessaria]
        );
        if (permRows.length) return next();
        return res.status(403).json({ error: 'Acesso negado. Contate o administrador.' });
    } catch (e) {
        console.error('[Receber] erro de permissão:', e);
        res.status(500).json({ error: 'Falha interna na verificação de segurança.' });
    }
};

const lista = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
const dataOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
const centavos = v => Math.round(Number(v || 0) * 100) / 100;
const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

function hojeLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function diasEntre(de, ate) {
    if (!de || de.startsWith('0000')) return 0;
    return Math.round((new Date(`${ate}T12:00:00`) - new Date(`${de}T12:00:00`)) / 86400000);
}

function nomeFilial(cod) {
    return FILIAIS[cod] || `${cod} (antiga)`;
}

// Chave para juntar o mesmo cliente nas várias filiais: o código do cliente muda por filial
// ("16788-TPANG"), o CPF/CNPJ não.
function chaveCliente(t) {
    const doc = String(t.cpf_cnpj || '').replace(/\D/g, '');
    if (doc.length >= 11) return `doc:${doc}`;
    return `cod:${String(t.cod_cliente || '').trim() || semAcento(t.cliente)}`;
}

// GET /api/receber/opcoes — filiais atuais e formas de pagamento que existem em títulos em aberto.
// As filiais antigas do ERP (códigos sem loja hoje) não entram na tela.
router.get('/opcoes', authenticateToken, checkPerm('fin_receber_view'), async (req, res) => {
    try {
        const [formas] = await seiPool.query(
            `SELECT rc_formap AS forma, COUNT(*) AS n FROM receber WHERE rc_status = '' GROUP BY rc_formap ORDER BY rc_formap`
        );
        res.json({
            formas: formas.filter(f => f.forma).map(f => ({ valor: f.forma, nome: f.forma.replace(/^\d+-/, ''), padrao: FORMAS_PADRAO.includes(f.forma) })),
            filiais: Object.entries(FILIAIS).map(([cod, nome]) => ({ cod, nome })),
            regras: { contas_internas: CONTAS_INTERNAS, seguimentos_funcionario: SEGUIMENTOS_FUNCIONARIO, dias_lancamento: DIAS_LANCAMENTO_QLIK }
        });
    } catch (e) {
        console.error('[Receber] erro ao listar opções:', e);
        res.status(500).json({ error: 'Erro ao carregar as opções do ERP.' });
    }
});

const COLUNAS = `r.rc_regist AS id, r.rc_indefi AS filial, r.rc_formap AS forma, r.rc_formar AS forma_receb, r.rc_origem AS origem,
    r.rc_ndocum AS documento, r.rc_nparce AS parcela, r.rc_clcodi AS cod_cliente,
    r.rc_clnome AS cliente, r.rc_clfant AS fantasia, r.rc_cpfcnp AS cpf_cnpj,
    r.rc_dtlanc AS emissao, r.rc_vencim AS vencimento, r.rc_dtbaix AS pagamento, r.rc_vlorin AS valor_original,
    r.rc_apagar AS valor_aberto, r.rc_vlbaix AS valor_baixa, r.rc_compro AS compro, r.rc_notafi AS nota, r.rc_vended AS vendedor,
    c.cl_seguim AS seguimento, c.cl_telef1 AS telefone, c.cl_bairro AS bairro, c.cl_cidade AS cidade`;

const dataReal = v => (v && !String(v).startsWith('0000') ? String(v).slice(0, 10) : null);
const nomeForma = f => String(f || '').replace(/^\d+-/, '');
const faixaDe = dias => (FAIXAS.find(f => dias <= f.ate) || FAIXAS[FAIXAS.length - 1]).nome;

// Recebimento (origem 'R'): rc_compro lista os títulos quitados,
// "doc/parc;DD/MM/AAAA;valor;...;forma original|..." (valor no formato 1,234.56).
function titulosDoRecebimento(compro) {
    const itens = [];
    for (const parte of String(compro || '').split('|')) {
        const campos = parte.split(';');
        if (campos.length < 3 || !campos[0]) continue;
        const m = String(campos[1] || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        itens.push({
            documento: campos[0].trim(),
            data: m ? `${m[3]}-${m[2]}-${m[1]}` : null,
            valor: centavos(String(campos[2] || '0').replace(/,/g, '')),
            forma: String(campos[4] || '').trim()
        });
    }
    return itens;
}

function dadosCliente(r) {
    const cod = String(r.cod_cliente || '').trim();
    const seg = semAcento(r.seguimento).trim();
    return {
        cod_cliente: cod,
        cliente: String(r.cliente || '').trim(),
        fantasia: String(r.fantasia || '').trim(),
        cpf_cnpj: String(r.cpf_cnpj || '').trim(),
        chave_cliente: chaveCliente(r),
        funcionario: SEGUIMENTOS_FUNCIONARIO.includes(seg),
        interno: CONTAS_INTERNAS.includes(cod),
        telefone: String(r.telefone || '').trim(),
        bairro: String(r.bairro || '').trim(),
        cidade: String(r.cidade || '').trim()
    };
}

// GET /api/receber/titulos
//   filiais=TNASC,LCMAT  formas=06-Boleto,07-Carteira
//   situacao=todos|vencido|a_vencer (em aberto) ou pagos (liquidados no período)
//   tipoData=vencimento|lancamento|pagamento  dataIni, dataFim (AAAA-MM-DD)
//   cliente=parte do nome, CPF/CNPJ ou código
//   semFuncionarios=1  semInternos=1  ultimos700=1   (regras do Qlik; 0 desliga)
router.get('/titulos', authenticateToken, checkPerm('fin_receber_view'), async (req, res) => {
    const q = req.query;
    const filiais = lista(q.filiais).filter(c => FILIAIS[c]);
    const filiaisUsar = filiais.length ? filiais : Object.keys(FILIAIS);
    const formas = lista(q.formas).length ? lista(q.formas) : FORMAS_PADRAO;
    const situacao = ['vencido', 'a_vencer', 'pagos'].includes(q.situacao) ? q.situacao : 'todos';
    const pagos = situacao === 'pagos';
    let tipoData = ['vencimento', 'lancamento', 'pagamento'].includes(q.tipoData) ? q.tipoData : 'vencimento';
    if (pagos) tipoData = 'pagamento';
    if (!pagos && tipoData === 'pagamento') return res.status(400).json({ error: 'Data de pagamento só vale para títulos pagos.' });
    // Compatível com a primeira versão da tela (vencIni/vencFim).
    const dataIni = dataOk(q.dataIni) || (tipoData === 'vencimento' ? dataOk(q.vencIni) : null);
    const dataFim = dataOk(q.dataFim) || (tipoData === 'vencimento' ? dataOk(q.vencFim) : null);
    if (pagos && (!dataIni || !dataFim)) return res.status(400).json({ error: 'Informe o período de pagamento (de/até).' });
    if (pagos && diasEntre(dataIni, dataFim) > 400) return res.status(400).json({ error: 'Para títulos pagos, use um período de até 400 dias.' });
    const regra = nome => q[nome] !== '0';
    const hoje = hojeLocal();

    const campoData = { vencimento: 'r.rc_vencim', lancamento: 'r.rc_dtlanc', pagamento: 'r.rc_dtbaix' }[tipoData];
    const filtroComum = (cond, params) => {
        cond.push('r.rc_indefi IN (?)'); params.push(filiaisUsar);
        if (dataIni) { cond.push(`${campoData} >= ?`); params.push(dataIni); }
        if (dataFim) { cond.push(`${campoData} <= ?`); params.push(dataFim); }
        if (busca.length) {
            const termo = `%${busca[0].replace(/[%_]/g, '')}%`;
            cond.push(`(r.rc_clnome LIKE ? OR r.rc_clfant LIKE ? OR r.rc_clcodi LIKE ?
                       OR REPLACE(REPLACE(REPLACE(r.rc_cpfcnp, '.', ''), '-', ''), '/', '') LIKE ?)`);
            params.push(termo, termo, termo, `%${busca[0].replace(/\D/g, '') || '#'}%`);
        }
    };
    // Busca de cliente: a primeira palavra já filtra no banco; a conferência fina (todas as
    // palavras, sem acento) é feita abaixo.
    const busca = semAcento(q.cliente).split(/\s+/).filter(Boolean);
    const consultar = async (cond, params) => {
        const [rows] = await seiPool.query(
            `SELECT ${COLUNAS} FROM receber r LEFT JOIN clientes c ON c.cl_codigo = r.rc_clcodi
             WHERE ${cond.join(' AND ')} ORDER BY ${campoData}, r.rc_clnome LIMIT ?`,
            [...params, MAX_TITULOS + 1]
        );
        return rows;
    };

    try {
        let linhas = [];
        let truncado = false;
        if (!pagos) {
            const cond = [`r.rc_status = ''`, 'r.rc_formap IN (?)'];
            const params = [formas];
            filtroComum(cond, params);
            if (regra('ultimos700')) { cond.push('r.rc_dtlanc > DATE_SUB(CURDATE(), INTERVAL ? DAY)'); params.push(DIAS_LANCAMENTO_QLIK); }
            if (situacao === 'vencido') cond.push('r.rc_vencim < CURDATE()');
            if (situacao === 'a_vencer') cond.push('r.rc_vencim >= CURDATE()');
            const rows = await consultar(cond, params);
            truncado = rows.length > MAX_TITULOS;
            for (const r of rows.slice(0, MAX_TITULOS)) {
                const venc = dataReal(r.vencimento);
                const vencido = !!venc && venc < hoje;
                const dias = vencido ? diasEntre(venc, hoje) : 0;
                linhas.push({
                    r, id: String(r.id), forma: r.forma, documento: `${String(r.documento || '').trim()}/${String(r.parcela || '').trim()}`,
                    emissao: dataReal(r.emissao), vencimento: venc, pagamento: null, recebido_via: '',
                    dias_atraso: dias, situacao: vencido ? 'Vencido' : 'A vencer', faixa: faixaDe(dias),
                    valor_original: centavos(r.valor_original), valor: centavos(r.valor_aberto)
                });
            }
        } else {
            // 1) Baixa direta do título (status 2), por exemplo boleto pago no banco.
            const c1 = [`r.rc_status = '2'`, 'r.rc_formap IN (?)', `NOT (r.rc_origem = 'R' AND r.rc_compro LIKE '%;%')`];
            const p1 = [formas];
            filtroComum(c1, p1);
            // 2) Recebimento no caixa (origem R): quita títulos listados em rc_compro; o título
            //    original fica com status 4 ("Cancelado para Desmembramento").
            const c2 = [`r.rc_origem = 'R'`, `r.rc_status IN ('1', '2')`, `r.rc_compro LIKE '%;%'`];
            const p2 = [];
            filtroComum(c2, p2);
            const [diretos, recebimentos] = await Promise.all([consultar(c1, p1), consultar(c2, p2)]);
            truncado = diretos.length > MAX_TITULOS || recebimentos.length > MAX_TITULOS;
            const item = (r, extra) => {
                const venc = extra.vencimento;
                const pag = dataReal(r.pagamento);
                const dias = venc && pag && pag > venc ? diasEntre(venc, pag) : 0;
                return {
                    r, emissao: dataReal(r.emissao), pagamento: pag, recebido_via: nomeForma(r.forma_receb),
                    dias_atraso: dias, situacao: dias ? 'Pago com atraso' : 'Pago em dia', faixa: dias ? faixaDe(dias) : 'Em dia', ...extra
                };
            };
            for (const r of diretos.slice(0, MAX_TITULOS)) {
                linhas.push(item(r, {
                    id: String(r.id), forma: r.forma, documento: `${String(r.documento || '').trim()}/${String(r.parcela || '').trim()}`,
                    vencimento: dataReal(r.vencimento), valor_original: centavos(r.valor_original), valor: centavos(r.valor_baixa)
                }));
            }
            for (const r of recebimentos.slice(0, MAX_TITULOS)) {
                titulosDoRecebimento(r.compro).forEach((t, i) => {
                    if (!formas.includes(t.forma)) return;
                    linhas.push(item(r, {
                        id: `${r.id}-${i}`, forma: t.forma, documento: t.documento, vencimento: t.data,
                        valor_original: t.valor, valor: t.valor, emissao: null
                    }));
                });
            }
            linhas.sort((a, b) => String(a.pagamento).localeCompare(String(b.pagamento)) || String(a.r.cliente).localeCompare(String(b.r.cliente)));
        }

        const excluidos = { funcionarios: { qtd: 0, valor: 0 }, internos: { qtd: 0, valor: 0 } };
        const titulos = [];
        for (const l of linhas) {
            const cli = dadosCliente(l.r);
            if (busca.length) {
                const alvo = semAcento(`${cli.cliente} ${cli.fantasia} ${cli.cod_cliente} ${cli.cpf_cnpj} ${cli.cpf_cnpj.replace(/\D/g, '')}`);
                if (!busca.every(p => alvo.includes(p))) continue;
            }
            if (regra('semInternos') && cli.interno) {
                excluidos.internos.qtd += 1; excluidos.internos.valor = centavos(excluidos.internos.valor + l.valor);
                continue;
            }
            if (regra('semFuncionarios') && cli.funcionario) {
                excluidos.funcionarios.qtd += 1; excluidos.funcionarios.valor = centavos(excluidos.funcionarios.valor + l.valor);
                continue;
            }
            const { r, valor, ...resto } = l;
            titulos.push({
                ...resto, ...cli,
                filial: r.filial, filial_nome: nomeFilial(r.filial), origem: r.origem,
                forma_nome: nomeForma(l.forma), nota: String(r.nota || '').trim(), vendedor: String(r.vendedor || '').trim(),
                valor_aberto: valor
            });
        }
        res.json({ hoje, modo: pagos ? 'pagos' : 'aberto', tipoData, titulos, excluidos, truncado, limite: MAX_TITULOS, faixas: pagos ? ['Em dia', ...FAIXAS.slice(1).map(f => f.nome)] : FAIXAS.map(f => f.nome) });
    } catch (e) {
        console.error('[Receber] erro ao buscar títulos:', e);
        res.status(500).json({ error: 'Erro ao buscar os títulos no ERP.' });
    }
});

module.exports = router;
module.exports._interno = { chaveCliente, titulosDoRecebimento, CONTAS_INTERNAS, FILIAIS };
