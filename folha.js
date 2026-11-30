// folha.js — Folha de Pagamento (módulo trancado por senha própria).
// O token do módulo fica só em sessionStorage (some ao fechar a aba) e vale 30 minutos.

const CHAVE_TOKEN_FOLHA = 'lucaFolhaToken';
const CHAVE_EXPIRA_FOLHA = 'lucaFolhaExpira';

const PAGAR_EM_LABEL = {
    FIM_MES: 'Fim do mês', QUINTO_DIA: '5º dia', NAO_PAGA: 'Não paga', VERIFICAR: 'Verificar', PENDENTE: 'Sem folha'
};

let competencias = [];
let dadosAtual = null;
let tabelaFuncionarios = null;
let tabelaExtras = null;
let timerSessao = null;

const fmt = v => (v === null || v === undefined || v === '') ? '' :
    Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtMoeda = cell => fmt(cell.getValue());
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

document.addEventListener('DOMContentLoaded', async () => {
    if (!getToken()) { window.location.href = 'login.html'; return; }
    document.getElementById('folha-user-name').textContent = getUserName();
    document.getElementById('logout-btn').addEventListener('click', () => { trancar(); logout(); });
    document.getElementById('btn-trancar').addEventListener('click', trancar);
    document.getElementById('form-senha').addEventListener('submit', handleDestrancar);
    document.getElementById('sel-competencia').addEventListener('change', e => carregarCompetencia(e.target.value));
    document.getElementById('btn-nova-competencia').addEventListener('click', handleNovaCompetencia);
    document.getElementById('arquivo-importar').addEventListener('change', handleImportar);
    document.getElementById('btn-exportar').addEventListener('click', handleExportar);
    document.getElementById('btn-status').addEventListener('click', handleStatusCompetencia);
    document.getElementById('btn-nova-extra').addEventListener('click', handleNovaExtra);
    ['filtro-loja', 'filtro-pagar'].forEach(id => document.getElementById(id).addEventListener('change', aplicarFiltros));
    document.getElementById('busca').addEventListener('input', aplicarFiltros);
    if (typeof feather !== 'undefined') feather.replace();

    try {
        const r = await fetch(`${apiUrlBase}/folha/status`, { headers: { Authorization: `Bearer ${getToken()}` } });
        if (r.status === 401 || r.status === 403) { logout(); return; }
        const st = await r.json();
        if (!st.disponivel) {
            document.getElementById('aviso-indisponivel').classList.remove('hidden');
            document.querySelector('#form-senha button[type=submit]').disabled = true;
            return;
        }
    } catch (e) { /* segue para a tela de senha */ }

    if (tokenFolha()) await abrirModulo();
    else document.getElementById('senha-folha').focus();
});

// ---------------------------------------------------------------- sessão do módulo

function tokenFolha() {
    const t = sessionStorage.getItem(CHAVE_TOKEN_FOLHA);
    const expira = Number(sessionStorage.getItem(CHAVE_EXPIRA_FOLHA) || 0);
    if (!t || expira <= Date.now()) { sessionStorage.removeItem(CHAVE_TOKEN_FOLHA); return null; }
    return t;
}

function trancar() {
    sessionStorage.removeItem(CHAVE_TOKEN_FOLHA);
    sessionStorage.removeItem(CHAVE_EXPIRA_FOLHA);
    clearInterval(timerSessao);
    dadosAtual = null;
    if (tabelaFuncionarios) { tabelaFuncionarios.destroy(); tabelaFuncionarios = null; }
    if (tabelaExtras) { tabelaExtras.destroy(); tabelaExtras = null; }
    document.getElementById('cards-resumo').innerHTML = '';
    document.getElementById('resumo-loja').innerHTML = '';
    document.getElementById('resumo-empresa').innerHTML = '';
    document.getElementById('tela-folha').classList.add('hidden');
    document.getElementById('tela-bloqueio').classList.remove('hidden');
    document.getElementById('btn-trancar').classList.add('hidden');
    document.getElementById('sessao-restante').classList.add('hidden');
    const senha = document.getElementById('senha-folha');
    senha.value = '';
    senha.focus();
}

function iniciarContagem() {
    clearInterval(timerSessao);
    const el = document.getElementById('sessao-restante');
    el.classList.remove('hidden');
    const tick = () => {
        const resta = Number(sessionStorage.getItem(CHAVE_EXPIRA_FOLHA) || 0) - Date.now();
        if (resta <= 0) { trancar(); return; }
        el.textContent = `Tranca em ${Math.ceil(resta / 60000)} min`;
    };
    tick();
    timerSessao = setInterval(tick, 15000);
}

async function handleDestrancar(e) {
    e.preventDefault();
    const erro = document.getElementById('erro-senha');
    erro.classList.add('hidden');
    const senha = document.getElementById('senha-folha');
    try {
        const r = await fetch(`${apiUrlBase}/folha/desbloquear`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ senha: senha.value })
        });
        senha.value = '';
        const dados = await r.json().catch(() => ({}));
        if (!r.ok) { erro.textContent = dados.error || 'Não foi possível destrancar.'; erro.classList.remove('hidden'); return; }
        sessionStorage.setItem(CHAVE_TOKEN_FOLHA, dados.token);
        sessionStorage.setItem(CHAVE_EXPIRA_FOLHA, String(Date.now() + dados.expiraEmMinutos * 60000 - 5000));
        await abrirModulo();
    } catch (err) {
        erro.textContent = 'Falha de comunicação com o servidor.';
        erro.classList.remove('hidden');
    }
}

async function abrirModulo() {
    document.getElementById('tela-bloqueio').classList.add('hidden');
    document.getElementById('tela-folha').classList.remove('hidden');
    document.getElementById('btn-trancar').classList.remove('hidden');
    iniciarContagem();
    await carregarCompetencias();
}

// Toda chamada do módulo passa por aqui: se o servidor disser que trancou, volta para a senha.
async function apiFolha(caminho, opcoes = {}) {
    const token = tokenFolha();
    if (!token) { trancar(); throw new Error('trancado'); }
    const r = await fetch(`${apiUrlBase}/folha${caminho}`, {
        ...opcoes,
        headers: { Authorization: `Bearer ${getToken()}`, 'X-Folha-Token': token, 'Content-Type': 'application/json', ...(opcoes.headers || {}) }
    });
    const dados = await r.json().catch(() => ({}));
    if (r.status === 401 && dados.trancado) { trancar(); throw new Error('trancado'); }
    if (r.status === 401 || (r.status === 403 && !dados.error)) { logout(); throw new Error('sessão'); }
    if (!r.ok) {
        const msg = (dados.error || 'Erro.') + (dados.detalhes ? '\n\n' + dados.detalhes.join('\n') : '');
        await dialogoAviso(msg, 'erro');
        throw new Error(msg);
    }
    return dados;
}

// ---------------------------------------------------------------- competências

async function carregarCompetencias(selecionar) {
    competencias = await apiFolha('/competencias');
    const sel = document.getElementById('sel-competencia');
    sel.innerHTML = competencias.length
        ? competencias.map(c => `<option value="${esc(c.id)}">${esc(c.competencia)}${c.status === 'fechada' ? ' (fechada)' : ''}</option>`).join('')
        : '<option value="">Nenhuma competência</option>';
    const alvo = selecionar || (competencias[0] && competencias[0].id);
    if (alvo) { sel.value = alvo; await carregarCompetencia(alvo); }
    else renderVazio();
}

function renderVazio() {
    document.getElementById('cards-resumo').innerHTML =
        '<div class="col-span-4 text-sm text-gray-500 bg-white border rounded-lg p-6 text-center">Crie uma competência (ex.: 2026-11) e importe o arquivo de conferência.</div>';
    document.getElementById('status-competencia').textContent = '';
    document.getElementById('btn-status').classList.add('hidden');
}

async function carregarCompetencia(id) {
    if (!id) return renderVazio();
    dadosAtual = await apiFolha(`/competencias/${id}`);
    renderCabecalho();
    renderResumo();
    renderFuncionarios();
    renderExtras();
}

function competenciaFechada() {
    return dadosAtual && dadosAtual.competencia.status === 'fechada';
}

function renderCabecalho() {
    const fechada = competenciaFechada();
    const st = document.getElementById('status-competencia');
    st.textContent = fechada ? 'FECHADA' : 'ABERTA';
    st.className = `text-xs font-bold px-2 py-1 rounded ${fechada ? 'bg-gray-200 text-gray-700' : 'bg-green-100 text-green-800'}`;
    const btn = document.getElementById('btn-status');
    btn.classList.remove('hidden');
    btn.textContent = fechada ? 'REABRIR' : 'FECHAR COMPETÊNCIA';
    document.getElementById('btn-nova-extra').disabled = fechada;

    const lojas = [...new Set(dadosAtual.funcionarios.map(f => f.loja))].sort();
    const filtro = document.getElementById('filtro-loja');
    const atual = filtro.value;
    filtro.innerHTML = '<option value="">Todas as lojas</option>' + lojas.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
    if (lojas.includes(atual)) filtro.value = atual;
}

async function handleNovaCompetencia() {
    const hoje = new Date();
    const sugestao = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
    const competencia = await dialogoTexto('Nova competência', sugestao, 'Mês da folha no formato AAAA-MM.');
    if (!competencia) return;
    try {
        const r = await apiFolha('/competencias', { method: 'POST', body: JSON.stringify({ competencia: competencia.trim() }) });
        await carregarCompetencias(r.id);
    } catch (e) { /* aviso já exibido */ }
}

async function handleStatusCompetencia() {
    if (!dadosAtual) return;
    const fechar = !competenciaFechada();
    const ok = await dialogoConfirmar(fechar
        ? 'Fechar a competência? Depois de fechada, nada pode ser alterado até reabrir.'
        : 'Reabrir a competência para alterações?', { titulo: fechar ? 'Fechar competência' : 'Reabrir competência' });
    if (!ok) return;
    try {
        await apiFolha(`/competencias/${dadosAtual.competencia.id}`, { method: 'PUT', body: JSON.stringify({ status: fechar ? 'fechada' : 'aberta' }) });
        await carregarCompetencias(dadosAtual.competencia.id);
    } catch (e) { /* aviso já exibido */ }
}

async function handleImportar(e) {
    const arquivo = e.target.files[0];
    e.target.value = '';
    if (!arquivo || !dadosAtual) return;
    let conteudo;
    try {
        conteudo = JSON.parse(await arquivo.text());
    } catch (err) {
        return dialogoAviso('O arquivo não é um JSON válido.', 'erro');
    }
    const qtdF = (conteudo.funcionarios || []).length;
    const qtdX = (conteudo.extras || []).length;
    if (conteudo.competencia && conteudo.competencia !== dadosAtual.competencia.competencia) {
        const seguir = await dialogoConfirmar(
            `O arquivo é da competência ${conteudo.competencia}, mas a selecionada é ${dadosAtual.competencia.competencia}. Importar mesmo assim?`,
            { titulo: 'Competência diferente', perigo: true });
        if (!seguir) return;
    }
    const ok = await dialogoConfirmar(
        `Importar ${qtdF} funcionário(s) e ${qtdX} extra(s) em ${dadosAtual.competencia.competencia}?\nO que já estiver nesta competência será substituído.`,
        { titulo: 'Importar conferência', perigo: true, textoOk: 'Importar' });
    if (!ok) return;
    try {
        const r = await apiFolha(`/competencias/${dadosAtual.competencia.id}/importar`, {
            method: 'POST', body: JSON.stringify({ funcionarios: conteudo.funcionarios || [], extras: conteudo.extras || [] })
        });
        await carregarCompetencia(dadosAtual.competencia.id);
        dialogoAviso(r.message, 'sucesso');
    } catch (err) { /* aviso já exibido */ }
}

// ---------------------------------------------------------------- resumo

function renderResumo() {
    const r = dadosAtual.resumo;
    const f = dadosAtual.funcionarios;
    const qtd = st => f.filter(x => x.pagar_em === st).length;
    const card = (titulo, valor, sub, cor) => `
        <div class="bg-white rounded-lg border border-gray-200 shadow-sm p-3">
            <div class="text-[10px] font-bold uppercase text-gray-500">${titulo}</div>
            <div class="text-lg font-bold card-num ${cor}">${valor}</div>
            <div class="text-[11px] text-gray-500">${sub}</div>
        </div>`;
    document.getElementById('cards-resumo').innerHTML = [
        card('Total a pagar (folha + extras)', `R$ ${fmt(r.total_geral)}`, `${qtd('FIM_MES')} funcionário(s) no fim do mês`, 'text-indigo-700'),
        card('Extras', `R$ ${fmt(r.total_extras)}`, r.extras_sem_valor ? `${r.extras_sem_valor} extra(s) sem valor` : 'todas com valor', r.extras_sem_valor ? 'text-amber-600' : 'text-gray-800'),
        card('A verificar', String(qtd('VERIFICAR')), 'decidir antes de pagar', qtd('VERIFICAR') ? 'text-amber-600' : 'text-gray-800'),
        card('Sem folha processada', String(qtd('PENDENTE')), 'receberam adiantamento, falta holerite', qtd('PENDENTE') ? 'text-red-600' : 'text-gray-800')
    ].join('');

    const tabelaResumo = obj => {
        const linhas = Object.entries(obj).sort((a, b) => a[0].localeCompare(b[0]));
        const tot = linhas.reduce((s, [, v]) => s + v.a_pagar + v.extras, 0);
        return `<table class="w-full">
            <thead class="bg-gray-50 text-gray-500 uppercase text-[10px]"><tr>
                <th class="text-left px-4 py-1.5">Nome</th><th class="text-right px-2">Folha</th><th class="text-right px-2">Extras</th>
                <th class="text-right px-2">5º dia</th><th class="text-right px-2">Pendentes</th><th class="text-right px-4">Com dif.</th></tr></thead>
            <tbody>${linhas.map(([nome, v]) => `<tr class="border-t">
                <td class="px-4 py-1.5 font-semibold">${esc(nome)}</td><td class="text-right px-2 card-num">${fmt(v.a_pagar)}</td>
                <td class="text-right px-2 card-num">${fmt(v.extras)}</td><td class="text-right px-2 card-num">${fmt(v.quinto_dia)}</td>
                <td class="text-right px-2 ${v.pendentes ? 'text-red-600 font-bold' : ''}">${v.pendentes || ''}</td>
                <td class="text-right px-4 ${v.com_diferenca ? 'text-red-600 font-bold' : ''}">${v.com_diferenca || ''}</td></tr>`).join('')}
                <tr class="border-t bg-gray-50 font-bold"><td class="px-4 py-1.5">TOTAL (folha + extras)</td><td colspan="5" class="text-right px-4 card-num">R$ ${fmt(tot)}</td></tr>
            </tbody></table>`;
    };
    document.getElementById('resumo-loja').innerHTML = tabelaResumo(r.por_loja);
    document.getElementById('resumo-empresa').innerHTML = tabelaResumo(r.por_empresa);
}

// ---------------------------------------------------------------- tabelas

function classeLinha(row) {
    const d = row.getData();
    const el = row.getElement();
    el.classList.remove('linha-verificar', 'linha-cinza', 'linha-pendente');
    if (d.pagar_em === 'VERIFICAR') el.classList.add('linha-verificar');
    else if (d.pagar_em === 'PENDENTE') el.classList.add('linha-pendente');
    else if (d.pagar_em === 'NAO_PAGA' || d.pagar_em === 'QUINTO_DIA') el.classList.add('linha-cinza');
}

function renderFuncionarios() {
    const editavel = !competenciaFechada();
    const colunas = [
        { title: 'Loja', field: 'loja', width: 120 },
        { title: 'Funcionário', field: 'funcionario', minWidth: 220, frozen: true },
        { title: 'Empresa', field: 'empresa', width: 110 },
        { title: 'Situação', field: 'situacao', width: 150, tooltip: true },
        { title: 'Adiant. pago 15', field: 'adiant_pago', hozAlign: 'right', formatter: fmtMoeda, width: 105 },
        { title: 'Adiant. folha', field: 'adiant_folha', hozAlign: 'right', formatter: fmtMoeda, width: 95 },
        { title: 'Estorno CT', field: 'estorno_ct', hozAlign: 'right', formatter: fmtMoeda, width: 85 },
        {
            title: 'Diferença', field: 'diferenca', hozAlign: 'right', width: 85,
            formatter: c => { const v = c.getValue(); if (v === null || Math.abs(v) < 0.01) return v === null ? '' : '-'; return `<span class="text-red-600 font-bold">${fmt(v)}</span>`; }
        },
        { title: 'Líquido folha', field: 'liquido', hozAlign: 'right', formatter: fmtMoeda, width: 95 },
        { title: 'Ajuste', field: 'ajuste', hozAlign: 'right', formatter: fmtMoeda, width: 80, editor: editavel ? 'number' : false, editorParams: { step: 0.01 } },
        { title: 'A pagar', field: 'a_pagar', hozAlign: 'right', width: 95, formatter: c => `<strong>${fmt(c.getValue())}</strong>` },
        {
            title: 'Pagar em', field: 'pagar_em', width: 100, formatter: c => PAGAR_EM_LABEL[c.getValue()] || c.getValue(),
            editor: editavel ? 'list' : false, editorParams: { values: PAGAR_EM_LABEL }
        },
        { title: 'Pago', field: 'pago', width: 55, hozAlign: 'center', formatter: 'tickCross', editor: editavel ? true : false },
        { title: 'Observação', field: 'observacao', minWidth: 260, editor: editavel ? 'textarea' : false, formatter: 'textarea' }
    ];
    if (tabelaFuncionarios) tabelaFuncionarios.destroy();
    tabelaFuncionarios = new Tabulator('#tabela-funcionarios', {
        data: dadosAtual.funcionarios,
        columns: colunas,
        layout: 'fitDataStretch',
        maxHeight: '60vh',
        groupBy: 'loja',
        rowFormatter: classeLinha,
        placeholder: 'Nenhum funcionário nesta competência.'
    });
    tabelaFuncionarios.on('cellEdited', handleEdicaoFuncionario);
    tabelaFuncionarios.on('tableBuilt', aplicarFiltros);
}

async function handleEdicaoFuncionario(cell) {
    const campo = cell.getField();
    const linha = cell.getRow().getData();
    try {
        await apiFolha(`/funcionarios/${linha.id}`, { method: 'PUT', body: JSON.stringify({ [campo]: cell.getValue() }) });
        await carregarCompetencia(dadosAtual.competencia.id);
    } catch (e) {
        cell.restoreOldValue();
    }
}

function aplicarFiltros() {
    if (!tabelaFuncionarios) return;
    const loja = document.getElementById('filtro-loja').value;
    const pagar = document.getElementById('filtro-pagar').value;
    const busca = document.getElementById('busca').value.trim().toUpperCase();
    tabelaFuncionarios.setFilter(d =>
        (!loja || d.loja === loja) && (!pagar || d.pagar_em === pagar) &&
        (!busca || d.funcionario.toUpperCase().includes(busca)));
}

function renderExtras() {
    const editavel = !competenciaFechada();
    if (tabelaExtras) tabelaExtras.destroy();
    tabelaExtras = new Tabulator('#tabela-extras', {
        data: dadosAtual.extras,
        layout: 'fitDataStretch',
        placeholder: 'Nenhuma extra nesta competência.',
        columns: [
            { title: 'Loja', field: 'loja', width: 120 },
            { title: 'Funcionário', field: 'funcionario', minWidth: 220 },
            { title: 'Empresa', field: 'empresa', width: 110 },
            {
                title: 'Valor', field: 'valor', hozAlign: 'right', width: 110, editor: editavel ? 'number' : false,
                formatter: c => c.getValue() === null ? '<span class="text-amber-600 font-bold">preencher</span>' : `<strong>${fmt(c.getValue())}</strong>`
            },
            { title: 'Motivo', field: 'motivo', minWidth: 240, editor: editavel ? 'input' : false },
            { title: 'Referência', field: 'referencia', minWidth: 240, editor: editavel ? 'input' : false },
            { title: 'Pago', field: 'pago', width: 55, hozAlign: 'center', formatter: 'tickCross', editor: editavel ? true : false },
            {
                title: '', width: 40, hozAlign: 'center', headerSort: false, visible: editavel,
                formatter: () => '<span title="Excluir" class="text-red-500 cursor-pointer">✕</span>',
                cellClick: (e, cell) => handleExcluirExtra(cell.getRow().getData())
            }
        ]
    });
    tabelaExtras.on('cellEdited', async cell => {
        try {
            await apiFolha(`/extras/${cell.getRow().getData().id}`, { method: 'PUT', body: JSON.stringify({ [cell.getField()]: cell.getValue() }) });
            await carregarCompetencia(dadosAtual.competencia.id);
        } catch (e) { cell.restoreOldValue(); }
    });
}

async function handleNovaExtra() {
    if (!dadosAtual || competenciaFechada()) return;
    const funcionario = await dialogoTexto('Nova extra', '', 'Nome do funcionário:');
    if (!funcionario) return;
    const existente = dadosAtual.funcionarios.find(f => f.funcionario.toUpperCase() === funcionario.trim().toUpperCase());
    const loja = existente ? existente.loja : await dialogoTexto('Nova extra', '', 'Loja:');
    if (!loja) return;
    const empresa = existente ? existente.empresa : await dialogoTexto('Nova extra', '', 'Empresa:');
    if (!empresa) return;
    const valor = await dialogoTexto('Nova extra', '', 'Valor (deixe em branco para preencher depois):');
    if (valor === null) return;
    const motivo = await dialogoTexto('Nova extra', '', 'Motivo:');
    try {
        await apiFolha(`/competencias/${dadosAtual.competencia.id}/extras`, {
            method: 'POST',
            body: JSON.stringify({ funcionario: funcionario.trim().toUpperCase(), loja, empresa, valor: valor.trim() ? valor.replace(/\./g, '').replace(',', '.') : null, motivo })
        });
        await carregarCompetencia(dadosAtual.competencia.id);
    } catch (e) { /* aviso já exibido */ }
}

async function handleExcluirExtra(extra) {
    const ok = await dialogoConfirmar(`Excluir a extra de ${extra.funcionario}?`, { titulo: 'Excluir extra', perigo: true, textoOk: 'Excluir' });
    if (!ok) return;
    try {
        await apiFolha(`/extras/${extra.id}`, { method: 'DELETE' });
        await carregarCompetencia(dadosAtual.competencia.id);
    } catch (e) { /* aviso já exibido */ }
}

// ---------------------------------------------------------------- exportação

function handleExportar() {
    if (!dadosAtual) return;
    const csv = v => {
        if (v === null || v === undefined) return '';
        if (typeof v === 'number') return v.toFixed(2).replace('.', ',');
        return `"${String(v).replace(/"/g, '""')}"`;
    };
    const linhas = [['Loja', 'Funcionário', 'Empresa', 'Situação', 'Adiant. pago 15', 'Adiant. folha', 'Estorno CT', 'Diferença', 'Líquido folha', 'Ajuste', 'A pagar', 'Pagar em', 'Pago', 'Observação']];
    for (const f of dadosAtual.funcionarios) {
        linhas.push([f.loja, f.funcionario, f.empresa, f.situacao, num(f.adiant_pago), num(f.adiant_folha), num(f.estorno_ct), f.diferenca,
            num(f.liquido), num(f.ajuste), f.a_pagar, PAGAR_EM_LABEL[f.pagar_em], f.pago ? 'Sim' : 'Não', f.observacao]);
    }
    linhas.push([]);
    linhas.push(['EXTRAS']);
    for (const x of dadosAtual.extras) linhas.push([x.loja, x.funcionario, x.empresa, x.motivo, num(x.valor), '', '', '', '', '', num(x.valor), 'Extra', x.pago ? 'Sim' : 'Não', x.referencia]);
    const texto = '﻿' + linhas.map(l => l.map(csv).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `folha_${dadosAtual.competencia.competencia}.csv`;
    a.click();
    URL.revokeObjectURL(url);
}

function num(v) {
    return v === null || v === undefined || v === '' ? null : Number(v);
}
