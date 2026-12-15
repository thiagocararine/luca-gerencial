// routes/routes_despesas.js
// Despesas do caixa das lojas (tabela despesa_caixa). Cada lançamento é uma despesa paga com o
// dinheiro do caixa ou uma retirada do financeiro (dinheiro que saiu do caixa para o escritório).

const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const { authenticateToken } = require('../middlewares');
const dbConfig = require('../dbConfig');
const { despesaTemFuncionario, grupoDePessoal, mesmaLoja } = require('./funcionarios_comum');

const pool = mysql.createPool(dbConfig);

const privilegedAccessProfiles = ["Administrador", "Financeiro"];
const GRUPO_RETIRADA = 'Retirada Financeiro';
// Data da despesa: nunca no futuro. Para trás, sem limite de prazo (há lojas lançando com
// atraso); só barra data com mais de 1 ano, que é erro de digitação (1906, 0262...).
const DIAS_PARA_TRAS = 365;

function podeVerTodas(req) {
    return privilegedAccessProfiles.includes(req.user.perfil);
}

function hojeLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function somarDias(dataStr, dias) {
    const d = new Date(`${dataStr}T12:00:00`);
    d.setDate(d.getDate() + dias);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function semAcento(texto) {
    return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toUpperCase();
}

// Filtros comuns da listagem, do resumo e da exportação.
function montarFiltros(req) {
    const conditions = [];
    const params = [];
    if (podeVerTodas(req)) {
        if (req.query.filial) { conditions.push('d.dsp_filial = ?'); params.push(req.query.filial); }
    } else {
        conditions.push('d.dsp_filial = ?');
        params.push(req.user.unidade);
    }
    if (req.query.dataInicio) { conditions.push('d.dsp_datadesp >= ?'); params.push(req.query.dataInicio); }
    if (req.query.dataFim) { conditions.push('d.dsp_datadesp <= ?'); params.push(req.query.dataFim); }
    if (req.query.status) { conditions.push('d.dsp_status = ?'); params.push(req.query.status); }
    if (req.query.natureza) { conditions.push('d.dsp_natureza = ?'); params.push(req.query.natureza); }
    if (req.query.tipo) { conditions.push('d.dsp_tipo LIKE ?'); params.push(`%${req.query.tipo}%`); }
    if (req.query.grupo) { conditions.push('d.dsp_grupo LIKE ?'); params.push(`%${req.query.grupo}%`); }
    return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

// Com a migration de funcionários rodada, a listagem traz também o nome do funcionário.
async function selectDespesa() {
    const comFuncionario = await despesaTemFuncionario(pool);
    return `
    SELECT d.*, v.placa AS veiculo_placa, v.modelo AS veiculo_modelo${comFuncionario ? ', f.nome AS funcionario_nome' : ''}
    FROM despesa_caixa d
    LEFT JOIN veiculos v ON v.id = d.id_veiculo${comFuncionario ? `
    LEFT JOIN funcionarios f ON f.id = d.id_funcionario` : ''}`;
}

// GET /api/despesas
router.get('/', authenticateToken, async (req, res) => {
    const { where, params } = montarFiltros(req);
    try {
        const SELECT_DESPESA = await selectDespesa();
        if (req.query.export === 'true') {
            const [data] = await pool.query(`${SELECT_DESPESA} ${where} ORDER BY d.dsp_datadesp ASC, d.ID ASC`, params);
            return res.json(data);
        }

        const page = parseInt(req.query.page) || 1;
        const limit = Math.min(parseInt(req.query.limit) || 20, 200);
        const offset = (page - 1) * limit;
        const [[totais]] = await pool.query(
            `SELECT COUNT(*) AS total,
                    SUM(CASE WHEN d.dsp_status = 1 AND d.dsp_natureza = 'despesa' THEN d.dsp_valordsp ELSE 0 END) AS total_despesas,
                    SUM(CASE WHEN d.dsp_status = 1 AND d.dsp_natureza = 'retirada' THEN d.dsp_valordsp ELSE 0 END) AS total_retiradas
             FROM despesa_caixa d ${where}`,
            params
        );
        const [data] = await pool.query(
            `${SELECT_DESPESA} ${where} ORDER BY d.dsp_datadesp DESC, d.ID DESC LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );
        res.json({
            totalItems: totais.total,
            totalPages: Math.ceil(totais.total / limit),
            currentPage: page,
            totalDespesas: Number(totais.total_despesas || 0),
            totalRetiradas: Number(totais.total_retiradas || 0),
            data
        });
    } catch (error) {
        console.error('Erro ao buscar despesas:', error);
        res.status(500).json({ error: 'Erro ao buscar despesas.' });
    }
});

// GET /api/despesas/dia?data=YYYY-MM-DD&filial=  — o caixa do dia da loja (lançamentos ativos e cancelados).
router.get('/dia', authenticateToken, async (req, res) => {
    const data = req.query.data || hojeLocal();
    const filial = podeVerTodas(req) ? req.query.filial : req.user.unidade;
    if (!filial) return res.json([]);
    try {
        const SELECT_DESPESA = await selectDespesa();
        const [rows] = await pool.query(
            `${SELECT_DESPESA} WHERE d.dsp_datadesp = ? AND d.dsp_filial = ? ORDER BY d.ID DESC`,
            [data, filial]
        );
        res.json(rows);
    } catch (error) {
        console.error('Erro ao buscar o caixa do dia:', error);
        res.status(500).json({ error: 'Erro ao buscar o caixa do dia.' });
    }
});

// GET /api/despesas/tipos-frequentes?filial=  — tipos mais lançados pela loja nos últimos 60 dias.
router.get('/tipos-frequentes', authenticateToken, async (req, res) => {
    const filial = podeVerTodas(req) ? req.query.filial : req.user.unidade;
    try {
        const [rows] = await pool.query(
            `SELECT dsp_tipo AS tipo, COUNT(*) AS n
             FROM despesa_caixa
             WHERE dsp_natureza = 'despesa' AND dsp_status = 1 AND dsp_datadesp >= ? ${filial ? 'AND dsp_filial = ?' : ''}
               AND dsp_tipo IS NOT NULL AND dsp_tipo <> ''
             GROUP BY dsp_tipo ORDER BY n DESC LIMIT 8`,
            filial ? [somarDias(hojeLocal(), -60), filial] : [somarDias(hojeLocal(), -60)]
        );
        res.json(rows);
    } catch (error) {
        console.error('Erro ao buscar tipos frequentes:', error);
        res.status(500).json({ error: 'Erro ao buscar tipos frequentes.' });
    }
});

// GET /api/despesas/veiculos — veículos ativos para o lançamento de combustível.
router.get('/veiculos', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT v.id, v.placa, v.modelo, v.marca, p.NOME_PARAMETRO AS filial
             FROM veiculos v
             LEFT JOIN parametro p ON p.ID = v.id_filial AND p.COD_PARAMETRO = 'Unidades'
             WHERE v.status = 'Ativo'
             ORDER BY p.NOME_PARAMETRO, v.modelo, v.placa`
        );
        res.json(rows);
    } catch (error) {
        console.error('Erro ao buscar veículos:', error);
        res.status(500).json({ error: 'Erro ao buscar veículos.' });
    }
});

// GET /api/despesas/funcionarios?filial=  — nomes para o campo "Funcionário" (dobra, passagem, diária...).
// Só nome e loja, nada de valores. Ativos, mais os desligados há até 30 dias (lançamento atrasado).
// da_loja: é da loja do lançamento; atende_lojas: escritório/financeiro que cobre as lojas.
router.get('/funcionarios', authenticateToken, async (req, res) => {
    const filial = podeVerTodas(req) ? (req.query.filial || '') : req.user.unidade;
    try {
        if (!(await despesaTemFuncionario(pool))) return res.json({ disponivel: false, funcionarios: [] });
        const [rows] = await pool.query(
            `SELECT id, nome, loja, ativo, atende_lojas
             FROM funcionarios
             WHERE ativo = 1 OR data_desligamento >= ?
             ORDER BY nome`,
            [somarDias(hojeLocal(), -30)]
        );
        res.json({
            disponivel: true,
            funcionarios: rows.map(f => ({
                id: f.id,
                nome: f.nome,
                loja: f.loja,
                ativo: !!f.ativo,
                atende_lojas: !!f.atende_lojas,
                da_loja: filial ? mesmaLoja(f.loja, filial) : false
            }))
        });
    } catch (error) {
        console.error('Erro ao buscar funcionários:', error);
        res.status(500).json({ error: 'Erro ao buscar funcionários.' });
    }
});

// POST /api/despesas
// Despesa: { dsp_natureza: 'despesa', dsp_datadesp, dsp_descricao, dsp_valordsp, dsp_tipo, dsp_grupo, dsp_filial,
//            id_veiculo?, litros?, odometro?, id_funcionario? }  (veículo opcional no Combustível; 0 ou vazio = sem veículo;
//            funcionário nos grupos de pessoal — dobra, passagem, diária...)
// Retirada: { dsp_natureza: 'retirada', dsp_datadesp, dsp_valordsp, dsp_descricao?, dsp_filial }
router.post('/', authenticateToken, async (req, res) => {
    const { dsp_datadesp, dsp_tipo, dsp_grupo } = req.body;
    const natureza = req.body.dsp_natureza === 'retirada' ? 'retirada' : 'despesa';
    const { userId, nome: nomeUsuario, unidade: unidadeUsuario } = req.user;
    const valor = Math.round(Number(req.body.dsp_valordsp) * 100) / 100;
    let descricao = String(req.body.dsp_descricao || '').trim();

    // Usuário de loja só lança para a própria loja.
    const filial = podeVerTodas(req) ? (req.body.dsp_filial || unidadeUsuario) : unidadeUsuario;
    if (!filial) return res.status(400).json({ error: 'Selecione a filial.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dsp_datadesp || ''))) return res.status(400).json({ error: 'Informe a data.' });
    const hoje = hojeLocal();
    const limite = somarDias(hoje, -DIAS_PARA_TRAS);
    if (dsp_datadesp > hoje) return res.status(400).json({ error: 'A data não pode ser no futuro.' });
    if (dsp_datadesp < limite) return res.status(400).json({ error: 'Data com mais de 1 ano atrás: confira se foi digitada certo.' });
    if (!(valor > 0)) return res.status(400).json({ error: 'Informe um valor maior que zero.' });

    let tipo = dsp_tipo;
    let grupo = dsp_grupo;
    let idVeiculo = null;
    let litros = null;
    let odometro = null;
    let idFuncionario = null;
    let naturezaFinal = natureza;

    if (natureza === 'retirada') {
        tipo = grupo = GRUPO_RETIRADA;
        descricao = descricao ? `FINANCEIRO - ${descricao}` : 'FINANCEIRO';
    } else {
        if (!descricao || !tipo || !grupo) return res.status(400).json({ error: 'Preencha tipo, grupo e descrição.' });
        // Tela clássica: a loja lança a retirada do financeiro como "Pag. Boletos" com descrição
        // começando por FINANCEIRO. É retirada (mesma regra da migração 2026-11-07), não consumo da loja.
        if (['PAG. BOLETOS', 'PAG. BOLETO'].includes(semAcento(grupo)) && semAcento(descricao).startsWith('FINANCEIRO')) {
            naturezaFinal = 'retirada';
        }
        if (semAcento(grupo) === 'COMBUSTIVEL') {
            // Veículo opcional: a tela clássica não pergunta; quando vier, vai para o relatório de abastecimento.
            if (Number(req.body.id_veiculo) > 0) idVeiculo = Number(req.body.id_veiculo);
            if (req.body.litros !== undefined && req.body.litros !== null && req.body.litros !== '') {
                litros = Math.round(Number(req.body.litros) * 100) / 100;
                if (!(litros > 0)) return res.status(400).json({ error: 'Litros inválidos.' });
            }
            if (req.body.odometro !== undefined && req.body.odometro !== null && req.body.odometro !== '') {
                odometro = parseInt(req.body.odometro, 10);
                if (!(odometro > 0)) return res.status(400).json({ error: 'KM inválido.' });
            }
        }
        if (grupoDePessoal(grupo) && Number(req.body.id_funcionario) > 0) idFuncionario = Number(req.body.id_funcionario);
    }

    try {
        if (idVeiculo) {
            const [v] = await pool.query(`SELECT id FROM veiculos WHERE id = ?`, [idVeiculo]);
            if (!v.length) return res.status(400).json({ error: 'Veículo não encontrado.' });
        }
        const comFuncionario = await despesaTemFuncionario(pool);
        if (idFuncionario && comFuncionario) {
            const [f] = await pool.query(`SELECT id FROM funcionarios WHERE id = ?`, [idFuncionario]);
            if (!f.length) return res.status(400).json({ error: 'Funcionário não encontrado.' });
        }
        const [result] = await pool.query(
            `INSERT INTO despesa_caixa
                (dsp_datadesp, dsp_descricao, dsp_valordsp, dsp_tipo, dsp_grupo, dsp_filial, dsp_userlanc,
                 dsp_status, dsp_natureza, dsp_datalanc, id_usuario_lancamento, id_veiculo, litros, odometro${comFuncionario ? ', id_funcionario' : ''})
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NOW(), ?, ?, ?, ?${comFuncionario ? ', ?' : ''})`,
            [dsp_datadesp, descricao.slice(0, 255), valor, tipo, grupo, filial, nomeUsuario, naturezaFinal, userId, idVeiculo, litros, odometro,
             ...(comFuncionario ? [idFuncionario] : [])]
        );
        res.status(201).json({
            message: naturezaFinal === 'retirada' ? 'Retirada registrada!' : 'Despesa lançada!',
            id: result.insertId
        });
    } catch (error) {
        console.error('Erro ao adicionar despesa:', error);
        res.status(500).json({ error: 'Erro interno ao adicionar a despesa.' });
    }
});

// PUT /api/despesas/:id/cancelar — guarda quem cancelou e quando.
router.put('/:id/cancelar', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        const filtroLoja = podeVerTodas(req) ? '' : 'AND dsp_filial = ?';
        const params = [req.user.nome, id];
        if (!podeVerTodas(req)) params.push(req.user.unidade);
        const [result] = await pool.query(
            `UPDATE despesa_caixa SET dsp_status = 2, dsp_usercan = ?, dsp_datacanc = CURDATE()
             WHERE ID = ? AND dsp_status = 1 ${filtroLoja}`,
            params
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Lançamento não encontrado ou já cancelado.' });
        }
        res.json({ message: 'Lançamento cancelado.' });
    } catch (error) {
        console.error('Erro ao cancelar despesa:', error);
        res.status(500).json({ error: 'Erro ao cancelar a despesa.' });
    }
});

module.exports = router;
