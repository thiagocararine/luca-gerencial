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
let cadastro = [];
let cadastroCarregado = false;
let tabelaCadastro = null;
let cadastroEmEdicao = null; // { modo: 'novo' | 'editar' | 'desligar', func }

const fmt = v => (v === null || v === undefined || v === '') ? '' :
    Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtMoeda = cell => fmt(cell.getValue());
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normalizar = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
// Busca por parte do nome: cada palavra digitada precisa aparecer ("jo silva" acha "JOAO DA SILVA").
const casaBusca = (texto, busca) => { const alvo = normalizar(texto); return normalizar(busca).split(/\s+/).filter(Boolean).every(p => alvo.includes(p)); };
const dataBr = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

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
    document.querySelectorAll('.aba-folha').forEach(b => b.addEventListener('click', () => mostrarAba(b.dataset.aba)));
    ['cad-busca'].forEach(id => document.getElementById(id).addEventListener('input', aplicarFiltrosCadastro));
    ['cad-situacao', 'cad-loja', 'cad-so-cobrem'].forEach(id => document.getElementById(id).addEventListener('change', aplicarFiltrosCadastro));
    document.getElementById('btn-novo-funcionario').addEventListener('click', () => abrirModalCadastro('novo'));
    document.getElementById('form-cadastro').addEventListener('submit', salvarCadastro);
    document.getElementById('cad-cancelar').addEventListener('click', fecharModalCadastro);
    document.getElementById('ficha-fechar').addEventListener('click', fecharFicha);
    document.getElementById('modal-ficha').addEventListener('click', e => { if (e.target.id === 'modal-ficha') fecharFicha(); });
    document.getElementById('lista-avisos').addEventListener('click', handleCliqueAviso);
    document.addEventListener('click', e => {
        const link = e.target.closest('[data-ficha]');
        if (link) abrirFicha(Number(link.dataset.ficha));
    });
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
    if (tabelaCadastro) { tabelaCadastro.destroy(); tabelaCadastro = null; }
    cadastro = [];
    cadastroCarregado = false;
    fecharFicha();
    fecharModalCadastro();
    document.getElementById('lista-avisos').innerHTML = '';
    document.getElementById('qtd-avisos').classList.add('hidden');
    mostrarAba('conferencia');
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
    carregarAvisos().catch(() => {});
}

function mostrarAba(aba) {
    document.querySelectorAll('.aba-folha').forEach(b => b.classList.toggle('ativa', b.dataset.aba === aba));
    ['conferencia', 'funcionarios', 'atencao'].forEach(n => document.getElementById(`painel-${n}`).classList.toggle('hidden', n !== aba));
    if (!tokenFolha()) return;
    if (aba === 'funcionarios' && !cadastroCarregado) carregarCadastro().catch(() => {});
    if (aba === 'atencao') carregarAvisos().catch(() => {});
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
        cadastroCarregado = false;
        carregarAvisos().catch(() => {});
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
        { title: 'Funcionário', field: 'funcionario', minWidth: 220, frozen: true, formatter: formatarNomeFicha },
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
    const busca = document.getElementById('busca').value.trim();
    tabelaFuncionarios.setFilter(d =>
        (!loja || d.loja === loja) && (!pagar || d.pagar_em === pagar) &&
        (!busca || casaBusca(d.funcionario, busca)));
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
            { title: 'Funcionário', field: 'funcionario', minWidth: 220, formatter: formatarNomeFicha },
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

// ---------------------------------------------------------------- cadastro de funcionários

function formatarNomeFicha(cell) {
    const d = cell.getRow().getData();
    return d.id_funcionario
        ? `<span class="link-ficha" data-ficha="${esc(d.id_funcionario)}" title="Abrir a ficha">${esc(cell.getValue())}</span>`
        : esc(cell.getValue());
}

async function carregarCadastro() {
    const aviso = document.getElementById('cad-indisponivel');
    try {
        cadastro = await apiFolhaSilenciosa('/cadastro');
    } catch (e) {
        if (e.status === 503) {
            aviso.textContent = e.message;
            aviso.classList.remove('hidden');
            document.getElementById('cad-secao').classList.add('hidden');
            document.getElementById('btn-novo-funcionario').disabled = true;
            return;
        }
        throw e;
    }
    aviso.classList.add('hidden');
    document.getElementById('cad-secao').classList.remove('hidden');
    document.getElementById('btn-novo-funcionario').disabled = false;
    cadastroCarregado = true;

    const lojas = [...new Set(cadastro.map(f => f.loja).filter(Boolean))].sort();
    const empresas = [...new Set(cadastro.map(f => f.empresa).filter(Boolean))].sort();
    const filtro = document.getElementById('cad-loja');
    const atual = filtro.value;
    filtro.innerHTML = '<option value="">Todas as lojas</option>' + lojas.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
    if (lojas.includes(atual)) filtro.value = atual;
    document.getElementById('lista-lojas-cad').innerHTML = lojas.map(l => `<option value="${esc(l)}">`).join('');
    document.getElementById('lista-empresas-cad').innerHTML = empresas.map(l => `<option value="${esc(l)}">`).join('');
    renderCadastro();
}

// Igual a apiFolha, mas devolve o erro (com status) em vez de abrir o aviso.
async function apiFolhaSilenciosa(caminho, opcoes = {}) {
    const token = tokenFolha();
    if (!token) { trancar(); throw new Error('trancado'); }
    const r = await fetch(`${apiUrlBase}/folha${caminho}`, {
        ...opcoes,
        headers: { Authorization: `Bearer ${getToken()}`, 'X-Folha-Token': token, 'Content-Type': 'application/json', ...(opcoes.headers || {}) }
    });
    const dados = await r.json().catch(() => ({}));
    if (r.status === 401 && dados.trancado) { trancar(); throw new Error('trancado'); }
    if (r.status === 401) { logout(); throw new Error('sessão'); }
    if (!r.ok) { const e = new Error(dados.error || 'Erro.'); e.status = r.status; throw e; }
    return dados;
}

function renderCadastro() {
    const colunas = [
        {
            title: 'Funcionário', field: 'nome', minWidth: 260, formatter: c => {
                const f = c.getRow().getData();
                const tags = [
                    f.atende_lojas ? '<span class="ml-1 text-[10px] bg-indigo-100 text-indigo-700 rounded px-1">cobre as lojas</span>' : '',
                    f.sem_folha ? '<span class="ml-1 text-[10px] bg-gray-100 text-gray-600 rounded px-1">fora da folha</span>' : ''
                ].join('');
                return `<span class="link-ficha font-semibold" data-ficha="${esc(f.id)}">${esc(f.nome)}</span>${tags}`;
            }
        },
        { title: 'Loja', field: 'loja', width: 130 },
        { title: 'Empresa', field: 'empresa', width: 120 },
        {
            title: 'Última folha', field: 'ultima_folha', width: 210, tooltip: c => c.getRow().getData().situacao_folha || '',
            formatter: c => {
                const f = c.getRow().getData();
                if (!f.ultima_folha) return '<span class="text-gray-400">—</span>';
                const sit = f.situacao_folha || PAGAR_EM_LABEL[f.pagar_em_folha] || '';
                return `${esc(f.ultima_folha)}${sit ? ` <span class="text-gray-500">· ${esc(sit)}</span>` : ''}`;
            }
        },
        { title: 'Admissão', field: 'data_admissao', width: 90, formatter: c => dataBr(c.getValue()) },
        {
            title: 'Cobre as lojas', field: 'atende_lojas', width: 95, hozAlign: 'center', formatter: 'tickCross',
            cellClick: (e, c) => alternarAtende(c.getRow().getData())
        },
        {
            title: 'Situação', field: 'ativo', width: 150, formatter: c => {
                const f = c.getRow().getData();
                return f.ativo
                    ? '<span class="text-green-700 font-bold">Ativo</span>'
                    : `<span class="text-gray-500" title="${esc(f.motivo_desligamento || '')}">Desligado ${dataBr(f.data_desligamento)}</span>`;
            }
        },
        {
            title: '', width: 150, headerSort: false, formatter: c => {
                const f = c.getRow().getData();
                return `<button data-acao="editar" class="text-[11px] font-bold text-gray-600 border rounded px-2 py-0.5 hover:bg-gray-50">EDITAR</button>
                    ${f.ativo
                        ? '<button data-acao="desligar" class="text-[11px] font-bold text-rose-700 border border-rose-200 rounded px-2 py-0.5 hover:bg-rose-50">DESLIGAR</button>'
                        : '<button data-acao="reativar" class="text-[11px] font-bold text-green-700 border border-green-200 rounded px-2 py-0.5 hover:bg-green-50">REATIVAR</button>'}`;
            },
            cellClick: (e, c) => {
                const acao = e.target.closest('[data-acao]')?.dataset.acao;
                const f = c.getRow().getData();
                if (acao === 'editar') abrirModalCadastro('editar', f);
                if (acao === 'desligar') abrirModalCadastro('desligar', f);
                if (acao === 'reativar') reativarFuncionario(f);
            }
        }
    ];
    if (tabelaCadastro) tabelaCadastro.destroy();
    tabelaCadastro = new Tabulator('#tabela-cadastro', {
        data: cadastro,
        columns: colunas,
        layout: 'fitDataStretch',
        maxHeight: '70vh',
        rowFormatter: row => row.getElement().classList.toggle('linha-desligado', !row.getData().ativo),
        placeholder: 'Ninguém no cadastro ainda. Ele se monta sozinho ao importar a folha.'
    });
    tabelaCadastro.on('tableBuilt', aplicarFiltrosCadastro);
}

function aplicarFiltrosCadastro() {
    if (!tabelaCadastro) return;
    const busca = document.getElementById('cad-busca').value.trim();
    const situacao = document.getElementById('cad-situacao').value;
    const loja = document.getElementById('cad-loja').value;
    const soCobrem = document.getElementById('cad-so-cobrem').checked;
    const filtro = f =>
        (situacao === 'todos' || (situacao === 'ativos' ? !!f.ativo : !f.ativo)) &&
        (!loja || f.loja === loja) && (!soCobrem || !!f.atende_lojas) &&
        (!busca || casaBusca(f.nome, busca));
    tabelaCadastro.setFilter(filtro);
    const ativos = cadastro.filter(f => f.ativo).length;
    document.getElementById('cad-contagem').textContent =
        `${cadastro.filter(filtro).length} na lista · ${ativos} ativo(s), ${cadastro.length - ativos} desligado(s)`;
}

function abrirModalCadastro(modo, func = null) {
    cadastroEmEdicao = { modo, func };
    const titulo = { novo: 'Novo funcionário', editar: `Editar — ${func && func.nome}`, desligar: `Desligar — ${func && func.nome}` }[modo];
    document.getElementById('cad-titulo').textContent = titulo;
    document.getElementById('cad-campos-edicao').classList.toggle('hidden', modo === 'desligar');
    document.getElementById('cad-campos-deslig').classList.toggle('hidden', modo !== 'desligar');
    document.getElementById('cad-erro').classList.add('hidden');
    const btn = document.getElementById('cad-salvar');
    btn.textContent = modo === 'desligar' ? 'DESLIGAR' : 'SALVAR';
    if (modo === 'desligar') {
        document.getElementById('cad-data-deslig').value = hojeIso();
        document.getElementById('cad-motivo').value = '';
    } else {
        const f = func || { sem_folha: 1, loja: document.getElementById('cad-loja').value };
        document.getElementById('cad-nome').value = f.nome || '';
        document.getElementById('cad-loja-input').value = f.loja || '';
        document.getElementById('cad-empresa').value = f.empresa || '';
        document.getElementById('cad-admissao').value = f.data_admissao || '';
        document.getElementById('cad-atende').checked = !!f.atende_lojas;
        document.getElementById('cad-sem-folha').checked = !!f.sem_folha;
        document.getElementById('cad-obs').value = f.observacao || '';
    }
    document.getElementById('modal-cadastro').classList.remove('hidden');
    (modo === 'desligar' ? document.getElementById('cad-motivo') : document.getElementById('cad-nome')).focus();
}

function fecharModalCadastro() {
    document.getElementById('modal-cadastro').classList.add('hidden');
    cadastroEmEdicao = null;
}

async function salvarCadastro(e) {
    e.preventDefault();
    if (!cadastroEmEdicao) return;
    const { modo, func } = cadastroEmEdicao;
    let corpo;
    if (modo === 'desligar') {
        corpo = { ativo: false, data_desligamento: document.getElementById('cad-data-deslig').value, motivo_desligamento: document.getElementById('cad-motivo').value };
    } else {
        corpo = {
            nome: document.getElementById('cad-nome').value,
            loja: document.getElementById('cad-loja-input').value,
            empresa: document.getElementById('cad-empresa').value,
            data_admissao: document.getElementById('cad-admissao').value || null,
            atende_lojas: document.getElementById('cad-atende').checked,
            sem_folha: document.getElementById('cad-sem-folha').checked,
            observacao: document.getElementById('cad-obs').value
        };
        if (!corpo.nome.trim()) return mostrarErroCadastro('Informe o nome.');
    }
    try {
        await apiFolhaSilenciosa(modo === 'novo' ? '/cadastro' : `/cadastro/${func.id}`, {
            method: modo === 'novo' ? 'POST' : 'PUT', body: JSON.stringify(corpo)
        });
    } catch (err) {
        if (err.message !== 'trancado') mostrarErroCadastro(err.message);
        return;
    }
    fecharModalCadastro();
    await depoisDeMudarCadastro(func && func.id);
}

function mostrarErroCadastro(msg) {
    const el = document.getElementById('cad-erro');
    el.textContent = msg;
    el.classList.remove('hidden');
}

async function depoisDeMudarCadastro(idFunc) {
    await carregarCadastro().catch(() => {});
    carregarAvisos().catch(() => {});
    if (idFunc && fichaAbertaId === idFunc) abrirFicha(idFunc);
}

async function alternarAtende(f) {
    try {
        await apiFolha(`/cadastro/${f.id}`, { method: 'PUT', body: JSON.stringify({ atende_lojas: !f.atende_lojas }) });
        await depoisDeMudarCadastro(f.id);
    } catch (e) { /* aviso já exibido */ }
}

async function reativarFuncionario(f) {
    const ok = await dialogoConfirmar(`Reativar ${f.nome}? Volta a aparecer na lista das lojas.`, { titulo: 'Reativar funcionário', textoOk: 'Reativar' });
    if (!ok) return;
    try {
        await apiFolha(`/cadastro/${f.id}`, { method: 'PUT', body: JSON.stringify({ ativo: true }) });
        await depoisDeMudarCadastro(f.id);
    } catch (e) { /* aviso já exibido */ }
}

// ---------------------------------------------------------------- ficha do funcionário

let fichaAbertaId = null;
let fichaAtual = null;

function fecharFicha() {
    document.getElementById('modal-ficha').classList.add('hidden');
    fichaAbertaId = null;
    fichaAtual = null;
}

async function abrirFicha(id) {
    if (!id) return;
    let dados;
    try {
        dados = await apiFolhaSilenciosa(`/cadastro/${id}/ficha`);
    } catch (e) {
        if (e.message !== 'trancado') dialogoAviso(e.message, 'erro');
        return;
    }
    fichaAbertaId = id;
    fichaAtual = dados;
    const f = dados.funcionario;
    document.getElementById('ficha-nome').textContent = f.nome;
    document.getElementById('ficha-sub').textContent = [
        f.loja, f.empresa,
        f.ativo ? 'Ativo' : `Desligado em ${dataBr(f.data_desligamento)}${f.motivo_desligamento ? ` (${f.motivo_desligamento})` : ''}`,
        f.data_admissao ? `admissão ${dataBr(f.data_admissao)}` : '',
        f.atende_lojas ? 'cobre as lojas' : '', f.sem_folha ? 'fora da folha' : ''
    ].filter(Boolean).join(' · ');

    const ultimos12 = dados.meses.slice(0, 12);
    const soma = campo => ultimos12.reduce((s, m) => s + Number(m[campo] || 0), 0);
    const tiposLoja = m => Object.entries(m.lojas_por_tipo).map(([t, v]) => `${esc(t)} ${fmt(v)}`).join(' · ');
    const linhasMes = dados.meses.length ? dados.meses.map(m => `
        <tr class="border-t">
            <td class="px-3 py-1.5 font-semibold">${esc(m.competencia)}</td>
            <td class="px-2 text-right card-num">${m.adiant_pago ? fmt(m.adiant_pago) : '-'}</td>
            <td class="px-2 text-right card-num">${m.folha ? fmt(m.folha) : '-'}${m.pagar_em && m.pagar_em !== 'FIM_MES' ? ` <span class="text-[10px] text-gray-500">${esc(PAGAR_EM_LABEL[m.pagar_em] || m.pagar_em)}</span>` : ''}</td>
            <td class="px-2 text-right card-num">${m.extras ? fmt(m.extras) : '-'}</td>
            <td class="px-2 text-right card-num" title="${tiposLoja(m)}">${m.lojas ? fmt(m.lojas) : '-'}</td>
            <td class="px-2 text-right card-num font-bold">${fmt(m.total)}</td>
            <td class="px-3 text-gray-500">${esc(m.situacao || '')}${m.lojas ? `<div class="text-[10px] text-indigo-700">${tiposLoja(m)}</div>` : ''}</td>
        </tr>`).join('') : '<tr><td colspan="7" class="px-3 py-4 text-center text-gray-400">Sem histórico ainda.</td></tr>';

    const lojas = dados.lojas.length ? dados.lojas.map(l => `
        <tr class="border-t"><td class="px-3 py-1">${dataBr(l.data)}</td><td class="px-2">${esc(l.filial)}</td><td class="px-2">${esc(l.tipo)}</td>
        <td class="px-2 text-gray-600">${esc(l.descricao)}</td><td class="px-3 text-right card-num">${fmt(l.valor)}</td></tr>`).join('')
        : '<tr><td colspan="5" class="px-3 py-4 text-center text-gray-400">Nenhum pagamento das lojas ligado a esta pessoa ainda. Aparece aqui quando a loja escolhe o funcionário ao lançar dobra, passagem, diária etc.</td></tr>';

    const obs = dados.folha.filter(x => x.observacao).map(x => `<li><strong>${esc(x.competencia)}:</strong> ${esc(x.observacao)}</li>`).join('');

    document.getElementById('ficha-corpo').innerHTML = `
        <div class="flex flex-wrap gap-2">
            <button data-ficha-acao="editar" class="px-3 py-1 border rounded font-bold text-[11px] hover:bg-gray-50">EDITAR</button>
            ${f.ativo
                ? '<button data-ficha-acao="desligar" class="px-3 py-1 border border-rose-200 text-rose-700 rounded font-bold text-[11px] hover:bg-rose-50">DESLIGAR</button>'
                : '<button data-ficha-acao="reativar" class="px-3 py-1 border border-green-200 text-green-700 rounded font-bold text-[11px] hover:bg-green-50">REATIVAR</button>'}
            ${f.observacao ? `<span class="text-gray-600 self-center">${esc(f.observacao)}</span>` : ''}
        </div>
        <section class="grid grid-cols-2 md:grid-cols-4 gap-3">
            ${[['Adiantamentos (12 meses)', soma('adiant_pago')], ['Folha (12 meses)', soma('folha')], ['Extras (12 meses)', soma('extras')], ['Pago pelas lojas (12 meses)', soma('lojas')]]
                .map(([t, v]) => `<div class="border rounded-lg p-3"><div class="text-[10px] font-bold uppercase text-gray-500">${t}</div><div class="text-base font-bold card-num">R$ ${fmt(v)}</div></div>`).join('')}
        </section>
        <section class="border rounded-lg overflow-hidden">
            <h3 class="font-bold text-gray-600 uppercase px-3 py-2 bg-gray-50 border-b">Mês a mês</h3>
            <table class="w-full">
                <thead class="text-gray-500 uppercase text-[10px]"><tr>
                    <th class="text-left px-3 py-1">Mês</th><th class="text-right px-2">Adiant. 15</th><th class="text-right px-2">Folha</th>
                    <th class="text-right px-2">Extras</th><th class="text-right px-2">Pago pela loja</th><th class="text-right px-2">Total</th><th class="text-left px-3">Situação</th></tr></thead>
                <tbody>${linhasMes}</tbody>
            </table>
        </section>
        <section class="border rounded-lg overflow-hidden">
            <h3 class="font-bold text-gray-600 uppercase px-3 py-2 bg-gray-50 border-b">Pagamentos das lojas (dobra, passagem, diária...) — 12 meses</h3>
            <table class="w-full"><tbody>${lojas}</tbody></table>
        </section>
        ${obs ? `<section class="border rounded-lg p-3"><h3 class="font-bold text-gray-600 uppercase mb-1">Observações da folha</h3><ul class="space-y-1 text-gray-700">${obs}</ul></section>` : ''}`;
    document.getElementById('ficha-corpo').querySelectorAll('[data-ficha-acao]').forEach(b => b.addEventListener('click', () => {
        const acao = b.dataset.fichaAcao;
        if (acao === 'reativar') reativarFuncionario(f);
        else abrirModalCadastro(acao, f);
    }));
    document.getElementById('modal-ficha').classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

// ---------------------------------------------------------------- avisos

let avisosAtuais = [];

async function carregarAvisos() {
    const r = await apiFolhaSilenciosa('/avisos');
    avisosAtuais = r.avisos;
    const importantes = r.avisos.filter(a => a.cor !== 'azul').length;
    const badge = document.getElementById('qtd-avisos');
    badge.textContent = importantes;
    badge.classList.toggle('hidden', !importantes);

    const cores = { vermelho: 'border-rose-500 bg-rose-50', amarelo: 'border-amber-400 bg-amber-50', azul: 'border-sky-400 bg-sky-50' };
    const botoes = {
        desligar: '<button data-aviso-acao="desligar" class="px-2 py-0.5 border border-rose-300 text-rose-700 bg-white rounded text-[11px] font-bold">DESLIGAR</button>',
        fora_folha: '<button data-aviso-acao="fora_folha" class="px-2 py-0.5 border bg-white rounded text-[11px] font-bold" title="Continua ativo, mas fora da folha (sem registro / avulso)">CONTINUA, FORA DA FOLHA</button>',
        ignorar: '<button data-aviso-acao="ignorar" class="px-2 py-0.5 border bg-white rounded text-[11px] font-bold text-gray-500">IGNORAR</button>'
    };
    const html = r.avisos.map((a, i) => `
        <div class="border-l-4 ${cores[a.cor]} rounded-r-lg px-4 py-2.5 text-xs" data-aviso="${i}">
            <div class="flex flex-wrap items-center gap-2">
                <span class="font-bold text-gray-800">${a.id_funcionario && !a.itens ? `<span class="link-ficha" data-ficha="${esc(a.id_funcionario)}">${esc(a.titulo)}</span>` : esc(a.titulo)}</span>
                <div class="flex-1"></div>
                ${(a.acoes || []).map(x => botoes[x]).join(' ')}
                ${['pendente', 'verificar'].includes(a.tipo) ? '<button data-aviso-acao="ver" class="px-2 py-0.5 border bg-white rounded text-[11px] font-bold">VER NA CONFERÊNCIA</button>' : ''}
            </div>
            ${a.detalhe ? `<div class="text-gray-500 mt-0.5">${esc(a.detalhe)}</div>` : ''}
            ${a.itens ? `<div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">${a.itens.map(it =>
                `${it.id_funcionario ? `<span class="link-ficha" data-ficha="${esc(it.id_funcionario)}">${esc(it.nome)}</span>` : esc(it.nome)}${it.detalhe ? ` <span class="text-gray-400">(${esc(it.detalhe)})</span>` : ''}`).join('<span class="text-gray-300">·</span>')}</div>` : ''}
        </div>`).join('');
    document.getElementById('lista-avisos').innerHTML = (html || '<div class="text-sm text-gray-500 bg-white border rounded-lg p-6 text-center">Nada pendente.</div>') +
        (r.cadastro ? '' : '<p class="text-[11px] text-gray-500 mt-3">Avisos de desligamento e de fim de experiência aparecem depois de instalar o cadastro de funcionários (migration 2026-12-04_funcionarios.sql).</p>');
}

async function handleCliqueAviso(e) {
    const botao = e.target.closest('[data-aviso-acao]');
    if (!botao) return;
    const aviso = avisosAtuais[Number(botao.closest('[data-aviso]').dataset.aviso)];
    const acao = botao.dataset.avisoAcao;
    try {
        if (acao === 'ver') {
            if (dadosAtual && dadosAtual.competencia.id !== aviso.id_competencia) {
                document.getElementById('sel-competencia').value = aviso.id_competencia;
                await carregarCompetencia(aviso.id_competencia);
            }
            document.getElementById('filtro-pagar').value = aviso.tipo === 'pendente' ? 'PENDENTE' : 'VERIFICAR';
            mostrarAba('conferencia');
            aplicarFiltros();
            return;
        }
        if (acao === 'desligar') {
            const nome = aviso.titulo.split(/:| não veio/)[0];
            const func = cadastro.find(f => f.id === aviso.id_funcionario) || { id: aviso.id_funcionario, nome };
            abrirModalCadastro('desligar', func);
            return;
        }
        if (acao === 'fora_folha') {
            await apiFolha(`/cadastro/${aviso.id_funcionario}`, { method: 'PUT', body: JSON.stringify({ sem_folha: true }) });
            await depoisDeMudarCadastro(aviso.id_funcionario);
            return;
        }
        if (acao === 'ignorar') {
            await apiFolha('/avisos/ignorar', { method: 'POST', body: JSON.stringify({ chave: aviso.chave }) });
            await carregarAvisos();
        }
    } catch (err) { /* aviso já exibido */ }
}
