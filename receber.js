// receber.js — Contas a Receber: conferência dos títulos em aberto do ERP com as regras do Qlik.

let opcoes = null;
let dados = null;          // resposta de /api/receber/titulos
let filtrosUsados = null;  // filtros da última consulta (para o cabeçalho do PDF/Excel)
let abaAtual = 'resumo';
let tabelaTitulos = null;
let tabelaClientes = null;
let tabelaCli = null;
let clienteAtual = null;   // { titulo, titulos }

const fmt = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dataBr = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const soma = (lista, campo = 'valor_aberto') => Math.round(lista.reduce((s, t) => s + Number(t[campo] || 0), 0) * 100) / 100;

document.addEventListener('DOMContentLoaded', async () => {
    if (!getToken()) { window.location.href = 'login.html'; return; }
    document.getElementById('user-name').textContent = getUserName();
    document.getElementById('logout-btn').addEventListener('click', logout);
    document.getElementById('btn-consultar').addEventListener('click', consultar);
    document.getElementById('f-cliente').addEventListener('keydown', e => { if (e.key === 'Enter') consultar(); });
    document.getElementById('btn-ano').addEventListener('click', () => {
        document.getElementById('f-venc-ini').value = `${hojeIso().slice(0, 4)}-01-01`;
        document.getElementById('f-venc-fim').value = hojeIso();
    });
    document.getElementById('btn-limpar-datas').addEventListener('click', () => {
        ['f-venc-ini', 'f-venc-fim', 'f-lanc-ini', 'f-lanc-fim'].forEach(id => { document.getElementById(id).value = ''; });
    });
    document.querySelectorAll('.aba-rec').forEach(b => b.addEventListener('click', () => mostrarAba(b.dataset.aba)));
    document.getElementById('t-agrupar').addEventListener('change', renderTitulos);
    document.getElementById('btn-excel').addEventListener('click', exportarExcel);
    document.getElementById('btn-pdf').addEventListener('click', exportarPdf);
    document.getElementById('cli-fechar').addEventListener('click', fecharCliente);
    document.getElementById('modal-cliente').addEventListener('click', e => { if (e.target.id === 'modal-cliente') fecharCliente(); });
    document.getElementById('cli-marcar').addEventListener('click', () => { tabelaCli && tabelaCli.selectRow(); });
    document.getElementById('cli-desmarcar').addEventListener('click', () => { tabelaCli && tabelaCli.deselectRow(); });
    document.getElementById('cli-pdf').addEventListener('click', extratoPdf);
    document.getElementById('cli-excel').addEventListener('click', extratoExcel);
    document.addEventListener('click', e => {
        const el = e.target.closest('[data-cliente]');
        if (el) abrirCliente(el.dataset.cliente);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') fecharCliente(); });
    if (typeof feather !== 'undefined') feather.replace();

    try {
        opcoes = await api('/opcoes');
        montarChips();
    } catch (e) { /* aviso já exibido */ }
});

async function api(caminho) {
    const r = await fetch(`${apiUrlBase}/receber${caminho}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (r.status === 401) { logout(); throw new Error('sessão'); }
    const corpo = await r.json().catch(() => ({}));
    if (!r.ok) {
        if (r.status === 403 && !corpo.error) { logout(); throw new Error('sessão'); }
        await dialogoAviso(corpo.error || 'Erro ao consultar.', 'erro');
        throw new Error(corpo.error || 'erro');
    }
    return corpo;
}

// ---------------------------------------------------------------- filtros

function montarChips() {
    const chip = (grupo, valor, texto, ligado, extra = '') =>
        `<button type="button" class="chip ${ligado ? 'on' : ''} ${extra}" data-grupo="${grupo}" data-valor="${esc(valor)}">${esc(texto)}</button>`;
    document.getElementById('chips-filiais').innerHTML = opcoes.filiais
        .map(f => chip('filial', f.cod, f.nome, f.atual, f.atual ? '' : 'antiga')).join('');
    document.getElementById('chips-formas').innerHTML = opcoes.formas
        .map(f => chip('forma', f.valor, f.nome, f.padrao)).join('');
    document.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
}

function marcados(grupo) {
    return [...document.querySelectorAll(`.chip.on[data-grupo="${grupo}"]`)].map(b => b.dataset.valor);
}

function lerFiltros() {
    const v = id => document.getElementById(id).value;
    return {
        filiais: marcados('filial'),
        formas: marcados('forma'),
        situacao: v('f-situacao'),
        vencIni: v('f-venc-ini'), vencFim: v('f-venc-fim'),
        lancIni: v('f-lanc-ini'), lancFim: v('f-lanc-fim'),
        cliente: v('f-cliente').trim(),
        semFuncionarios: document.getElementById('r-funcionarios').checked,
        semInternos: document.getElementById('r-internos').checked,
        ultimos700: document.getElementById('r-700').checked
    };
}

function queryString(f) {
    const p = new URLSearchParams();
    if (f.filiais.length) p.set('filiais', f.filiais.join(','));
    if (f.formas.length) p.set('formas', f.formas.join(','));
    p.set('situacao', f.situacao);
    ['vencIni', 'vencFim', 'lancIni', 'lancFim', 'cliente'].forEach(k => { if (f[k]) p.set(k, f[k]); });
    p.set('semFuncionarios', f.semFuncionarios ? '1' : '0');
    p.set('semInternos', f.semInternos ? '1' : '0');
    p.set('ultimos700', f.ultimos700 ? '1' : '0');
    return p.toString();
}

function descreverFiltros(f) {
    const partes = [];
    const nomes = (lista, todos, nome) => lista.length && lista.length < todos.length ? lista.map(nome).join(', ') : 'todas';
    partes.push(`Filiais: ${nomes(f.filiais, opcoes.filiais, c => (opcoes.filiais.find(x => x.cod === c) || {}).nome || c)}`);
    partes.push(`Formas: ${nomes(f.formas, opcoes.formas, v => (opcoes.formas.find(x => x.valor === v) || {}).nome || v)}`);
    if (f.situacao !== 'todos') partes.push(f.situacao === 'vencido' ? 'Só vencidos' : 'Só a vencer');
    if (f.vencIni || f.vencFim) partes.push(`Vencimento ${f.vencIni ? 'de ' + dataBr(f.vencIni) : ''} ${f.vencFim ? 'até ' + dataBr(f.vencFim) : ''}`.trim());
    if (f.lancIni || f.lancFim) partes.push(`Lançamento ${f.lancIni ? 'de ' + dataBr(f.lancIni) : ''} ${f.lancFim ? 'até ' + dataBr(f.lancFim) : ''}`.trim());
    if (f.cliente) partes.push(`Cliente: "${f.cliente}"`);
    const regras = [f.semFuncionarios && 'sem funcionários', f.semInternos && 'sem contas internas', f.ultimos700 && 'lançados nos últimos 700 dias'].filter(Boolean);
    partes.push(regras.length ? `Regras do Qlik: ${regras.join(', ')}` : 'Sem as regras do Qlik');
    return partes.join(' · ');
}

async function consultar() {
    const f = lerFiltros();
    if (!f.formas.length) return dialogoAviso('Escolha pelo menos uma forma de recebimento.', 'aviso');
    if (!f.filiais.length) return dialogoAviso('Escolha pelo menos uma filial.', 'aviso');
    const btn = document.getElementById('btn-consultar');
    btn.disabled = true;
    document.getElementById('estado').textContent = 'Consultando o ERP...';
    document.getElementById('estado').classList.remove('hidden');
    try {
        dados = await api(`/titulos?${queryString(f)}`);
        filtrosUsados = f;
    } catch (e) {
        document.getElementById('estado').textContent = 'Não foi possível consultar.';
        return;
    } finally {
        btn.disabled = false;
    }
    const ex = dados.excluidos;
    const partes = [];
    if (f.semFuncionarios && ex.funcionarios.qtd) partes.push(`${ex.funcionarios.qtd} de clientes funcionários (R$ ${fmt(ex.funcionarios.valor)})`);
    if (f.semInternos && ex.internos.qtd) partes.push(`${ex.internos.qtd} de contas internas (R$ ${fmt(ex.internos.valor)})`);
    document.getElementById('info-excluidos').textContent = partes.length ? `Ficaram de fora ${partes.join(' e ')}.` : '';
    const trunc = document.getElementById('aviso-truncado');
    trunc.textContent = dados.truncado ? `Mostrando os primeiros ${dados.limite.toLocaleString('pt-BR')} títulos. Use filtros de data ou filial para ver o restante.` : '';
    trunc.classList.toggle('hidden', !dados.truncado);
    document.getElementById('estado').classList.toggle('hidden', dados.titulos.length > 0);
    if (!dados.titulos.length) document.getElementById('estado').textContent = 'Nenhum título em aberto com esses filtros.';
    document.getElementById('btn-excel').disabled = !dados.titulos.length;
    document.getElementById('btn-pdf').disabled = !dados.titulos.length;
    renderTudo();
}

function mostrarAba(aba) {
    abaAtual = aba;
    document.querySelectorAll('.aba-rec').forEach(b => b.classList.toggle('ativa', b.dataset.aba === aba));
    ['resumo', 'titulos', 'clientes'].forEach(n => document.getElementById(`painel-${n}`).classList.toggle('hidden', n !== aba || !dados || !dados.titulos.length));
    if (aba === 'titulos' && tabelaTitulos) tabelaTitulos.redraw(true);
    if (aba === 'clientes' && tabelaClientes) tabelaClientes.redraw(true);
}

function renderTudo() {
    renderResumo();
    renderTitulos();
    renderClientes();
    mostrarAba(abaAtual);
}

// ---------------------------------------------------------------- agregações

function filiaisDosDados() {
    const ordem = opcoes.filiais.map(f => f.cod);
    return [...new Set(dados.titulos.map(t => t.filial))].sort((a, b) => ordem.indexOf(a) - ordem.indexOf(b));
}

function nomeFilial(cod) {
    const f = dados.titulos.find(t => t.filial === cod);
    return f ? f.filial_nome : cod;
}

function agruparClientes(titulos) {
    const mapa = new Map();
    for (const t of titulos) {
        let c = mapa.get(t.chave_cliente);
        if (!c) {
            c = { chave: t.chave_cliente, cliente: t.cliente, fantasia: t.fantasia, cpf_cnpj: t.cpf_cnpj, telefone: t.telefone,
                  cidade: t.cidade, filiais: new Set(), qtd: 0, vencido: 0, a_vencer: 0, total: 0, maior_atraso: 0, venc_antigo: null,
                  funcionario: false };
            mapa.set(t.chave_cliente, c);
        }
        c.filiais.add(t.filial_nome);
        c.qtd += 1;
        c.total += t.valor_aberto;
        if (t.situacao === 'Vencido') c.vencido += t.valor_aberto; else c.a_vencer += t.valor_aberto;
        c.maior_atraso = Math.max(c.maior_atraso, t.dias_atraso);
        if (t.vencimento && (!c.venc_antigo || t.vencimento < c.venc_antigo)) c.venc_antigo = t.vencimento;
        if (!c.telefone && t.telefone) c.telefone = t.telefone;
        if (t.funcionario) c.funcionario = true;
    }
    return [...mapa.values()].map(c => ({
        ...c, filiais: [...c.filiais].join(', '),
        total: Math.round(c.total * 100) / 100, vencido: Math.round(c.vencido * 100) / 100, a_vencer: Math.round(c.a_vencer * 100) / 100
    })).sort((a, b) => b.total - a.total);
}

// ---------------------------------------------------------------- resumo

function renderResumo() {
    const t = dados.titulos;
    const venc = t.filter(x => x.situacao === 'Vencido');
    const card = (titulo, valor, sub, cor = 'text-gray-800') => `
        <div class="bg-white rounded-lg border shadow-sm p-3">
            <div class="text-[10px] font-bold uppercase text-gray-500">${titulo}</div>
            <div class="text-lg font-bold card-num ${cor}">${valor}</div>
            <div class="text-[11px] text-gray-500">${sub}</div>
        </div>`;
    document.getElementById('cards-totais').innerHTML = [
        card('Total em aberto', `R$ ${fmt(soma(t))}`, `${t.length} título(s)`, 'text-indigo-700'),
        card('Total vencido', `R$ ${fmt(soma(venc))}`, `${venc.length} título(s)`, 'text-red-600'),
        card('A vencer', `R$ ${fmt(soma(t) - soma(venc))}`, `${t.length - venc.length} título(s)`, 'text-green-700'),
        card('Clientes', String(new Set(t.map(x => x.chave_cliente)).size), 'com título em aberto'),
        card('Posição', dataBr(dados.hoje), 'vencido = vencimento antes de hoje')
    ].join('');

    document.getElementById('cards-filiais').innerHTML = filiaisDosDados().map(cod => {
        const tf = t.filter(x => x.filial === cod);
        const vf = tf.filter(x => x.situacao === 'Vencido');
        return `<div class="bg-white rounded-lg border shadow-sm p-3 text-xs">
            <div class="font-bold text-gray-700 mb-2">a Receber — ${esc(nomeFilial(cod))}</div>
            <div class="grid grid-cols-3 gap-2">
                <div><div class="text-[10px] uppercase text-gray-500 font-bold">Total vencido</div><div class="text-base font-bold text-red-600 card-num">R$ ${fmt(soma(vf))}</div><div class="text-gray-500">${vf.length} título(s)</div></div>
                <div><div class="text-[10px] uppercase text-gray-500 font-bold">A vencer</div><div class="text-base font-bold text-green-700 card-num">R$ ${fmt(soma(tf) - soma(vf))}</div><div class="text-gray-500">${tf.length - vf.length} título(s)</div></div>
                <div><div class="text-[10px] uppercase text-gray-500 font-bold">Total</div><div class="text-base font-bold card-num">R$ ${fmt(soma(tf))}</div><div class="text-gray-500">${tf.length} título(s)</div></div>
            </div>
        </div>`;
    }).join('');

    const formas = [...new Set(t.map(x => x.forma_nome))].sort();
    let linhas = '';
    for (const cod of filiaisDosDados()) {
        for (const forma of formas) {
            const tf = t.filter(x => x.filial === cod && x.forma_nome === forma);
            if (!tf.length) continue;
            const vf = soma(tf.filter(x => x.situacao === 'Vencido'));
            linhas += `<tr class="border-t"><td class="px-4 py-1.5">${esc(nomeFilial(cod))}</td><td class="px-2">${esc(forma)}</td><td class="px-2 text-right">${tf.length}</td>
                <td class="px-2 text-right card-num text-red-600">${fmt(vf)}</td><td class="px-2 text-right card-num">${fmt(soma(tf) - vf)}</td><td class="px-4 text-right card-num font-bold">${fmt(soma(tf))}</td></tr>`;
        }
    }
    document.getElementById('tab-filial-forma').innerHTML = `<table class="w-full">
        <thead class="bg-gray-50 text-gray-500 uppercase text-[10px]"><tr><th class="text-left px-4 py-1.5">Filial</th><th class="text-left px-2">Forma</th><th class="text-right px-2">Títulos</th><th class="text-right px-2">Vencido</th><th class="text-right px-2">A vencer</th><th class="text-right px-4">Total</th></tr></thead>
        <tbody>${linhas}<tr class="border-t bg-gray-50 font-bold"><td class="px-4 py-1.5" colspan="2">TOTAL</td><td class="px-2 text-right">${t.length}</td><td class="px-2 text-right card-num">${fmt(soma(venc))}</td><td class="px-2 text-right card-num">${fmt(soma(t) - soma(venc))}</td><td class="px-4 text-right card-num">${fmt(soma(t))}</td></tr></tbody></table>`;

    const faixas = dados.faixas;
    const somaFaixa = (cod, fx) => soma(t.filter(x => (!cod || x.filial === cod) && x.faixa === fx));
    document.getElementById('tab-faixas').innerHTML = `<table class="w-full">
        <thead class="bg-gray-50 text-gray-500 uppercase text-[10px]"><tr><th class="text-left px-4 py-1.5">Filial</th>${faixas.map(f => `<th class="text-right px-2">${f}</th>`).join('')}</tr></thead>
        <tbody>${filiaisDosDados().map(cod => `<tr class="border-t"><td class="px-4 py-1.5">${esc(nomeFilial(cod))}</td>${faixas.map(f => `<td class="px-2 text-right card-num">${fmt(somaFaixa(cod, f))}</td>`).join('')}</tr>`).join('')}
        <tr class="border-t bg-gray-50 font-bold"><td class="px-4 py-1.5">TOTAL</td>${faixas.map(f => `<td class="px-2 text-right card-num">${fmt(somaFaixa(null, f))}</td>`).join('')}</tr></tbody></table>`;
}

// ---------------------------------------------------------------- tabelas

const moeda = c => fmt(c.getValue());
const somaRodape = { bottomCalc: 'sum', bottomCalcFormatter: c => `<strong>${fmt(c.getValue())}</strong>` };

function formatarCliente(cell) {
    const d = cell.getRow().getData();
    const tags = (d.funcionario ? ' <span class="text-[10px] bg-amber-100 text-amber-700 rounded px-1">funcionário</span>' : '') +
        (d.interno ? ' <span class="text-[10px] bg-gray-100 text-gray-600 rounded px-1">conta interna</span>' : '');
    return `<span class="link-cli" data-cliente="${esc(d.chave_cliente || d.chave)}">${esc(cell.getValue())}</span>${tags}`;
}

function renderTitulos() {
    if (!dados) return;
    const agrupar = document.getElementById('t-agrupar').checked;
    if (tabelaTitulos) tabelaTitulos.destroy();
    tabelaTitulos = new Tabulator('#tabela-titulos', {
        data: dados.titulos,
        layout: 'fitDataStretch',
        maxHeight: '68vh',
        groupBy: agrupar ? 'filial_nome' : false,
        groupHeader: (valor, qtd, linhas) => `${esc(valor)} <span class="text-gray-500 font-normal ml-2">${qtd} título(s) · R$ ${fmt(soma(linhas))}</span>`,
        placeholder: 'Nenhum título.',
        columns: [
            { title: 'Filial', field: 'filial_nome', width: 120, visible: !agrupar },
            { title: 'Forma', field: 'forma_nome', width: 80 },
            { title: 'Cliente', field: 'cliente', minWidth: 240, formatter: formatarCliente },
            { title: 'CPF/CNPJ', field: 'cpf_cnpj', width: 130 },
            { title: 'Documento', field: 'documento', width: 140 },
            { title: 'Emissão', field: 'emissao', width: 85, formatter: c => dataBr(c.getValue()) },
            { title: 'Vencimento', field: 'vencimento', width: 90, formatter: c => dataBr(c.getValue()) },
            { title: 'Atraso', field: 'dias_atraso', width: 65, hozAlign: 'right', formatter: c => c.getValue() ? `<span class="text-red-600 font-bold">${c.getValue()}</span>` : '-' },
            { title: 'Situação', field: 'situacao', width: 80, formatter: c => c.getValue() === 'Vencido' ? '<span class="text-red-600 font-bold">Vencido</span>' : '<span class="text-green-700">A vencer</span>' },
            { title: 'Valor original', field: 'valor_original', width: 100, hozAlign: 'right', formatter: moeda, ...somaRodape },
            { title: 'Em aberto', field: 'valor_aberto', width: 100, hozAlign: 'right', formatter: c => `<strong>${fmt(c.getValue())}</strong>`, ...somaRodape },
            { title: 'Telefone', field: 'telefone', width: 110 }
        ]
    });
}

function renderClientes() {
    if (!dados) return;
    if (tabelaClientes) tabelaClientes.destroy();
    tabelaClientes = new Tabulator('#tabela-clientes', {
        data: agruparClientes(dados.titulos),
        layout: 'fitDataStretch',
        maxHeight: '68vh',
        placeholder: 'Nenhum cliente.',
        columns: [
            { title: 'Cliente', field: 'cliente', minWidth: 240, formatter: formatarCliente },
            { title: 'CPF/CNPJ', field: 'cpf_cnpj', width: 130 },
            { title: 'Filiais', field: 'filiais', width: 160 },
            { title: 'Telefone', field: 'telefone', width: 110 },
            { title: 'Títulos', field: 'qtd', width: 65, hozAlign: 'right', bottomCalc: 'sum' },
            { title: 'Vencido', field: 'vencido', width: 100, hozAlign: 'right', formatter: c => c.getValue() ? `<span class="text-red-600">${fmt(c.getValue())}</span>` : '-', ...somaRodape },
            { title: 'A vencer', field: 'a_vencer', width: 100, hozAlign: 'right', formatter: c => c.getValue() ? fmt(c.getValue()) : '-', ...somaRodape },
            { title: 'Total', field: 'total', width: 105, hozAlign: 'right', formatter: c => `<strong>${fmt(c.getValue())}</strong>`, ...somaRodape },
            { title: 'Maior atraso', field: 'maior_atraso', width: 85, hozAlign: 'right', formatter: c => c.getValue() ? `${c.getValue()} dias` : '-' },
            { title: 'Venc. mais antigo', field: 'venc_antigo', width: 105, formatter: c => dataBr(c.getValue()) }
        ]
    });
}

// ---------------------------------------------------------------- consolidar um cliente

async function abrirCliente(chave) {
    const base = (dados && dados.titulos.find(t => t.chave_cliente === chave)) || null;
    if (!base) return;
    const busca = base.cpf_cnpj.replace(/\D/g, '').length >= 11 ? base.cpf_cnpj.replace(/\D/g, '') : (base.cod_cliente || base.cliente);
    const formas = filtrosUsados.formas.join(',');
    let resp;
    try {
        // Todos os títulos em aberto do cliente, de qualquer filial, sem as regras do Qlik.
        resp = await api(`/titulos?cliente=${encodeURIComponent(busca)}&formas=${encodeURIComponent(formas)}&semFuncionarios=0&semInternos=0&ultimos700=0`);
    } catch (e) { return; }
    const titulos = resp.titulos.filter(t => t.chave_cliente === chave);
    clienteAtual = { base, titulos, hoje: resp.hoje };
    document.getElementById('cli-nome').textContent = base.cliente;
    document.getElementById('cli-sub').textContent = [base.cpf_cnpj && `CPF/CNPJ ${base.cpf_cnpj}`, base.fantasia, base.telefone && `Tel. ${base.telefone}`,
        [base.bairro, base.cidade].filter(Boolean).join(' - '), base.funcionario ? 'cliente funcionário' : ''].filter(Boolean).join(' · ');

    if (tabelaCli) tabelaCli.destroy();
    tabelaCli = new Tabulator('#tabela-cli', {
        data: titulos,
        layout: 'fitDataStretch',
        selectableRows: true,
        placeholder: 'Nenhum título em aberto.',
        columns: [
            { formatter: 'rowSelection', titleFormatter: 'rowSelection', hozAlign: 'center', headerSort: false, width: 40 },
            { title: 'Filial', field: 'filial_nome', width: 120 },
            { title: 'Forma', field: 'forma_nome', width: 80 },
            { title: 'Documento', field: 'documento', width: 140 },
            { title: 'Nota', field: 'nota', width: 80 },
            { title: 'Emissão', field: 'emissao', width: 85, formatter: c => dataBr(c.getValue()) },
            { title: 'Vencimento', field: 'vencimento', width: 90, formatter: c => dataBr(c.getValue()) },
            { title: 'Atraso', field: 'dias_atraso', width: 65, hozAlign: 'right', formatter: c => c.getValue() || '-' },
            { title: 'Situação', field: 'situacao', width: 80 },
            { title: 'Em aberto', field: 'valor_aberto', width: 100, hozAlign: 'right', formatter: c => `<strong>${fmt(c.getValue())}</strong>` }
        ]
    });
    tabelaCli.on('tableBuilt', () => { tabelaCli.selectRow(); atualizarTotaisCliente(); });
    tabelaCli.on('rowSelectionChanged', atualizarTotaisCliente);
    document.getElementById('modal-cliente').classList.remove('hidden');
    if (typeof feather !== 'undefined') feather.replace();
}

function selecionadosCliente() {
    return tabelaCli ? tabelaCli.getSelectedData().sort((a, b) => (a.vencimento || '').localeCompare(b.vencimento || '')) : [];
}

function atualizarTotaisCliente() {
    const sel = selecionadosCliente();
    const venc = sel.filter(t => t.situacao === 'Vencido');
    const card = (t, v, sub, cor = '') => `<div class="border rounded-lg p-2"><div class="text-[10px] font-bold uppercase text-gray-500">${t}</div><div class="text-base font-bold card-num ${cor}">${v}</div><div class="text-gray-500">${sub}</div></div>`;
    document.getElementById('cli-totais').innerHTML = [
        card('Consolidado (marcados)', `R$ ${fmt(soma(sel))}`, `${sel.length} de ${clienteAtual.titulos.length} título(s)`, 'text-indigo-700'),
        card('Vencido', `R$ ${fmt(soma(venc))}`, `${venc.length} título(s)`, 'text-red-600'),
        card('A vencer', `R$ ${fmt(soma(sel) - soma(venc))}`, `${sel.length - venc.length} título(s)`, 'text-green-700'),
        card('Maior atraso', sel.length ? `${Math.max(...sel.map(t => t.dias_atraso))} dias` : '-', sel.length ? `desde ${dataBr(sel[0].vencimento)}` : '')
    ].join('');
}

function fecharCliente() {
    document.getElementById('modal-cliente').classList.add('hidden');
    if (tabelaCli) { tabelaCli.destroy(); tabelaCli = null; }
    clienteAtual = null;
}

// ---------------------------------------------------------------- exportação

function nomeArquivo(prefixo, ext) {
    return `${prefixo}_${dados ? dados.hoje : hojeIso()}.${ext}`;
}

function celulaData(iso) {
    return iso ? new Date(`${iso}T12:00:00`) : '';
}

function planilha(linhas, larguras, colunasMoeda = [], colunasData = []) {
    const ws = XLSX.utils.aoa_to_sheet(linhas, { cellDates: true });
    ws['!cols'] = larguras.map(w => ({ wch: w }));
    const intervalo = XLSX.utils.decode_range(ws['!ref']);
    for (let r = intervalo.s.r; r <= intervalo.e.r; r++) {
        for (const c of colunasMoeda) { const cel = ws[XLSX.utils.encode_cell({ r, c })]; if (cel && cel.t === 'n') cel.z = '#,##0.00'; }
        for (const c of colunasData) { const cel = ws[XLSX.utils.encode_cell({ r, c })]; if (cel && cel.t === 'd') cel.z = 'dd/mm/yyyy'; }
    }
    return ws;
}

const CAB_TITULOS = ['Forma', 'Cliente', 'Nome fantasia', 'CPF/CNPJ', 'Cód. cliente', 'Documento', 'Nota', 'Emissão', 'Vencimento', 'Dias de atraso', 'Situação', 'Faixa', 'Valor original', 'Em aberto', 'Telefone', 'Cidade'];
const linhaTitulo = t => [t.forma_nome, t.cliente, t.fantasia, t.cpf_cnpj, t.cod_cliente, t.documento, t.nota, celulaData(t.emissao), celulaData(t.vencimento),
    t.dias_atraso, t.situacao, t.faixa, t.valor_original, t.valor_aberto, t.telefone, t.cidade];
const LARG_TITULOS = [10, 38, 24, 18, 13, 16, 10, 11, 11, 9, 10, 14, 13, 13, 15, 16];

function exportarExcel() {
    if (!dados || !dados.titulos.length) return;
    const wb = XLSX.utils.book_new();
    const t = dados.titulos;
    const resumo = [[`Contas a Receber — posição de ${dataBr(dados.hoje)}`], [descreverFiltros(filtrosUsados)], [],
        ['Filial', 'Forma', 'Títulos', 'Vencido', 'A vencer', 'Total']];
    for (const cod of filiaisDosDados()) {
        for (const forma of [...new Set(t.map(x => x.forma_nome))].sort()) {
            const tf = t.filter(x => x.filial === cod && x.forma_nome === forma);
            if (!tf.length) continue;
            const v = soma(tf.filter(x => x.situacao === 'Vencido'));
            resumo.push([nomeFilial(cod), forma, tf.length, v, Math.round((soma(tf) - v) * 100) / 100, soma(tf)]);
        }
    }
    const v = soma(t.filter(x => x.situacao === 'Vencido'));
    resumo.push(['TOTAL', '', t.length, v, Math.round((soma(t) - v) * 100) / 100, soma(t)]);
    resumo.push([], ['Em aberto por tempo de atraso'], ['Filial', ...dados.faixas]);
    for (const cod of filiaisDosDados()) resumo.push([nomeFilial(cod), ...dados.faixas.map(fx => soma(t.filter(x => x.filial === cod && x.faixa === fx)))]);
    XLSX.utils.book_append_sheet(wb, planilha(resumo, [26, 12, 10, 14, 14, 14, 14, 14], [1, 2, 3, 4, 5, 6, 7]), 'Resumo');

    for (const cod of filiaisDosDados()) {
        const tf = t.filter(x => x.filial === cod);
        const linhas = [CAB_TITULOS, ...tf.map(linhaTitulo), ['TOTAL', '', '', '', '', '', '', '', '', '', '', '', soma(tf, 'valor_original'), soma(tf)]];
        const nome = nomeFilial(cod).replace(/[[\]:*?/\\]/g, '').slice(0, 31);
        XLSX.utils.book_append_sheet(wb, planilha(linhas, LARG_TITULOS, [12, 13], [7, 8]), nome);
    }
    const clientes = agruparClientes(t);
    const linhasCli = [['Cliente', 'CPF/CNPJ', 'Filiais', 'Telefone', 'Títulos', 'Vencido', 'A vencer', 'Total', 'Maior atraso (dias)', 'Venc. mais antigo'],
        ...clientes.map(c => [c.cliente, c.cpf_cnpj, c.filiais, c.telefone, c.qtd, c.vencido, c.a_vencer, c.total, c.maior_atraso, celulaData(c.venc_antigo)])];
    XLSX.utils.book_append_sheet(wb, planilha(linhasCli, [38, 18, 28, 15, 8, 13, 13, 13, 12, 12], [5, 6, 7], [9]), 'Por cliente');
    XLSX.writeFile(wb, nomeArquivo('Contas_a_Receber', 'xlsx'));
}

function cabecalhoPdf(doc, titulo, subtitulo) {
    doc.setFontSize(13);
    doc.text(titulo, 14, 14);
    doc.setFontSize(8);
    doc.setTextColor(90);
    doc.text(doc.splitTextToSize(subtitulo, doc.internal.pageSize.getWidth() - 28), 14, 20);
    doc.setTextColor(0);
}

function rodapePdf(doc) {
    const n = doc.internal.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
        doc.setPage(i);
        doc.setFontSize(7);
        doc.text(`Página ${i} de ${n} — gerado em ${new Date().toLocaleString('pt-BR')}`, 14, doc.internal.pageSize.getHeight() - 6);
    }
}

function exportarPdf() {
    if (!dados || !dados.titulos.length) return;
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const t = dados.titulos;
    const v = soma(t.filter(x => x.situacao === 'Vencido'));
    cabecalhoPdf(doc, `Contas a Receber — posição de ${dataBr(dados.hoje)}`, descreverFiltros(filtrosUsados));
    doc.autoTable({
        startY: 28,
        head: [['Filial', 'Títulos', 'Vencido', 'A vencer', 'Total']],
        body: [...filiaisDosDados().map(cod => {
            const tf = t.filter(x => x.filial === cod);
            const vf = soma(tf.filter(x => x.situacao === 'Vencido'));
            return [nomeFilial(cod), tf.length, fmt(vf), fmt(soma(tf) - vf), fmt(soma(tf))];
        }), [{ content: 'TOTAL', styles: { fontStyle: 'bold' } }, t.length, fmt(v), fmt(soma(t) - v), { content: fmt(soma(t)), styles: { fontStyle: 'bold' } }]],
        styles: { fontSize: 8 }, headStyles: { fillColor: [79, 70, 229] },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
        tableWidth: 160
    });
    for (const cod of filiaisDosDados()) {
        const tf = t.filter(x => x.filial === cod);
        doc.addPage();
        cabecalhoPdf(doc, `${nomeFilial(cod)} — títulos em aberto`, descreverFiltros(filtrosUsados));
        doc.autoTable({
            startY: 28,
            head: [['Forma', 'Cliente', 'CPF/CNPJ', 'Documento', 'Emissão', 'Vencimento', 'Atraso', 'Em aberto', 'Telefone']],
            body: [...tf.map(x => [x.forma_nome, x.cliente, x.cpf_cnpj, x.documento, dataBr(x.emissao), dataBr(x.vencimento), x.dias_atraso || '-', fmt(x.valor_aberto), x.telefone]),
                [{ content: `TOTAL — ${tf.length} título(s)`, colSpan: 7, styles: { fontStyle: 'bold', halign: 'right' } }, { content: fmt(soma(tf)), styles: { fontStyle: 'bold' } }, '']],
            styles: { fontSize: 7, cellPadding: 1.2 }, headStyles: { fillColor: [79, 70, 229] },
            columnStyles: { 6: { halign: 'right' }, 7: { halign: 'right' } }
        });
    }
    rodapePdf(doc);
    doc.save(nomeArquivo('Contas_a_Receber', 'pdf'));
}

function extratoPdf() {
    const sel = selecionadosCliente();
    if (!sel.length) return dialogoAviso('Marque pelo menos um título.', 'aviso');
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const b = clienteAtual.base;
    cabecalhoPdf(doc, `Extrato de títulos em aberto — ${b.cliente}`,
        [b.cpf_cnpj && `CPF/CNPJ ${b.cpf_cnpj}`, b.telefone && `Tel. ${b.telefone}`, [b.bairro, b.cidade].filter(Boolean).join(' - '), `Posição de ${dataBr(clienteAtual.hoje)}`].filter(Boolean).join(' · '));
    const venc = soma(sel.filter(x => x.situacao === 'Vencido'));
    doc.autoTable({
        startY: 28,
        head: [['Filial', 'Forma', 'Documento', 'Emissão', 'Vencimento', 'Atraso', 'Em aberto']],
        body: sel.map(x => [x.filial_nome, x.forma_nome, x.documento, dataBr(x.emissao), dataBr(x.vencimento), x.dias_atraso ? `${x.dias_atraso} dias` : '-', fmt(x.valor_aberto)]),
        foot: [
            [{ content: 'Vencido', colSpan: 6, styles: { halign: 'right' } }, fmt(venc)],
            [{ content: 'A vencer', colSpan: 6, styles: { halign: 'right' } }, fmt(soma(sel) - venc)],
            [{ content: `TOTAL CONSOLIDADO — ${sel.length} título(s)`, colSpan: 6, styles: { halign: 'right' } }, fmt(soma(sel))]
        ],
        styles: { fontSize: 8 }, headStyles: { fillColor: [79, 70, 229] }, footStyles: { fillColor: [241, 245, 249], textColor: 20, fontStyle: 'bold' },
        columnStyles: { 5: { halign: 'right' }, 6: { halign: 'right' } }
    });
    rodapePdf(doc);
    doc.save(`Extrato_${b.cliente.replace(/[^\w]+/g, '_').slice(0, 40)}_${clienteAtual.hoje}.pdf`);
}

function extratoExcel() {
    const sel = selecionadosCliente();
    if (!sel.length) return dialogoAviso('Marque pelo menos um título.', 'aviso');
    const b = clienteAtual.base;
    const wb = XLSX.utils.book_new();
    const linhas = [[`Extrato — ${b.cliente}`], [`CPF/CNPJ ${b.cpf_cnpj || '-'} · posição de ${dataBr(clienteAtual.hoje)}`], [],
        ['Filial', ...CAB_TITULOS], ...sel.map(t => [t.filial_nome, ...linhaTitulo(t)]),
        ['TOTAL CONSOLIDADO', '', '', '', '', '', '', '', '', '', '', '', '', soma(sel, 'valor_original'), soma(sel)]];
    XLSX.utils.book_append_sheet(wb, planilha(linhas, [16, ...LARG_TITULOS], [13, 14], [8, 9]), 'Extrato');
    XLSX.writeFile(wb, `Extrato_${b.cliente.replace(/[^\w]+/g, '_').slice(0, 40)}_${clienteAtual.hoje}.xlsx`);
}
