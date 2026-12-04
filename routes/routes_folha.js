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
const { nomeLimpo, nomeBusca, despesaTemFuncionario } = require('./funcionarios_comum');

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

        const vincular = await cadastroDisponivel();
        conn = await gerencialPool.getConnection();
        await conn.beginTransaction();
        await conn.query('DELETE FROM folha_funcionarios WHERE id_competencia = ?', [req.params.id]);
        await conn.query('DELETE FROM folha_extras WHERE id_competencia = ?', [req.params.id]);
        const cadastro = vincular ? await prepararCadastro(conn, req.params.id) : null;
        for (const f of funcionarios) {
            const idFunc = cadastro ? await cadastro.idDe(f, false) : null;
            await conn.query(
                `INSERT INTO folha_funcionarios
                    (id_competencia, loja, empresa, funcionario, situacao, adiant_pago, adiant_folha, estorno_ct, liquido, ajuste, pagar_em, observacao${vincular ? ', id_funcionario' : ''})
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${vincular ? ', ?' : ''})`,
                [req.params.id, texto(f.loja, 40), texto(f.empresa, 40), texto(f.funcionario, 120), texto(f.situacao, 150),
                 dinheiro(f.adiant_pago), dinheiro(f.adiant_folha) || 0, dinheiro(f.estorno_ct) || 0, dinheiro(f.liquido),
                 dinheiro(f.ajuste) || 0, f.pagar_em || 'FIM_MES', texto(f.observacao, 2000), ...(vincular ? [idFunc] : [])]
            );
        }
        for (const x of extras) {
            const idFunc = cadastro ? await cadastro.idDe(x, true) : null;
            await conn.query(
                `INSERT INTO folha_extras (id_competencia, loja, empresa, funcionario, valor, motivo, referencia${vincular ? ', id_funcionario' : ''})
                 VALUES (?, ?, ?, ?, ?, ?, ?${vincular ? ', ?' : ''})`,
                [req.params.id, texto(x.loja, 40), texto(x.empresa, 40), texto(x.funcionario, 120),
                 dinheiro(x.valor), texto(x.motivo, 200), texto(x.referencia, 200), ...(vincular ? [idFunc] : [])]
            );
        }
        await conn.commit();
        const novos = cadastro ? cadastro.novos() : 0;
        res.json({
            message: `Importados ${funcionarios.length} funcionário(s) e ${extras.length} extra(s).` +
                (novos ? ` ${novos} pessoa(s) nova(s) no cadastro de funcionários.` : '')
        });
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
        let idFunc = null;
        const vincular = await cadastroDisponivel();
        if (vincular) {
            if (Number(x.id_funcionario) > 0) idFunc = Number(x.id_funcionario);
            else {
                const [fu] = await gerencialPool.query('SELECT id FROM funcionarios WHERE nome_busca = ?', [nomeBusca(x.funcionario)]);
                if (fu.length) idFunc = fu[0].id;
            }
        }
        const [r] = await gerencialPool.query(
            `INSERT INTO folha_extras (id_competencia, loja, empresa, funcionario, valor, motivo, referencia${vincular ? ', id_funcionario' : ''})
             VALUES (?, ?, ?, ?, ?, ?, ?${vincular ? ', ?' : ''})`,
            [req.params.id, texto(x.loja, 40), texto(x.empresa, 40), texto(x.funcionario, 120),
             dinheiro(x.valor), texto(x.motivo, 200), texto(x.referencia, 200), ...(vincular ? [idFunc] : [])]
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

// ---------------------------------------------------------------- cadastro de funcionários
// A base da ficha: nome, loja, empresa e situação (ativo/desligado). Se monta sozinho na importação.
// Só existe depois da migration 2026-12-04_funcionarios.sql; antes disso a folha funciona como sempre.

let cadastroOk = false;
async function cadastroDisponivel() {
    if (cadastroOk) return true;
    try {
        const [t] = await gerencialPool.query(
            `SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'funcionarios'`
        );
        const [c] = await gerencialPool.query(
            `SELECT COUNT(*) AS n FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'folha_funcionarios' AND column_name = 'id_funcionario'`
        );
        cadastroOk = Number(t[0].n) > 0 && Number(c[0].n) > 0;
    } catch (e) {
        cadastroOk = false;
    }
    return cadastroOk;
}

// Usado na importação: acha (ou cria) a pessoa no cadastro pelo nome.
// Loja e empresa do cadastro seguem a competência mais recente; reimportar um mês antigo não mexe nelas.
async function prepararCadastro(conn, idCompetencia) {
    const [[comp]] = await conn.query('SELECT competencia FROM folha_competencias WHERE id = ?', [idCompetencia]);
    const [[ult]] = await conn.query('SELECT MAX(competencia) AS c FROM folha_competencias');
    const ehUltima = !ult.c || comp.competencia >= ult.c;
    const cache = new Map();
    let novos = 0;
    return {
        novos: () => novos,
        async idDe(linha, soExtra) {
            const chave = nomeBusca(linha.funcionario);
            if (!chave) return null;
            if (cache.has(chave)) return cache.get(chave);
            const loja = texto(linha.loja, 40);
            const empresa = texto(linha.empresa, 40);
            const [ex] = await conn.query('SELECT id FROM funcionarios WHERE nome_busca = ?', [chave]);
            let id;
            if (ex.length) {
                id = ex[0].id;
                if (ehUltima && !soExtra) {
                    await conn.query('UPDATE funcionarios SET loja = ?, empresa = ?, sem_folha = 0 WHERE id = ?', [loja, empresa, id]);
                }
            } else {
                const [r] = await conn.query(
                    'INSERT INTO funcionarios (nome, nome_busca, loja, empresa, sem_folha) VALUES (?, ?, ?, ?, ?)',
                    [nomeLimpo(linha.funcionario), chave, loja, empresa, soExtra ? 1 : 0]
                );
                id = r.insertId;
                novos += 1;
            }
            cache.set(chave, id);
            return id;
        }
    };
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

function dataValida(v) {
    const s = String(v || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const d = new Date(`${s}T12:00:00`);
    return isNaN(d) || d.toISOString().slice(0, 10) !== s ? null : s;
}

async function exigirCadastro(res) {
    if (await cadastroDisponivel()) return true;
    res.status(503).json({ error: 'Cadastro de funcionários ainda não instalado no servidor (migration 2026-12-04_funcionarios.sql).' });
    return false;
}

const COLUNAS_CADASTRO = `fu.id, fu.nome, fu.loja, fu.empresa, fu.ativo, fu.atende_lojas, fu.sem_folha, fu.observacao,
    fu.motivo_desligamento,
    DATE_FORMAT(fu.data_admissao, '%Y-%m-%d') AS data_admissao,
    DATE_FORMAT(fu.data_desligamento, '%Y-%m-%d') AS data_desligamento`;

function camposCadastro(b) {
    const campos = [];
    const valores = [];
    const erros = [];
    if (b.nome !== undefined) {
        const n = nomeLimpo(b.nome);
        if (!n) erros.push('Informe o nome.');
        campos.push('nome = ?', 'nome_busca = ?');
        valores.push(n, nomeBusca(n));
    }
    if (b.loja !== undefined) { campos.push('loja = ?'); valores.push(texto(b.loja, 40) ? texto(b.loja, 40).toUpperCase() : null); }
    if (b.empresa !== undefined) { campos.push('empresa = ?'); valores.push(texto(b.empresa, 40) ? texto(b.empresa, 40).toUpperCase() : null); }
    if (b.data_admissao !== undefined) {
        const d = dataValida(b.data_admissao);
        if (b.data_admissao && !d) erros.push('Data de admissão inválida.');
        campos.push('data_admissao = ?');
        valores.push(d);
    }
    if (b.atende_lojas !== undefined) { campos.push('atende_lojas = ?'); valores.push(b.atende_lojas ? 1 : 0); }
    if (b.sem_folha !== undefined) { campos.push('sem_folha = ?'); valores.push(b.sem_folha ? 1 : 0); }
    if (b.observacao !== undefined) { campos.push('observacao = ?'); valores.push(texto(b.observacao, 2000)); }
    if (b.ativo !== undefined) {
        if (b.ativo) {
            campos.push('ativo = 1', 'data_desligamento = NULL', 'motivo_desligamento = NULL');
        } else {
            const d = b.data_desligamento ? dataValida(b.data_desligamento) : hojeLocal();
            if (!d) erros.push('Data do desligamento inválida.');
            campos.push('ativo = 0', 'data_desligamento = ?', 'motivo_desligamento = ?');
            valores.push(d, texto(b.motivo_desligamento, 150));
        }
    }
    return { campos, valores, erros };
}

// GET /api/folha/cadastro — todos (a tela filtra ativos/desligados), com a situação na última folha.
router.get('/cadastro', async (req, res) => {
    if (!(await exigirCadastro(res))) return;
    try {
        const [rows] = await gerencialPool.query(
            `SELECT ${COLUNAS_CADASTRO}, u.competencia AS ultima_folha, u.situacao AS situacao_folha, u.pagar_em AS pagar_em_folha
             FROM funcionarios fu
             LEFT JOIN (
                SELECT ff.id_funcionario, c.competencia, ff.situacao, ff.pagar_em
                FROM folha_funcionarios ff
                JOIN folha_competencias c ON c.id = ff.id_competencia
                JOIN (SELECT ff2.id_funcionario, MAX(c2.competencia) AS comp
                      FROM folha_funcionarios ff2 JOIN folha_competencias c2 ON c2.id = ff2.id_competencia
                      WHERE ff2.id_funcionario IS NOT NULL GROUP BY ff2.id_funcionario) m
                  ON m.id_funcionario = ff.id_funcionario AND m.comp = c.competencia
             ) u ON u.id_funcionario = fu.id
             GROUP BY fu.id
             ORDER BY fu.nome`
        );
        res.json(rows);
    } catch (e) {
        console.error('Folha: erro ao listar cadastro:', e);
        res.status(500).json({ error: 'Erro ao listar funcionários.' });
    }
});

// POST /api/folha/cadastro { nome, loja, empresa, data_admissao, atende_lojas, sem_folha, observacao }
// Quem entra à mão normalmente está fora da folha (sem registro, avulso): sem_folha vem ligado por padrão.
router.post('/cadastro', async (req, res) => {
    if (!(await exigirCadastro(res))) return;
    const b = { sem_folha: true, ...(req.body || {}) };
    if (!nomeLimpo(b.nome)) return res.status(400).json({ error: 'Informe o nome.' });
    const { campos, valores, erros } = camposCadastro({ ...b, ativo: undefined });
    if (erros.length) return res.status(400).json({ error: erros.join(' ') });
    try {
        const [r] = await gerencialPool.query(`INSERT INTO funcionarios SET ${campos.join(', ')}`, valores);
        res.status(201).json({ id: r.insertId });
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Já existe um funcionário com esse nome.' });
        console.error('Folha: erro ao criar funcionário:', e);
        res.status(500).json({ error: 'Erro ao criar funcionário.' });
    }
});

// PUT /api/folha/cadastro/:id — edita, desliga ({ ativo: false, data_desligamento, motivo_desligamento }) ou reativa.
router.put('/cadastro/:id', async (req, res) => {
    if (!(await exigirCadastro(res))) return;
    const { campos, valores, erros } = camposCadastro(req.body || {});
    if (erros.length) return res.status(400).json({ error: erros.join(' ') });
    if (!campos.length) return res.status(400).json({ error: 'Nada para alterar.' });
    try {
        const [r] = await gerencialPool.query(`UPDATE funcionarios SET ${campos.join(', ')} WHERE id = ?`, [...valores, req.params.id]);
        if (!r.affectedRows) return res.status(404).json({ error: 'Funcionário não encontrado.' });
        res.json({ message: 'Atualizado.' });
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Já existe um funcionário com esse nome.' });
        console.error('Folha: erro ao atualizar funcionário:', e);
        res.status(500).json({ error: 'Erro ao atualizar funcionário.' });
    }
});

// GET /api/folha/cadastro/:id/ficha — tudo da pessoa, mês a mês: adiantamento, folha, extras e o que
// as lojas pagaram para ela (dobra, passagem, diária...) nos últimos 12 meses.
router.get('/cadastro/:id/ficha', async (req, res) => {
    if (!(await exigirCadastro(res))) return;
    try {
        const [fu] = await gerencialPool.query(`SELECT ${COLUNAS_CADASTRO} FROM funcionarios fu WHERE fu.id = ?`, [req.params.id]);
        if (!fu.length) return res.status(404).json({ error: 'Funcionário não encontrado.' });
        const [folha] = await gerencialPool.query(
            `SELECT f.*, c.competencia FROM folha_funcionarios f JOIN folha_competencias c ON c.id = f.id_competencia
             WHERE f.id_funcionario = ? ORDER BY c.competencia DESC LIMIT 24`, [req.params.id]
        );
        const [extras] = await gerencialPool.query(
            `SELECT x.*, c.competencia FROM folha_extras x JOIN folha_competencias c ON c.id = x.id_competencia
             WHERE x.id_funcionario = ? ORDER BY c.competencia DESC LIMIT 60`, [req.params.id]
        );
        const hoje = hojeLocal();
        const desde = `${somarDias(`${hoje.slice(0, 7)}-01`, -335).slice(0, 7)}-01`;
        let lojas = [];
        if (await despesaTemFuncionario(gerencialPool)) {
            [lojas] = await gerencialPool.query(
                `SELECT d.ID AS id, DATE_FORMAT(d.dsp_datadesp, '%Y-%m-%d') AS data, d.dsp_filial AS filial,
                        d.dsp_tipo AS tipo, d.dsp_descricao AS descricao, d.dsp_valordsp AS valor
                 FROM despesa_caixa d
                 WHERE d.id_funcionario = ? AND d.dsp_status = 1 AND d.dsp_natureza = 'despesa' AND d.dsp_datadesp >= ?
                 ORDER BY d.dsp_datadesp DESC, d.ID DESC`, [req.params.id, desde]
            );
        }

        const meses = {};
        const mes = chave => (meses[chave] = meses[chave] || {
            competencia: chave, adiant_pago: 0, folha: 0, pagar_em: null, situacao: null, extras: 0, lojas: 0, lojas_por_tipo: {}
        });
        const linhasFolha = folha.map(calcularLinha);
        for (const f of linhasFolha) {
            const m = mes(f.competencia);
            m.adiant_pago = dinheiro(m.adiant_pago + Number(f.adiant_pago || 0));
            if (['FIM_MES', 'QUINTO_DIA'].includes(f.pagar_em)) m.folha = dinheiro(m.folha + Number(f.liquido || 0) + Number(f.ajuste || 0));
            m.pagar_em = f.pagar_em;
            m.situacao = f.situacao;
        }
        for (const x of extras) {
            const m = mes(x.competencia);
            m.extras = dinheiro(m.extras + Number(x.valor || 0));
        }
        for (const l of lojas) {
            const m = mes(l.data.slice(0, 7));
            const v = Number(l.valor || 0);
            m.lojas = dinheiro(m.lojas + v);
            const tipo = l.tipo || 'Outros';
            m.lojas_por_tipo[tipo] = dinheiro((m.lojas_por_tipo[tipo] || 0) + v);
        }
        const listaMeses = Object.values(meses)
            .map(m => ({ ...m, total: dinheiro(m.adiant_pago + m.folha + m.extras + m.lojas) }))
            .sort((a, b) => b.competencia.localeCompare(a.competencia));

        res.json({
            funcionario: fu[0],
            meses: listaMeses,
            folha: linhasFolha,
            extras,
            lojas: lojas.map(l => ({ ...l, valor: Number(l.valor) }))
        });
    } catch (e) {
        console.error('Folha: erro ao montar ficha:', e);
        res.status(500).json({ error: 'Erro ao carregar a ficha.' });
    }
});

// ---------------------------------------------------------------- avisos
// "O que precisa da sua atenção": sai sozinho da última folha importada e do cadastro.

const RE_DESLIGAMENTO = /RESCIS|DISPENS|DEMISS|DEMIT|DESLIG/;
const RE_AFASTADO = /INSS|BENEF|LICEN|AFAST|MATERNIDADE/;
const RE_FERIAS = /F[EÉ]RIAS DE (\d{2})\/(\d{2})\/(\d{4}) AT[EÉ] (\d{2})\/(\d{2})\/(\d{4})/;

function ddmm(iso) {
    return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
}

async function lerIgnorados() {
    try {
        const [rows] = await gerencialPool.query('SELECT chave FROM folha_avisos_ignorados');
        return new Set(rows.map(r => r.chave));
    } catch (e) {
        return new Set();
    }
}

// GET /api/folha/avisos
router.get('/avisos', async (req, res) => {
    try {
        const avisos = [];
        const [[ult]] = await gerencialPool.query('SELECT id, competencia FROM folha_competencias ORDER BY competencia DESC LIMIT 1');
        const temCadastro = await cadastroDisponivel();
        const ignorados = await lerIgnorados();
        const hoje = hojeLocal();

        if (ult) {
            const [linhas] = await gerencialPool.query(
                `SELECT f.*${temCadastro ? ', fu.ativo AS cad_ativo, fu.nome AS cad_nome' : ''}
                 FROM folha_funcionarios f ${temCadastro ? 'LEFT JOIN funcionarios fu ON fu.id = f.id_funcionario' : ''}
                 WHERE f.id_competencia = ? ORDER BY f.funcionario`, [ult.id]
            );
            const [extrasSemValor] = await gerencialPool.query(
                'SELECT funcionario FROM folha_extras WHERE id_competencia = ? AND valor IS NULL ORDER BY funcionario', [ult.id]
            );
            const grupo = (tipo, titulo, itens, cor) => {
                if (itens.length) avisos.push({ tipo, titulo, itens, cor, competencia: ult.competencia, id_competencia: ult.id });
            };
            grupo('pendente', `${linhas.filter(l => l.pagar_em === 'PENDENTE').length} sem folha processada em ${ult.competencia} — pedir a folha`,
                linhas.filter(l => l.pagar_em === 'PENDENTE').map(l => ({ nome: l.funcionario, id_funcionario: l.id_funcionario, detalhe: l.loja })), 'vermelho');
            grupo('verificar', `${linhas.filter(l => l.pagar_em === 'VERIFICAR').length} a verificar em ${ult.competencia} — decidir antes de pagar`,
                linhas.filter(l => l.pagar_em === 'VERIFICAR').map(l => ({ nome: l.funcionario, id_funcionario: l.id_funcionario, detalhe: l.loja })), 'amarelo');
            grupo('extra', `${extrasSemValor.length} extra(s) sem valor em ${ult.competencia}`,
                extrasSemValor.map(x => ({ nome: x.funcionario })), 'amarelo');

            const emFerias = [];
            const afastados = [];
            for (const l of linhas) {
                const sit = String(l.situacao || '').toUpperCase();
                const fer = sit.match(RE_FERIAS);
                if (fer) {
                    const fim = `${fer[6]}-${fer[5]}-${fer[4]}`;
                    if (fim >= hoje) emFerias.push({ nome: l.funcionario, id_funcionario: l.id_funcionario, detalhe: `até ${ddmm(fim)}` });
                } else if (RE_AFASTADO.test(sit)) {
                    afastados.push({ nome: l.funcionario, id_funcionario: l.id_funcionario, detalhe: l.situacao });
                }
                const texto = `${sit} ${String(l.observacao || '').toUpperCase()}`;
                if (temCadastro && l.id_funcionario && Number(l.cad_ativo) === 1 && RE_DESLIGAMENTO.test(texto)) {
                    const chave = `deslig:${l.id_funcionario}:${ult.competencia}`;
                    if (!ignorados.has(chave)) {
                        avisos.push({
                            tipo: 'desligar', chave, cor: 'vermelho', id_funcionario: l.id_funcionario,
                            titulo: `${l.cad_nome || l.funcionario}: a folha indica saída — marcar como desligado?`,
                            detalhe: l.situacao || l.observacao, acoes: ['desligar', 'ignorar']
                        });
                    }
                }
            }
            grupo('ferias', `${emFerias.length} de férias`, emFerias, 'azul');
            grupo('afastado', `${afastados.length} afastado(s) (INSS, licença, benefício)`, afastados, 'azul');
        }

        if (temCadastro) {
            // Ativos que já estiveram numa folha e não vieram na última.
            if (ult) {
                const [ausentes] = await gerencialPool.query(
                    `SELECT fu.id, fu.nome, fu.loja FROM funcionarios fu
                     WHERE fu.ativo = 1 AND fu.sem_folha = 0
                       AND EXISTS (SELECT 1 FROM folha_funcionarios f WHERE f.id_funcionario = fu.id)
                       AND NOT EXISTS (SELECT 1 FROM folha_funcionarios f WHERE f.id_funcionario = fu.id AND f.id_competencia = ?)
                     ORDER BY fu.nome`, [ult.id]
                );
                for (const a of ausentes) {
                    const chave = `ausente:${a.id}:${ult.competencia}`;
                    if (ignorados.has(chave)) continue;
                    avisos.push({
                        tipo: 'ausente', chave, cor: 'amarelo', id_funcionario: a.id,
                        titulo: `${a.nome} não veio na folha de ${ult.competencia} — saiu?`,
                        detalhe: a.loja, acoes: ['desligar', 'fora_folha', 'ignorar']
                    });
                }
            }
            // Fim do contrato de experiência (45 e 90 dias) nos próximos 10 dias.
            const [comAdmissao] = await gerencialPool.query(
                `SELECT id, nome, loja, DATE_FORMAT(data_admissao, '%Y-%m-%d') AS adm FROM funcionarios
                 WHERE ativo = 1 AND data_admissao IS NOT NULL AND data_admissao >= ?`, [somarDias(hoje, -100)]
            );
            const limite = somarDias(hoje, 10);
            for (const f of comAdmissao) {
                for (const dias of [45, 90]) {
                    const fim = somarDias(f.adm, dias - 1);
                    const chave = `exp${dias}:${f.id}`;
                    if (fim >= hoje && fim <= limite && !ignorados.has(chave)) {
                        avisos.push({
                            tipo: 'experiencia', chave, cor: 'amarelo', id_funcionario: f.id,
                            titulo: `${f.nome}: experiência de ${dias} dias termina em ${ddmm(fim)}`,
                            detalhe: f.loja, acoes: ['ignorar']
                        });
                    }
                }
            }
        }

        const ordem = { vermelho: 0, amarelo: 1, azul: 2 };
        avisos.sort((a, b) => ordem[a.cor] - ordem[b.cor]);
        res.json({ avisos, cadastro: temCadastro, competencia: ult ? ult.competencia : null });
    } catch (e) {
        console.error('Folha: erro ao montar avisos:', e);
        res.status(500).json({ error: 'Erro ao montar os avisos.' });
    }
});

// POST /api/folha/avisos/ignorar { chave }
router.post('/avisos/ignorar', async (req, res) => {
    const chave = String((req.body && req.body.chave) || '').slice(0, 80);
    if (!/^(deslig|ausente|exp45|exp90):\d+(:\d{4}-\d{2})?$/.test(chave)) return res.status(400).json({ error: 'Aviso inválido.' });
    try {
        await gerencialPool.query('INSERT IGNORE INTO folha_avisos_ignorados (chave) VALUES (?)', [chave]);
        res.json({ message: 'Aviso ignorado.' });
    } catch (e) {
        console.error('Folha: erro ao ignorar aviso:', e);
        res.status(500).json({ error: 'Erro ao ignorar o aviso.' });
    }
});

module.exports = router;
module.exports._interno = { calcularLinha, montarResumo, digitalSenha };
