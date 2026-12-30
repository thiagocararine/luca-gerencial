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

// GET /api/receber/opcoes — filiais e formas que existem em títulos em aberto.
router.get('/opcoes', authenticateToken, checkPerm('fin_receber_view'), async (req, res) => {
    try {
        const [formas] = await seiPool.query(
            `SELECT rc_formap AS forma, COUNT(*) AS n FROM receber WHERE rc_status = '' GROUP BY rc_formap ORDER BY rc_formap`
        );
        const [filiais] = await seiPool.query(
            `SELECT rc_indefi AS cod, COUNT(*) AS n FROM receber WHERE rc_status = '' AND rc_formap IN (?) GROUP BY rc_indefi`,
            [FORMAS_PADRAO]
        );
        const ordem = Object.keys(FILIAIS);
        res.json({
            formas: formas.filter(f => f.forma).map(f => ({ valor: f.forma, nome: f.forma.replace(/^\d+-/, ''), padrao: FORMAS_PADRAO.includes(f.forma) })),
            filiais: filiais
                .map(f => ({ cod: f.cod, nome: nomeFilial(f.cod), atual: !!FILIAIS[f.cod] }))
                .sort((a, b) => (ordem.indexOf(a.cod) + 1 || 99) - (ordem.indexOf(b.cod) + 1 || 99) || a.cod.localeCompare(b.cod)),
            regras: { contas_internas: CONTAS_INTERNAS, seguimentos_funcionario: SEGUIMENTOS_FUNCIONARIO, dias_lancamento: DIAS_LANCAMENTO_QLIK }
        });
    } catch (e) {
        console.error('[Receber] erro ao listar opções:', e);
        res.status(500).json({ error: 'Erro ao carregar as opções do ERP.' });
    }
});

// GET /api/receber/titulos
//   filiais=TNASC,LCMAT  formas=06-Boleto,07-Carteira  situacao=todos|vencido|a_vencer
//   vencIni, vencFim, lancIni, lancFim (AAAA-MM-DD)  cliente=parte do nome, CPF/CNPJ ou código
//   semFuncionarios=1  semInternos=1  ultimos700=1   (regras do Qlik; 0 desliga)
router.get('/titulos', authenticateToken, checkPerm('fin_receber_view'), async (req, res) => {
    const q = req.query;
    const filiais = lista(q.filiais);
    const formas = lista(q.formas).length ? lista(q.formas) : FORMAS_PADRAO;
    const situacao = ['vencido', 'a_vencer'].includes(q.situacao) ? q.situacao : 'todos';
    const regra = nome => q[nome] !== '0';
    const hoje = hojeLocal();

    const cond = [`r.rc_status = ''`, 'r.rc_formap IN (?)'];
    const params = [formas];
    if (filiais.length) { cond.push('r.rc_indefi IN (?)'); params.push(filiais); }
    if (dataOk(q.vencIni)) { cond.push('r.rc_vencim >= ?'); params.push(q.vencIni); }
    if (dataOk(q.vencFim)) { cond.push('r.rc_vencim <= ?'); params.push(q.vencFim); }
    if (dataOk(q.lancIni)) { cond.push('r.rc_dtlanc >= ?'); params.push(q.lancIni); }
    if (dataOk(q.lancFim)) { cond.push('r.rc_dtlanc <= ?'); params.push(q.lancFim); }
    if (regra('ultimos700')) { cond.push('r.rc_dtlanc > DATE_SUB(CURDATE(), INTERVAL ? DAY)'); params.push(DIAS_LANCAMENTO_QLIK); }
    if (situacao === 'vencido') cond.push('r.rc_vencim < CURDATE()');
    if (situacao === 'a_vencer') cond.push('r.rc_vencim >= CURDATE()');
    // Busca de cliente: a primeira palavra já filtra no banco; a conferência fina (todas as
    // palavras, sem acento) é feita abaixo.
    const busca = semAcento(q.cliente).split(/\s+/).filter(Boolean);
    if (busca.length) {
        const termo = `%${busca[0].replace(/[%_]/g, '')}%`;
        cond.push(`(r.rc_clnome LIKE ? OR r.rc_clfant LIKE ? OR r.rc_clcodi LIKE ?
                   OR REPLACE(REPLACE(REPLACE(r.rc_cpfcnp, '.', ''), '-', ''), '/', '') LIKE ?)`);
        params.push(termo, termo, termo, `%${busca[0].replace(/\D/g, '') || '#'}%`);
    }

    try {
        const [rows] = await seiPool.query(
            `SELECT r.rc_regist AS id, r.rc_indefi AS filial, r.rc_formap AS forma, r.rc_origem AS origem,
                    r.rc_ndocum AS documento, r.rc_nparce AS parcela, r.rc_clcodi AS cod_cliente,
                    r.rc_clnome AS cliente, r.rc_clfant AS fantasia, r.rc_cpfcnp AS cpf_cnpj,
                    r.rc_dtlanc AS emissao, r.rc_vencim AS vencimento, r.rc_vlorin AS valor_original,
                    r.rc_apagar AS valor_aberto, r.rc_notafi AS nota, r.rc_vended AS vendedor,
                    c.cl_seguim AS seguimento, c.cl_telef1 AS telefone, c.cl_bairro AS bairro, c.cl_cidade AS cidade
             FROM receber r
             LEFT JOIN clientes c ON c.cl_codigo = r.rc_clcodi
             WHERE ${cond.join(' AND ')}
             ORDER BY r.rc_vencim, r.rc_clnome
             LIMIT ?`,
            [...params, MAX_TITULOS + 1]
        );
        const truncado = rows.length > MAX_TITULOS;
        if (truncado) rows.length = MAX_TITULOS;

        const excluidos = { funcionarios: { qtd: 0, valor: 0 }, internos: { qtd: 0, valor: 0 } };
        const titulos = [];
        for (const r of rows) {
            const cod = String(r.cod_cliente || '').trim();
            const seg = semAcento(r.seguimento).trim();
            const valor = centavos(r.valor_aberto);
            if (busca.length) {
                const alvo = semAcento(`${r.cliente} ${r.fantasia} ${cod} ${r.cpf_cnpj} ${String(r.cpf_cnpj || '').replace(/\D/g, '')}`);
                if (!busca.every(p => alvo.includes(p))) continue;
            }
            if (regra('semInternos') && CONTAS_INTERNAS.includes(cod)) {
                excluidos.internos.qtd += 1; excluidos.internos.valor = centavos(excluidos.internos.valor + valor);
                continue;
            }
            if (regra('semFuncionarios') && SEGUIMENTOS_FUNCIONARIO.includes(seg)) {
                excluidos.funcionarios.qtd += 1; excluidos.funcionarios.valor = centavos(excluidos.funcionarios.valor + valor);
                continue;
            }
            const venc = r.vencimento && !r.vencimento.startsWith('0000') ? r.vencimento : null;
            const dias = venc ? Math.max(diasEntre(venc, hoje), 0) : 0;
            const vencido = !!venc && venc < hoje;
            titulos.push({
                id: r.id,
                filial: r.filial,
                filial_nome: nomeFilial(r.filial),
                forma: r.forma,
                forma_nome: String(r.forma || '').replace(/^\d+-/, ''),
                origem: r.origem,
                documento: `${String(r.documento || '').trim()}/${String(r.parcela || '').trim()}`,
                cod_cliente: cod,
                cliente: String(r.cliente || '').trim(),
                fantasia: String(r.fantasia || '').trim(),
                cpf_cnpj: String(r.cpf_cnpj || '').trim(),
                chave_cliente: chaveCliente(r),
                funcionario: SEGUIMENTOS_FUNCIONARIO.includes(seg),
                interno: CONTAS_INTERNAS.includes(cod),
                telefone: String(r.telefone || '').trim(),
                bairro: String(r.bairro || '').trim(),
                cidade: String(r.cidade || '').trim(),
                nota: String(r.nota || '').trim(),
                vendedor: String(r.vendedor || '').trim(),
                emissao: r.emissao && !r.emissao.startsWith('0000') ? r.emissao : null,
                vencimento: venc,
                dias_atraso: vencido ? dias : 0,
                situacao: vencido ? 'Vencido' : 'A vencer',
                faixa: (FAIXAS.find(f => (vencido ? dias : 0) <= f.ate) || FAIXAS[FAIXAS.length - 1]).nome,
                valor_original: centavos(r.valor_original),
                valor_aberto: valor
            });
        }
        res.json({ hoje, titulos, excluidos, truncado, limite: MAX_TITULOS, faixas: FAIXAS.map(f => f.nome) });
    } catch (e) {
        console.error('[Receber] erro ao buscar títulos:', e);
        res.status(500).json({ error: 'Erro ao buscar os títulos no ERP.' });
    }
});

module.exports = router;
module.exports._interno = { chaveCliente, CONTAS_INTERNAS, FILIAIS };
