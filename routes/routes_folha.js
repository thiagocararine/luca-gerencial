// routes/routes_folha.js
// Folha de Pagamento — conferência adiantamento (dia 15) x folha processada e pagamento do fim do mês.
//
// O módulo fica TRANCADO: além do login normal, toda rota (menos /status e /desbloquear)
// exige um token próprio, que só sai de POST /desbloquear com a senha do módulo.
//  - A senha fica com hash bcrypt em folha_acesso e só é trocada no servidor (scripts/folha_senha.js).
//  - O token do módulo é assinado com FOLHA_SECRET (separado do JWT_SECRET), vale 30 minutos,
//    é preso ao usuário que destrancou e cai na hora se a senha do módulo for trocada.
//  - Errou a senha 5 vezes: o desbloqueio fica travado por 15 minutos (por usuário e por IP).
//  - Opcional: FOLHA_USUARIOS=12,34 no .env limita o módulo a esses IDs de cad_user.

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const { authenticateToken } = require('../middlewares');
const dbConfig = require('../dbConfig');

const gerencialPool = mysql.createPool(dbConfig);

const FOLHA_SECRET = process.env.FOLHA_SECRET || '';
const SESSAO_MINUTOS = 30;
const MAX_TENTATIVAS = 5;
const BLOQUEIO_MINUTOS = 15;
const PAGAR_EM = ['FIM_MES', 'QUINTO_DIA', 'NAO_PAGA', 'VERIFICAR', 'PENDENTE'];

const usuariosPermitidos = (process.env.FOLHA_USUARIOS || '')
    .split(',').map(s => Number(s.trim())).filter(n => n > 0);

// ---------------------------------------------------------------- acesso

function moduloConfigurado() {
    return FOLHA_SECRET.length >= 32;
}

function usuarioPermitido(req) {
    return usuariosPermitidos.length === 0 || usuariosPermitidos.includes(Number(req.user.userId));
}

// Impressão digital da senha atual: trocou a senha, todo token antigo deixa de bater.
function digitalSenha(hash) {
    return crypto.createHash('sha256').update(hash).digest('hex').slice(0, 16);
}

async function lerHashSenha() {
    const [rows] = await gerencialPool.query('SELECT senha_hash FROM folha_acesso WHERE id = 1');
    return rows.length ? rows[0].senha_hash : null;
}

// Tentativas erradas em memória: chave por usuário e por IP.
const falhas = new Map();

function bloqueado(chave) {
    const f = falhas.get(chave);
    return f && f.ate && f.ate > Date.now() ? Math.ceil((f.ate - Date.now()) / 60000) : 0;
}

function registrarFalha(chave) {
    const f = falhas.get(chave) || { qtd: 0, ate: 0 };
    if (f.ate && f.ate <= Date.now()) { f.qtd = 0; f.ate = 0; }
    f.qtd += 1;
    if (f.qtd >= MAX_TENTATIVAS) f.ate = Date.now() + BLOQUEIO_MINUTOS * 60000;
    falhas.set(chave, f);
}

async function logAcesso(req, sucesso) {
    try {
        await gerencialPool.query(
            'INSERT INTO folha_acesso_log (id_usuario, nome_usuario, ip, sucesso) VALUES (?, ?, ?, ?)',
            [req.user.userId || null, req.user.nome || null, req.ip || null, sucesso ? 1 : 0]
        );
    } catch (e) {
        console.error('Folha: falha ao gravar log de acesso:', e.message);
    }
}

// Exige o token do módulo (cabeçalho X-Folha-Token), além do login normal.
async function folhaDestrancada(req, res, next) {
    if (!moduloConfigurado()) return res.status(503).json({ error: 'Módulo Folha não configurado no servidor (FOLHA_SECRET).' });
    if (!usuarioPermitido(req)) return res.status(403).json({ error: 'Acesso negado.' });
    const token = req.headers['x-folha-token'];
    if (!token) return res.status(401).json({ error: 'Módulo trancado.', trancado: true });
    try {
        const dados = jwt.verify(token, FOLHA_SECRET);
        const hash = await lerHashSenha();
        if (!hash || dados.s !== digitalSenha(hash) || Number(dados.u) !== Number(req.user.userId)) {
            return res.status(401).json({ error: 'Sessão do módulo encerrada. Digite a senha de novo.', trancado: true });
        }
        next();
    } catch (e) {
        return res.status(401).json({ error: 'Sessão do módulo expirada. Digite a senha de novo.', trancado: true });
    }
}

// GET /api/folha/status — só diz se o módulo está pronto; não revela dado nenhum.
router.get('/status', authenticateToken, async (req, res) => {
    if (!moduloConfigurado() || !usuarioPermitido(req)) return res.json({ disponivel: false });
    try {
        const hash = await lerHashSenha();
        res.json({ disponivel: !!hash });
    } catch (e) {
        res.json({ disponivel: false });
    }
});

// POST /api/folha/desbloquear { senha }
router.post('/desbloquear', authenticateToken, async (req, res) => {
    if (!moduloConfigurado()) return res.status(503).json({ error: 'Módulo Folha não configurado no servidor (FOLHA_SECRET).' });
    if (!usuarioPermitido(req)) return res.status(403).json({ error: 'Acesso negado.' });

    const chaves = [`u:${req.user.userId}`, `ip:${req.ip}`];
    const minutos = Math.max(...chaves.map(bloqueado));
    if (minutos > 0) return res.status(429).json({ error: `Muitas tentativas erradas. Tente de novo em ${minutos} min.` });

    const senha = String((req.body && req.body.senha) || '');
    try {
        const hash = await lerHashSenha();
        if (!hash) return res.status(503).json({ error: 'Senha do módulo ainda não definida (scripts/folha_senha.js).' });
        const ok = senha.length > 0 && await bcrypt.compare(senha, hash);
        await logAcesso(req, ok);
        if (!ok) {
            chaves.forEach(registrarFalha);
            return res.status(401).json({ error: 'Senha incorreta.' });
        }
        chaves.forEach(c => falhas.delete(c));
        const token = jwt.sign({ u: req.user.userId, s: digitalSenha(hash) }, FOLHA_SECRET, { expiresIn: `${SESSAO_MINUTOS}m` });
        res.json({ token, expiraEmMinutos: SESSAO_MINUTOS });
    } catch (e) {
        console.error('Folha: erro ao desbloquear:', e);
        res.status(500).json({ error: 'Erro interno ao validar a senha.' });
    }
});

// Daqui para baixo, tudo exige login + módulo destrancado.
router.use(authenticateToken, folhaDestrancada);

// ---------------------------------------------------------------- utilitários

const dinheiro = v => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100);
const texto = (v, max) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);

function validarCompetencia(c) {
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(c || ''));
}

async function competenciaAberta(idCompetencia) {
    const [rows] = await gerencialPool.query('SELECT status FROM folha_competencias WHERE id = ?', [idCompetencia]);
    if (!rows.length) return { erro: 404, msg: 'Competência não encontrada.' };
    if (rows[0].status === 'fechada') return { erro: 409, msg: 'Competência fechada: reabra para alterar.' };
    return {};
}

// Conta da linha: o que o adiantamento líquido da folha deveria ter sido e quanto pagar agora.
function calcularLinha(f) {
    const adiantLiquido = dinheiro(Number(f.adiant_folha || 0) - Number(f.estorno_ct || 0));
    const diferenca = f.adiant_pago === null || f.adiant_pago === undefined ? null : dinheiro(Number(f.adiant_pago) - adiantLiquido);
    const aPagar = f.pagar_em === 'FIM_MES' ? dinheiro(Number(f.liquido || 0) + Number(f.ajuste || 0)) : 0;
    return { ...f, adiant_liquido: adiantLiquido, diferenca, a_pagar: aPagar };
}

function montarResumo(funcionarios, extras) {
    const porLoja = {};
    const porEmpresa = {};
    const soma = (obj, chave, campo, valor) => {
        obj[chave] = obj[chave] || { a_pagar: 0, quinto_dia: 0, verificar: 0, adiant_pago: 0, pendentes: 0, com_diferenca: 0, extras: 0 };
        obj[chave][campo] = dinheiro(obj[chave][campo] + valor);
    };
    for (const f of funcionarios) {
        for (const [obj, chave] of [[porLoja, f.loja], [porEmpresa, f.empresa]]) {
            soma(obj, chave, 'a_pagar', f.a_pagar);
            if (f.pagar_em === 'QUINTO_DIA') soma(obj, chave, 'quinto_dia', Number(f.liquido || 0));
            if (f.pagar_em === 'VERIFICAR') soma(obj, chave, 'verificar', Number(f.liquido || 0));
            if (f.pagar_em === 'PENDENTE') soma(obj, chave, 'pendentes', 1);
            soma(obj, chave, 'adiant_pago', Number(f.adiant_pago || 0));
            if (f.diferenca !== null && Math.abs(f.diferenca) > 0.009 && f.pagar_em !== 'NAO_PAGA') soma(obj, chave, 'com_diferenca', 1);
        }
    }
    for (const x of extras) {
        soma(porLoja, x.loja, 'extras', Number(x.valor || 0));
        soma(porEmpresa, x.empresa, 'extras', Number(x.valor || 0));
    }
    const totalFolha = dinheiro(funcionarios.reduce((s, f) => s + f.a_pagar, 0));
    const totalExtras = dinheiro(extras.reduce((s, x) => s + Number(x.valor || 0), 0));
    return {
        por_loja: porLoja,
        por_empresa: porEmpresa,
        total_folha: totalFolha,
        total_extras: totalExtras,
        total_geral: dinheiro(totalFolha + totalExtras),
        extras_sem_valor: extras.filter(x => x.valor === null).length
    };
}

// ---------------------------------------------------------------- competências

// GET /api/folha/competencias
router.get('/competencias', async (req, res) => {
    try {
        const [rows] = await gerencialPool.query(
            `SELECT c.*, (SELECT COUNT(*) FROM folha_funcionarios f WHERE f.id_competencia = c.id) AS qtd_funcionarios
             FROM folha_competencias c ORDER BY c.competencia DESC`
        );
        res.json(rows);
    } catch (e) {
        console.error('Folha: erro ao listar competências:', e);
        res.status(500).json({ error: 'Erro ao listar competências.' });
    }
});

// POST /api/folha/competencias { competencia: 'YYYY-MM', data_pagamento, observacao }
router.post('/competencias', async (req, res) => {
    const { competencia, data_pagamento, observacao } = req.body || {};
    if (!validarCompetencia(competencia)) return res.status(400).json({ error: 'Competência inválida (use AAAA-MM).' });
    try {
        const [r] = await gerencialPool.query(
            'INSERT INTO folha_competencias (competencia, data_pagamento, observacao) VALUES (?, ?, ?)',
            [competencia, data_pagamento || null, texto(observacao, 2000)]
        );
        res.status(201).json({ id: r.insertId });
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Essa competência já existe.' });
        console.error('Folha: erro ao criar competência:', e);
        res.status(500).json({ error: 'Erro ao criar competência.' });
    }
});

// GET /api/folha/competencias/:id — funcionários, extras e resumo calculado.
router.get('/competencias/:id', async (req, res) => {
    try {
        const [comp] = await gerencialPool.query('SELECT * FROM folha_competencias WHERE id = ?', [req.params.id]);
        if (!comp.length) return res.status(404).json({ error: 'Competência não encontrada.' });
        const [func] = await gerencialPool.query(
            'SELECT * FROM folha_funcionarios WHERE id_competencia = ? ORDER BY loja, funcionario', [req.params.id]
        );
        const [extras] = await gerencialPool.query(
            'SELECT * FROM folha_extras WHERE id_competencia = ? ORDER BY loja, funcionario', [req.params.id]
        );
        const funcionarios = func.map(calcularLinha);
        res.json({ competencia: comp[0], funcionarios, extras, resumo: montarResumo(funcionarios, extras) });
    } catch (e) {
        console.error('Folha: erro ao carregar competência:', e);
        res.status(500).json({ error: 'Erro ao carregar competência.' });
    }
});

// PUT /api/folha/competencias/:id { status, data_pagamento, observacao }
router.put('/competencias/:id', async (req, res) => {
    const { status, data_pagamento, observacao } = req.body || {};
    if (status && !['aberta', 'fechada'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
    try {
        const [r] = await gerencialPool.query(
            `UPDATE folha_competencias SET
                status = COALESCE(?, status),
                data_pagamento = COALESCE(?, data_pagamento),
                observacao = COALESCE(?, observacao)
             WHERE id = ?`,
            [status || null, data_pagamento || null, texto(observacao, 2000), req.params.id]
        );
        if (!r.affectedRows) return res.status(404).json({ error: 'Competência não encontrada.' });
        res.json({ message: 'Competência atualizada.' });
    } catch (e) {
        console.error('Folha: erro ao atualizar competência:', e);
        res.status(500).json({ error: 'Erro ao atualizar competência.' });
    }
});

// POST /api/folha/competencias/:id/importar { funcionarios: [...], extras: [...] }
// Substitui tudo da competência pelo que vier no arquivo (a competência precisa estar aberta).
router.post('/competencias/:id/importar', async (req, res) => {
    const { funcionarios, extras = [] } = req.body || {};
    if (!Array.isArray(funcionarios) || !Array.isArray(extras)) {
        return res.status(400).json({ error: 'Arquivo inválido: esperado { funcionarios: [], extras: [] }.' });
    }
    const erros = [];
    funcionarios.forEach((f, i) => {
        if (!f.loja || !f.empresa || !f.funcionario) erros.push(`funcionarios[${i}]: loja, empresa e funcionário são obrigatórios`);
        if (f.pagar_em && !PAGAR_EM.includes(f.pagar_em)) erros.push(`funcionarios[${i}]: pagar_em inválido (${f.pagar_em})`);
    });
    extras.forEach((x, i) => {
        if (!x.loja || !x.empresa || !x.funcionario) erros.push(`extras[${i}]: loja, empresa e funcionário são obrigatórios`);
    });
    if (erros.length) return res.status(400).json({ error: 'Arquivo com problemas.', detalhes: erros.slice(0, 20) });

    let conn;
    try {
        const aberta = await competenciaAberta(req.params.id);
        if (aberta.erro) return res.status(aberta.erro).json({ error: aberta.msg });

        conn = await gerencialPool.getConnection();
        await conn.beginTransaction();
        await conn.query('DELETE FROM folha_funcionarios WHERE id_competencia = ?', [req.params.id]);
        await conn.query('DELETE FROM folha_extras WHERE id_competencia = ?', [req.params.id]);
        for (const f of funcionarios) {
            await conn.query(
                `INSERT INTO folha_funcionarios
                    (id_competencia, loja, empresa, funcionario, situacao, adiant_pago, adiant_folha, estorno_ct, liquido, ajuste, pagar_em, observacao)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [req.params.id, texto(f.loja, 40), texto(f.empresa, 40), texto(f.funcionario, 120), texto(f.situacao, 150),
                 dinheiro(f.adiant_pago), dinheiro(f.adiant_folha) || 0, dinheiro(f.estorno_ct) || 0, dinheiro(f.liquido),
                 dinheiro(f.ajuste) || 0, f.pagar_em || 'FIM_MES', texto(f.observacao, 2000)]
            );
        }
        for (const x of extras) {
            await conn.query(
                `INSERT INTO folha_extras (id_competencia, loja, empresa, funcionario, valor, motivo, referencia)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [req.params.id, texto(x.loja, 40), texto(x.empresa, 40), texto(x.funcionario, 120),
                 dinheiro(x.valor), texto(x.motivo, 200), texto(x.referencia, 200)]
            );
        }
        await conn.commit();
        res.json({ message: `Importados ${funcionarios.length} funcionário(s) e ${extras.length} extra(s).` });
    } catch (e) {
        if (conn) await conn.rollback().catch(() => {});
        console.error('Folha: erro ao importar:', e);
        res.status(500).json({ error: 'Erro ao importar a folha.' });
    } finally {
        if (conn) conn.release();
    }
});

// ---------------------------------------------------------------- funcionários

// PUT /api/folha/funcionarios/:id { ajuste, pagar_em, observacao, liquido, pago }
router.put('/funcionarios/:id', async (req, res) => {
    const b = req.body || {};
    if (b.pagar_em !== undefined && !PAGAR_EM.includes(b.pagar_em)) return res.status(400).json({ error: 'Opção de pagamento inválida.' });
    try {
        const [rows] = await gerencialPool.query('SELECT id_competencia FROM folha_funcionarios WHERE id = ?', [req.params.id]);
        if (!rows.length) return res.status(404).json({ error: 'Funcionário não encontrado.' });
        const aberta = await competenciaAberta(rows[0].id_competencia);
        if (aberta.erro) return res.status(aberta.erro).json({ error: aberta.msg });

        const campos = [];
        const valores = [];
        if (b.ajuste !== undefined) { campos.push('ajuste = ?'); valores.push(dinheiro(b.ajuste) || 0); }
        if (b.liquido !== undefined) { campos.push('liquido = ?'); valores.push(dinheiro(b.liquido)); }
        if (b.pagar_em !== undefined) { campos.push('pagar_em = ?'); valores.push(b.pagar_em); }
        if (b.observacao !== undefined) { campos.push('observacao = ?'); valores.push(texto(b.observacao, 2000)); }
        if (b.pago !== undefined) { campos.push('pago = ?', 'pago_em = ?'); valores.push(b.pago ? 1 : 0, b.pago ? new Date() : null); }
        if (!campos.length) return res.status(400).json({ error: 'Nada para alterar.' });

        await gerencialPool.query(`UPDATE folha_funcionarios SET ${campos.join(', ')} WHERE id = ?`, [...valores, req.params.id]);
        res.json({ message: 'Atualizado.' });
    } catch (e) {
        console.error('Folha: erro ao atualizar funcionário:', e);
        res.status(500).json({ error: 'Erro ao atualizar.' });
    }
});

// ---------------------------------------------------------------- extras

// POST /api/folha/competencias/:id/extras
router.post('/competencias/:id/extras', async (req, res) => {
    const x = req.body || {};
    if (!x.loja || !x.empresa || !x.funcionario) return res.status(400).json({ error: 'Loja, empresa e funcionário são obrigatórios.' });
    try {
        const aberta = await competenciaAberta(req.params.id);
        if (aberta.erro) return res.status(aberta.erro).json({ error: aberta.msg });
        const [r] = await gerencialPool.query(
            `INSERT INTO folha_extras (id_competencia, loja, empresa, funcionario, valor, motivo, referencia)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [req.params.id, texto(x.loja, 40), texto(x.empresa, 40), texto(x.funcionario, 120),
             dinheiro(x.valor), texto(x.motivo, 200), texto(x.referencia, 200)]
        );
        res.status(201).json({ id: r.insertId });
    } catch (e) {
        console.error('Folha: erro ao criar extra:', e);
        res.status(500).json({ error: 'Erro ao criar extra.' });
    }
});

// PUT /api/folha/extras/:id { valor, motivo, referencia, pago }
router.put('/extras/:id', async (req, res) => {
    const b = req.body || {};
    try {
        const [rows] = await gerencialPool.query('SELECT id_competencia FROM folha_extras WHERE id = ?', [req.params.id]);
        if (!rows.length) return res.status(404).json({ error: 'Extra não encontrada.' });
        const aberta = await competenciaAberta(rows[0].id_competencia);
        if (aberta.erro) return res.status(aberta.erro).json({ error: aberta.msg });

        const campos = [];
        const valores = [];
        if (b.valor !== undefined) { campos.push('valor = ?'); valores.push(dinheiro(b.valor)); }
        if (b.motivo !== undefined) { campos.push('motivo = ?'); valores.push(texto(b.motivo, 200)); }
        if (b.referencia !== undefined) { campos.push('referencia = ?'); valores.push(texto(b.referencia, 200)); }
        if (b.pago !== undefined) { campos.push('pago = ?', 'pago_em = ?'); valores.push(b.pago ? 1 : 0, b.pago ? new Date() : null); }
        if (!campos.length) return res.status(400).json({ error: 'Nada para alterar.' });

        await gerencialPool.query(`UPDATE folha_extras SET ${campos.join(', ')} WHERE id = ?`, [...valores, req.params.id]);
        res.json({ message: 'Atualizado.' });
    } catch (e) {
        console.error('Folha: erro ao atualizar extra:', e);
        res.status(500).json({ error: 'Erro ao atualizar extra.' });
    }
});

// DELETE /api/folha/extras/:id
router.delete('/extras/:id', async (req, res) => {
    try {
        const [rows] = await gerencialPool.query('SELECT id_competencia FROM folha_extras WHERE id = ?', [req.params.id]);
        if (!rows.length) return res.status(404).json({ error: 'Extra não encontrada.' });
        const aberta = await competenciaAberta(rows[0].id_competencia);
        if (aberta.erro) return res.status(aberta.erro).json({ error: aberta.msg });
        await gerencialPool.query('DELETE FROM folha_extras WHERE id = ?', [req.params.id]);
        res.json({ message: 'Extra excluída.' });
    } catch (e) {
        console.error('Folha: erro ao excluir extra:', e);
        res.status(500).json({ error: 'Erro ao excluir extra.' });
    }
});

module.exports = router;
module.exports._interno = { calcularLinha, montarResumo, digitalSenha };
