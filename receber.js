// receber.js — Contas a Receber: conferência dos títulos do ERP com as regras do Qlik.
// Dois modos: em aberto (vencidos / a vencer) e pagos (liquidados num período).

let opcoes = null;
let dados = null;          // resposta de /api/receber/titulos
let filtrosUsados = null;  // filtros da última consulta (para o cabeçalho do PDF/Excel)
let abaAtual = 'resumo';
let tabelaTitulos = null;
let tabelaClientes = null;
let tabelaCli = null;
let clienteAtual = null;   // { base, titulos, hoje }

const fmt = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dataBr = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const r2 = v => Math.round(Number(v || 0) * 100) / 100;
const soma = (lista, campo = 'valor_aberto') => r2(lista.reduce((s, t) => s + Number(t[campo] || 0), 0));

// Rótulos que mudam com o modo da consulta.
function rotulos(modo = dados && dados.modo) {
    return modo === 'pagos'
        ? { atrasado: 'Pago com atraso', emDia: 'Pago em dia', total: 'Total pago', valor: 'Valor pago', faixas: 'Atraso no pagamento',
            titulo: 'títulos pagos', cartao: 'Recebido', ehAtrasado: t => t.situacao === 'Pago com atraso' }
        : { atrasado: 'Vencido', emDia: 'A vencer', total: 'Total em aberto', valor: 'Em aberto', faixas: 'Em aberto por tempo de atraso',
            titulo: 'títulos em aberto', cartao: 'a Receber', ehAtrasado: t => t.situacao === 'Vencido' };
}

document.addEventListener('DOMContentLoaded', async () => {
    if (!getToken()) { window.location.href = 'login.html'; return; }
    document.getElementById('user-name').textContent = getUserName();
    document.getElementById('logout-btn').addEventListener('click', logout);
    document.getElementById('btn-consultar').addEventListener('click', consultar);
    document.getElementById('f-cliente').addEventListener('keydown', e => { if (e.key === 'Enter') consultar(); });
    document.getElementById('f-situacao').addEventListener('change', sincronizarSituacao);
    document.getElementById('f-tipo-data').addEventListener('change', sincronizarTipoData);
    document.getElementById('btn-mes').addEventListener('click', () => definirPeriodo(`${hojeIso().slice(0, 7)}-01`, hojeIso()));
    document.getElementById('btn-ano').addEventListener('click', () => definirPeriodo(`${hojeIso().slice(0, 4)}-01-01`, hojeIso()));
    document.getElementById('btn-limpar-datas').addEventListener('click', () => definirPeriodo('', ''));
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
    const chip = (grupo, valor, texto, ligado) =>
        `<button type="button" class="chip ${ligado ? 'on' : ''}" data-grupo="${grupo}" data-valor="${esc(valor)}">${esc(texto)}</button>`;
    document.getElementById('chips-filiais').innerHTML = opcoes.filiais.map(f => chip('filial', f.cod, f.nome, true)).join('');
    document.getElementById('chips-formas').innerHTML = opcoes.formas.map(f => chip('forma', f.valor, f.nome, f.padrao)).join('');
    document.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
}

function definirPeriodo(ini, fim) {
    document.getElementById('f-data-ini').value = ini;
    document.getElementById('f-data-fim').value = fim;
}

// "Pagos" só filtra pela data de pagamento; em aberto não tem data de pagamento.
function sincronizarSituacao() {
    const pagos = document.getElementById('f-situacao').value === 'pagos';
    const tipo = document.getElementById('f-tipo-data');
    [...tipo.options].forEach(o => { o.disabled = pagos ? o.value !== 'pagamento' : o.value === 'pagamento'; });
    if (pagos && tipo.value !== 'pagamento') {
        tipo.value = 'pagamento';
        if (!document.getElementById('f-data-ini').value) definirPeriodo(`${hojeIso().slice(0, 7)}-01`, hojeIso());
    }
    if (!pagos && tipo.value === 'pagamento') tipo.value = 'vencimento';
    document.getElementById('r-700').disabled = pagos;
    document.getElementById('lbl-700').classList.toggle('opacity-50', pagos);
}

function sincronizarTipoData() {
    const sit = document.getElementById('f-situacao');
    if (document.getElementById('f-tipo-data').value === 'pagamento' && sit.value !== 'pagos') { sit.value = 'pagos'; }
    sincronizarSituacao();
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
        tipoData: v('f-tipo-data'),
        dataIni: v('f-data-ini'), dataFim: v('f-data-fim'),
        cliente: v('f-cliente').trim(),
        semFuncionarios: document.getElementById('r-funcionarios').checked,
        semInternos: document.getElementById('r-internos').checked,
        ultimos700: document.getElementById('r-700').checked
    };
}

function queryString(f) {
    const p = new URLSearchParams();
    p.set('filiais', f.filiais.join(','));
    p.set('formas', f.formas.join(','));
    p.set('situacao', f.situacao);
    p.set('tipoData', f.tipoData);
    ['dataIni', 'dataFim', 'cliente'].forEach(k => { if (f[k]) p.set(k, f[k]); });
    p.set('semFuncionarios', f.semFuncionarios ? '1' : '0');
    p.set('semInternos', f.semInternos ? '1' : '0');
    p.set('ultimos700', f.ultimos700 && f.situacao !== 'pagos' ? '1' : '0');
    return p.toString();
}

const NOME_SITUACAO = { todos: 'Em aberto (vencidos e a vencer)', vencido: 'Em aberto — só vencidos', a_vencer: 'Em aberto — só a vencer', pagos: 'Pagos (liquidados)' };
const NOME_DATA = { vencimento: 'Vencimento', lancamento: 'Lançamento', pagamento: 'Pagamento' };

function descreverFiltros(f) {
    const nomes = (lista, todos, nome) => lista.length && lista.length < todos.length ? lista.map(nome).join(', ') : 'todas';
    const partes = [
        NOME_SITUACAO[f.situacao],
        `Filiais: ${nomes(f.filiais, opcoes.filiais, c => (opcoes.filiais.find(x => x.cod === c) || {}).nome || c)}`,
        `Formas de pagamento: ${nomes(f.formas, opcoes.formas, v => (opcoes.formas.find(x => x.valor === v) || {}).nome || v)}`
    ];
    if (f.dataIni || f.dataFim) partes.push(`${NOME_DATA[f.tipoData]} ${f.dataIni ? 'de ' + dataBr(f.dataIni) : ''} ${f.dataFim ? 'até ' + dataBr(f.dataFim) : ''}`.trim());
    if (f.cliente) partes.push(`Cliente: "${f.cliente}"`);
    const regras = [f.semFuncionarios && 'sem funcionários', f.semInternos && 'sem contas internas',
        f.ultimos700 && f.situacao !== 'pagos' && 'lançados nos últimos 700 dias'].filter(Boolean);
    partes.push(regras.length ? `Regras do Qlik: ${regras.join(', ')}` : 'Sem as regras do Qlik');
    return partes.join(' · ');
}

async function consultar() {
    const f = lerFiltros();
    if (!f.formas.length) return dialogoAviso('Escolha pelo menos uma forma de pagamento.', 'aviso');
    if (!f.filiais.length) return dialogoAviso('Escolha pelo menos uma filial.', 'aviso');
    if (f.situacao === 'pagos' && (!f.dataIni || !f.dataFim)) return dialogoAviso('Para ver os pagos, informe o período de pagamento (de/até).', 'aviso');
    const btn = document.getElementById('btn-consultar');
    btn.disabled = true;
    const estado = document.getElementById('estado');
    estado.textContent = 'Consultando o ERP...';
    estado.classList.remove('hidden');
    try {
        dados = await api(`/titulos?${queryString(f)}`);
        filtrosUsados = f;
    } catch (e) {
        estado.textContent = 'Não foi possível consultar.';
        return;
    } finally {
        btn.disabled = false;
    }
    const ex = dados.excluidos;
    const partes = [];
    if (f.semFuncionarios && ex.funcionarios.qtd) partes.push(`${ex.funcionarios.qtd} título(s) de clientes funcionários (R$ ${fmt(ex.funcionarios.valor)})`);
    if (f.semInternos && ex.internos.qtd) partes.push(`${ex.internos.qtd} de contas internas (R$ ${fmt(ex.internos.valor)})`);
    const info = document.getElementById('info-excluidos');
    info.textContent = partes.length ? `Nesta consulta ficaram de fora ${partes.join(' e ')}.` : 'Nesta consulta as regras não tiraram nenhum título.';
    info.classList.remove('hidden');
    const trunc = document.getElementById('aviso-truncado');
    trunc.textContent = dados.truncado ? `Mostrando os primeiros ${dados.limite.toLocaleString('pt-BR')} registros. Use um período menor para ver o restante.` : '';
    trunc.classList.toggle('hidden', !dados.truncado);
    estado.classList.toggle('hidden', dados.titulos.length > 0);
    if (!dados.titulos.length) estado.textContent = 'Nenhum título com esses filtros.';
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
    return (opcoes.filiais.find(f => f.cod === cod) || {}).nome || cod;
}

// Linhas do quadro filial × um campo (forma ou "recebido via"): [nome filial, valor do campo, qtd, atrasado, em dia, total].
function quadroPor(campo) {
    const R = rotulos();
    const t = dados.titulos;
    const valores = [...new Set(t.map(x => x[campo] || '-'))].sort();
    const linhas = [];
    for (const cod of filiaisDosDados()) {
        for (const v of valores) {
            const tf = t.filter(x => x.filial === cod && (x[campo] || '-') === v);
            if (!tf.length) continue;
            const atr = soma(tf.filter(R.ehAtrasado));
            linhas.push([nomeFilial(cod), v, tf.length, atr, r2(soma(tf) - atr), soma(tf)]);
        }
    }
    return linhas;
}

function totaisFilial(cod) {
    const R = rotulos();
    const tf = dados.titulos.filter(x => !cod || x.filial === cod);
    const atr = tf.filter(R.ehAtrasado);
    return { qtd: tf.length, total: soma(tf), atrasado: soma(atr), qtdAtrasado: atr.length, emDia: r2(soma(tf) - soma(atr)), qtdEmDia: tf.length - atr.length };
}

function agruparClientes(titulos) {
    const R = rotulos();
    const mapa = new Map();
    for (const t of titulos) {
        let c = mapa.get(t.chave_cliente);
        if (!c) {
            c = { chave: t.chave_cliente, cliente: t.cliente, fantasia: t.fantasia, cpf_cnpj: t.cpf_cnpj, telefone: t.telefone,
                  cidade: t.cidade, filiais: new Set(), qtd: 0, atrasado: 0, em_dia: 0, total: 0, maior_atraso: 0, venc_antigo: null, funcionario: false };
            mapa.set(t.chave_cliente, c);
        }
        c.filiais.add(t.filial_nome);
        c.qtd += 1;
        c.total += t.valor_aberto;
        if (R.ehAtrasado(t)) c.atrasado += t.valor_aberto; else c.em_dia += t.valor_aberto;
        c.maior_atraso = Math.max(c.maior_atraso, t.dias_atraso);
        if (t.vencimento && (!c.venc_antigo || t.vencimento < c.venc_antigo)) c.venc_antigo = t.vencimento;
        if (!c.telefone && t.telefone) c.telefone = t.telefone;
        if (t.funcionario) c.funcionario = true;
    }
    return [...mapa.values()]
        .map(c => ({ ...c, filiais: [...c.filiais].join(', '), total: r2(c.total), atrasado: r2(c.atrasado), em_dia: r2(c.em_dia) }))
        .sort((a, b) => b.total - a.total);
}

// ---------------------------------------------------------------- resumo

function tabelaHtml(cabecalho, linhas, rodape, colunasInteiro, colunasMoeda) {
    const direita = i => colunasInteiro.includes(i) || colunasMoeda.includes(i);
    const celula = (v, i, tag = 'td') => {
        const texto = tag === 'td' && colunasMoeda.includes(i) && typeof v === 'number' ? fmt(v) : esc(v);
        return `<${tag} class="${direita(i) ? 'text-right card-num' : 'text-left'} px-3 py-1.5">${texto}</${tag}>`;
    };
    return `<table class="w-full">
        <thead class="bg-gray-50 text-gray-500 uppercase text-[10px]"><tr>${cabecalho.map((h, i) => celula(h, i, 'th')).join('')}</tr></thead>
        <tbody>${linhas.map(l => `<tr class="border-t">${l.map((v, i) => celula(v, i)).join('')}</tr>`).join('')}
        ${rodape ? `<tr class="border-t bg-gray-50 font-bold">${rodape.map((v, i) => celula(v, i)).join('')}</tr>` : ''}</tbody></table>`;
}

function renderResumo() {
    const R = rotulos();
    const pagos = dados.modo === 'pagos';
    const tot = totaisFilial(null);
    const card = (titulo, valor, sub, cor = 'text-gray-800') => `
        <div class="bg-white rounded-lg border shadow-sm p-3">
            <div class="text-[10px] font-bold uppercase text-gray-500">${titulo}</div>
            <div class="text-lg font-bold card-num ${cor}">${valor}</div>
            <div class="text-[11px] text-gray-500">${sub}</div>
        </div>`;
    const f = filtrosUsados;
    document.getElementById('cards-totais').innerHTML = [
        card(R.total, `R$ ${fmt(tot.total)}`, `${tot.qtd} título(s)`, 'text-indigo-700'),
        card(R.atrasado, `R$ ${fmt(tot.atrasado)}`, `${tot.qtdAtrasado} título(s)`, 'text-red-600'),
        card(R.emDia, `R$ ${fmt(tot.emDia)}`, `${tot.qtdEmDia} título(s)`, 'text-green-700'),
        card('Clientes', String(new Set(dados.titulos.map(x => x.chave_cliente)).size), pagos ? 'que pagaram no período' : 'com título em aberto'),
        card(pagos ? 'Período de pagamento' : 'Posição', pagos ? `${dataBr(f.dataIni)} a ${dataBr(f.dataFim)}` : dataBr(dados.hoje),
            pagos ? 'atraso = pago depois do vencimento' : 'vencido = vencimento antes de hoje')
    ].join('');

    document.getElementById('cards-filiais').innerHTML = filiaisDosDados().map(cod => {
        const x = totaisFilial(cod);
        const bloco = (t, v, q, cor = '') => `<div><div class="text-[10px] uppercase text-gray-500 font-bold">${t}</div><div class="text-base font-bold card-num ${cor}">R$ ${fmt(v)}</div><div class="text-gray-500">${q} título(s)</div></div>`;
        return `<div class="bg-white rounded-lg border shadow-sm p-3 text-xs">
            <div class="font-bold text-gray-700 mb-2">${R.cartao} — ${esc(nomeFilial(cod))}</div>
            <div class="grid grid-cols-3 gap-2">${bloco(R.atrasado, x.atrasado, x.qtdAtrasado, 'text-red-600')}${bloco(R.emDia, x.emDia, x.qtdEmDia, 'text-green-700')}${bloco('Total', x.total, x.qtd)}</div>
        </div>`;
    }).join('');

    const cab = ['Filial', 'Forma de pagamento', 'Títulos', R.atrasado, R.emDia, 'Total'];
    const rod = ['TOTAL', '', tot.qtd, tot.atrasado, tot.emDia, tot.total];
    let html = tabelaHtml(cab, quadroPor('forma_nome'), rod, [2], [3, 4, 5]);
    if (pagos) {
        html += `<h4 class="text-[10px] font-bold text-gray-500 uppercase px-3 pt-3">Filial × recebido via</h4>` +
            tabelaHtml(['Filial', 'Recebido via', 'Títulos', R.atrasado, R.emDia, 'Total'], quadroPor('recebido_via'), rod, [2], [3, 4, 5]);
    }
    document.getElementById('tab-filial-forma').innerHTML = html;
    document.getElementById('titulo-faixas').textContent = R.faixas;

    const faixas = dados.faixas;
    const somaFaixa = (cod, fx) => soma(dados.titulos.filter(x => (!cod || x.filial === cod) && x.faixa === fx));
    document.getElementById('tab-faixas').innerHTML = tabelaHtml(['Filial', ...faixas],
        filiaisDosDados().map(cod => [nomeFilial(cod), ...faixas.map(fx => somaFaixa(cod, fx))]),
        ['TOTAL', ...faixas.map(fx => somaFaixa(null, fx))], [], faixas.map((_, i) => i + 1));
}

// ---------------------------------------------------------------- tabelas

const moeda = c => fmt(c.getValue());
const somaRodape = { bottomCalc: 'sum', bottomCalcFormatter: c => `<strong>${fmt(c.getValue())}</strong>` };

function formatarCliente(cell) {
    const d = cell.getRow().getData();
    const tags = (d.funcionario ? ' <span class="text-[10px] bg-amber-100 text-amber-700 rounded px-1">funcionário</span>' : '') +
        (d.interno ? ' <span class="text-[10px] bg-gray-100 text-gray-600 rounded px-1">conta interna</span>' : '');
    return `<span class="link-cli" data-cliente="${esc(d.chave_cliente || d.chave)}" title="Consolidar os títulos em aberto deste cliente">${esc(cell.getValue())}</span>${tags}`;
}

function renderTitulos() {
    if (!dados) return;
    const R = rotulos();
    const pagos = dados.modo === 'pagos';
    const agrupar = document.getElementById('t-agrupar').checked;
    if (tabelaTitulos) tabelaTitulos.destroy();
    tabelaTitulos = new Tabulator('#tabela-titulos', {
        data: dados.titulos,
        layout: 'fitDataStretch',
        maxHeight: '64vh',
        groupBy: agrupar ? 'filial_nome' : false,
        groupHeader: (valor, qtd, linhas) => `${esc(valor)} <span class="text-gray-500 font-normal ml-2">${qtd} título(s) · R$ ${fmt(soma(linhas))}</span>`,
        placeholder: 'Nenhum título.',
        columns: [
            { title: 'Filial', field: 'filial_nome', width: 120, visible: !agrupar },
            { title: 'Forma', field: 'forma_nome', width: 80 },
            { title: 'Cliente', field: 'cliente', minWidth: 240, formatter: formatarCliente },
            { title: 'CPF/CNPJ', field: 'cpf_cnpj', width: 130 },
            { title: 'Documento', field: 'documento', width: 140 },
            { title: 'Lançamento', field: 'emissao', width: 85, formatter: c => dataBr(c.getValue()), visible: !pagos },
            { title: 'Vencimento', field: 'vencimento', width: 90, formatter: c => dataBr(c.getValue()) },
            { title: 'Pagamento', field: 'pagamento', width: 90, formatter: c => dataBr(c.getValue()), visible: pagos },
            { title: 'Recebido via', field: 'recebido_via', width: 120, visible: pagos },
            { title: 'Atraso', field: 'dias_atraso', width: 65, hozAlign: 'right', formatter: c => c.getValue() ? `<span class="text-red-600 font-bold">${c.getValue()}</span>` : '-' },
            { title: 'Situação', field: 'situacao', width: 105, formatter: c => R.ehAtrasado(c.getRow().getData()) ? `<span class="text-red-600 font-bold">${c.getValue()}</span>` : `<span class="text-green-700">${c.getValue()}</span>` },
            { title: 'Valor original', field: 'valor_original', width: 100, hozAlign: 'right', formatter: moeda, ...somaRodape, visible: !pagos },
            { title: R.valor, field: 'valor_aberto', width: 100, hozAlign: 'right', formatter: c => `<strong>${fmt(c.getValue())}</strong>`, ...somaRodape },
            { title: 'Telefone', field: 'telefone', width: 110 }
        ]
    });
}

function renderClientes() {
    if (!dados) return;
    const R = rotulos();
    if (tabelaClientes) tabelaClientes.destroy();
    tabelaClientes = new Tabulator('#tabela-clientes', {
        data: agruparClientes(dados.titulos),
        layout: 'fitDataStretch',
        maxHeight: '64vh',
        placeholder: 'Nenhum cliente.',
        columns: [
            { title: 'Cliente', field: 'cliente', minWidth: 240, formatter: formatarCliente },
            { title: 'CPF/CNPJ', field: 'cpf_cnpj', width: 130 },
            { title: 'Filiais', field: 'filiais', width: 160 },
            { title: 'Telefone', field: 'telefone', width: 110 },
            { title: 'Títulos', field: 'qtd', width: 65, hozAlign: 'right', bottomCalc: 'sum' },
            { title: R.atrasado, field: 'atrasado', width: 110, hozAlign: 'right', formatter: c => c.getValue() ? `<span class="text-red-600">${fmt(c.getValue())}</span>` : '-', ...somaRodape },
            { title: R.emDia, field: 'em_dia', width: 100, hozAlign: 'right', formatter: c => c.getValue() ? fmt(c.getValue()) : '-', ...somaRodape },
            { title: 'Total', field: 'total', width: 105, hozAlign: 'right', formatter: c => `<strong>${fmt(c.getValue())}</strong>`, ...somaRodape },
            { title: 'Maior atraso', field: 'maior_atraso', width: 85, hozAlign: 'right', formatter: c => c.getValue() ? `${c.getValue()} dias` : '-' },
            { title: 'Venc. mais antigo', field: 'venc_antigo', width: 105, formatter: c => dataBr(c.getValue()) }
        ]
    });
}

// ---------------------------------------------------------------- consolidar um cliente (sempre os em aberto)

async function abrirCliente(chave) {
    const base = (dados && dados.titulos.find(t => t.chave_cliente === chave)) || null;
    if (!base) return;
    const doc = base.cpf_cnpj.replace(/\D/g, '');
    const busca = doc.length >= 11 ? doc : (base.cod_cliente || base.cliente);
    const formas = filtrosUsados.formas.join(',');
    const filiais = opcoes.filiais.map(f => f.cod).join(',');
    let resp;
    try {
        // Todos os títulos em aberto do cliente, de qualquer filial, sem as regras do Qlik.
        resp = await api(`/titulos?cliente=${encodeURIComponent(busca)}&formas=${encodeURIComponent(formas)}&filiais=${filiais}&situacao=todos&semFuncionarios=0&semInternos=0&ultimos700=0`);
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
        placeholder: 'Este cliente não tem títulos em aberto.',
        columns: [
            { formatter: 'rowSelection', titleFormatter: 'rowSelection', hozAlign: 'center', headerSort: false, width: 40 },
            { title: 'Filial', field: 'filial_nome', width: 120 },
            { title: 'Forma', field: 'forma_nome', width: 80 },
            { title: 'Documento', field: 'documento', width: 140 },
            { title: 'Nota', field: 'nota', width: 80 },
            { title: 'Lançamento', field: 'emissao', width: 85, formatter: c => dataBr(c.getValue()) },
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
    if (!clienteAtual) return;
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

// ---------------------------------------------------------------- exportação (analítico ou sintético)

const tipoRelatorio = () => document.getElementById('f-relatorio').value;

function nomeArquivo(ext) {
    const modo = dados.modo === 'pagos' ? 'Recebidos' : 'Contas_a_Receber';
    return `${modo}_${tipoRelatorio() === 'sintetico' ? 'sintetico' : 'analitico'}_${dados.hoje}.${ext}`;
}

const celulaData = iso => (iso ? new Date(`${iso}T12:00:00`) : '');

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

function colunasTitulo() {
    const pagos = dados.modo === 'pagos';
    const R = rotulos();
    const cab = ['Forma', 'Cliente', 'Nome fantasia', 'CPF/CNPJ', 'Cód. cliente', 'Documento', 'Nota',
        ...(pagos ? ['Vencimento', 'Pagamento', 'Recebido via'] : ['Lançamento', 'Vencimento']),
        'Dias de atraso', 'Situação', 'Faixa', ...(pagos ? [] : ['Valor original']), R.valor, 'Telefone', 'Cidade'];
    const linha = t => [t.forma_nome, t.cliente, t.fantasia, t.cpf_cnpj, t.cod_cliente, t.documento, t.nota,
        ...(pagos ? [celulaData(t.vencimento), celulaData(t.pagamento), t.recebido_via] : [celulaData(t.emissao), celulaData(t.vencimento)]),
        t.dias_atraso, t.situacao, t.faixa, ...(pagos ? [] : [t.valor_original]), t.valor_aberto, t.telefone, t.cidade];
    const moeda = pagos ? [13] : [13, 14];
    const datas = pagos ? [7, 8] : [7, 8];
    return { cab, linha, moeda, datas, larg: [10, 38, 24, 18, 13, 16, 10, 11, 11, 12, 9, 14, 14, 13, 13, 15, 16] };
}

function linhasResumo() {
    const R = rotulos();
    const tot = totaisFilial(null);
    const linhas = [[`${dados.modo === 'pagos' ? 'Títulos recebidos' : 'Contas a Receber'} — ${tipoRelatorio() === 'sintetico' ? 'sintético' : 'analítico'} — gerado em ${dataBr(dados.hoje)}`],
        [descreverFiltros(filtrosUsados)], [],
        ['Filial', 'Forma de pagamento', 'Títulos', R.atrasado, R.emDia, 'Total'], ...quadroPor('forma_nome'),
        ['TOTAL', '', tot.qtd, tot.atrasado, tot.emDia, tot.total], []];
    if (dados.modo === 'pagos') {
        linhas.push(['Filial', 'Recebido via', 'Títulos', R.atrasado, R.emDia, 'Total'], ...quadroPor('recebido_via'), []);
    }
    linhas.push([R.faixas], ['Filial', ...dados.faixas]);
    for (const cod of filiaisDosDados()) linhas.push([nomeFilial(cod), ...dados.faixas.map(fx => soma(dados.titulos.filter(x => x.filial === cod && x.faixa === fx)))]);
    return linhas;
}

function exportarExcel() {
    if (!dados || !dados.titulos.length) return;
    const R = rotulos();
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, planilha(linhasResumo(), [26, 22, 10, 15, 15, 15, 15, 15], [3, 4, 5, 6, 7]), 'Resumo');
    if (tipoRelatorio() === 'analitico') {
        const col = colunasTitulo();
        for (const cod of filiaisDosDados()) {
            const tf = dados.titulos.filter(x => x.filial === cod);
            const total = new Array(col.cab.length).fill('');
            total[0] = 'TOTAL';
            total[col.cab.indexOf(R.valor)] = soma(tf);
            if (col.cab.includes('Valor original')) total[col.cab.indexOf('Valor original')] = soma(tf, 'valor_original');
            const linhas = [col.cab, ...tf.map(col.linha), total];
            XLSX.utils.book_append_sheet(wb, planilha(linhas, col.larg, col.moeda, col.datas), nomeFilial(cod).replace(/[[\]:*?/\\]/g, '').slice(0, 31));
        }
    }
    const clientes = agruparClientes(dados.titulos);
    const linhasCli = [['Cliente', 'CPF/CNPJ', 'Filiais', 'Telefone', 'Títulos', R.atrasado, R.emDia, 'Total', 'Maior atraso (dias)', 'Venc. mais antigo'],
        ...clientes.map(c => [c.cliente, c.cpf_cnpj, c.filiais, c.telefone, c.qtd, c.atrasado, c.em_dia, c.total, c.maior_atraso, celulaData(c.venc_antigo)])];
    XLSX.utils.book_append_sheet(wb, planilha(linhasCli, [38, 18, 28, 15, 8, 15, 13, 13, 12, 12], [5, 6, 7], [9]), 'Por cliente');
    XLSX.writeFile(wb, nomeArquivo('xlsx'));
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
    const R = rotulos();
    const pagos = dados.modo === 'pagos';
    const sintetico = tipoRelatorio() === 'sintetico';
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const tot = totaisFilial(null);
    const titulo = `${pagos ? 'Títulos recebidos' : 'Contas a Receber'} — ${sintetico ? 'sintético' : 'analítico'}`;
    const estilo = { styles: { fontSize: 8 }, headStyles: { fillColor: [79, 70, 229] } };
    const num = { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } };
    cabecalhoPdf(doc, titulo, descreverFiltros(filtrosUsados));
    doc.autoTable({
        startY: 28, ...estilo, columnStyles: num, tableWidth: 200,
        head: [['Filial', 'Forma de pagamento', 'Títulos', R.atrasado, R.emDia, 'Total']],
        body: [...quadroPor('forma_nome').map(l => [l[0], l[1], l[2], fmt(l[3]), fmt(l[4]), fmt(l[5])]),
            [{ content: 'TOTAL', styles: { fontStyle: 'bold' } }, '', tot.qtd, fmt(tot.atrasado), fmt(tot.emDia), { content: fmt(tot.total), styles: { fontStyle: 'bold' } }]]
    });
    if (pagos) {
        doc.autoTable({
            startY: doc.autoTable.previous.finalY + 6, ...estilo, columnStyles: num, tableWidth: 200,
            head: [['Filial', 'Recebido via', 'Títulos', R.atrasado, R.emDia, 'Total']],
            body: quadroPor('recebido_via').map(l => [l[0], l[1], l[2], fmt(l[3]), fmt(l[4]), fmt(l[5])])
        });
    }
    doc.autoTable({
        startY: doc.autoTable.previous.finalY + 6, ...estilo,
        head: [['Filial', ...dados.faixas]],
        body: [...filiaisDosDados().map(cod => [nomeFilial(cod), ...dados.faixas.map(fx => fmt(soma(dados.titulos.filter(x => x.filial === cod && x.faixa === fx))))]),
            ['TOTAL', ...dados.faixas.map(fx => fmt(soma(dados.titulos.filter(x => x.faixa === fx))))]],
        columnStyles: Object.fromEntries(dados.faixas.map((_, i) => [i + 1, { halign: 'right' }]))
    });
    if (!sintetico) {
        for (const cod of filiaisDosDados()) {
            const tf = dados.titulos.filter(x => x.filial === cod);
            doc.addPage();
            cabecalhoPdf(doc, `${nomeFilial(cod)} — ${R.titulo}`, descreverFiltros(filtrosUsados));
            const cab = pagos
                ? ['Forma', 'Cliente', 'CPF/CNPJ', 'Documento', 'Vencimento', 'Pagamento', 'Recebido via', 'Atraso', R.valor]
                : ['Forma', 'Cliente', 'CPF/CNPJ', 'Documento', 'Lançamento', 'Vencimento', 'Atraso', R.valor, 'Telefone'];
            const linha = x => pagos
                ? [x.forma_nome, x.cliente, x.cpf_cnpj, x.documento, dataBr(x.vencimento), dataBr(x.pagamento), x.recebido_via, x.dias_atraso || '-', fmt(x.valor_aberto)]
                : [x.forma_nome, x.cliente, x.cpf_cnpj, x.documento, dataBr(x.emissao), dataBr(x.vencimento), x.dias_atraso || '-', fmt(x.valor_aberto), x.telefone];
            const iValor = cab.indexOf(R.valor);
            const totalLinha = new Array(cab.length).fill('');
            totalLinha[0] = { content: `TOTAL — ${tf.length} título(s)`, colSpan: iValor, styles: { fontStyle: 'bold', halign: 'right' } };
            totalLinha.splice(1, iValor - 1);
            totalLinha[1] = { content: fmt(soma(tf)), styles: { fontStyle: 'bold' } };
            doc.autoTable({
                startY: 28, styles: { fontSize: 7, cellPadding: 1.2 }, headStyles: { fillColor: [79, 70, 229] },
                head: [cab], body: [...tf.map(linha), totalLinha],
                columnStyles: { [cab.indexOf('Atraso')]: { halign: 'right' }, [iValor]: { halign: 'right' } }
            });
        }
    } else {
        const clientes = agruparClientes(dados.titulos);
        doc.addPage();
        cabecalhoPdf(doc, `${titulo} — por cliente`, descreverFiltros(filtrosUsados));
        doc.autoTable({
            startY: 28, ...estilo,
            head: [['Cliente', 'CPF/CNPJ', 'Filiais', 'Títulos', R.atrasado, R.emDia, 'Total', 'Maior atraso']],
            body: clientes.map(c => [c.cliente, c.cpf_cnpj, c.filiais, c.qtd, fmt(c.atrasado), fmt(c.em_dia), fmt(c.total), c.maior_atraso ? `${c.maior_atraso} dias` : '-']),
            columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } }
        });
    }
    rodapePdf(doc);
    doc.save(nomeArquivo('pdf'));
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
        head: [['Filial', 'Forma', 'Documento', 'Lançamento', 'Vencimento', 'Atraso', 'Em aberto']],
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
    const cab = ['Filial', 'Forma', 'Documento', 'Nota', 'Lançamento', 'Vencimento', 'Dias de atraso', 'Situação', 'Valor original', 'Em aberto'];
    const linhas = [[`Extrato — ${b.cliente}`], [`CPF/CNPJ ${b.cpf_cnpj || '-'} · posição de ${dataBr(clienteAtual.hoje)}`], [], cab,
        ...sel.map(t => [t.filial_nome, t.forma_nome, t.documento, t.nota, celulaData(t.emissao), celulaData(t.vencimento), t.dias_atraso, t.situacao, t.valor_original, t.valor_aberto]),
        ['TOTAL CONSOLIDADO', '', '', '', '', '', '', '', soma(sel, 'valor_original'), soma(sel)]];
    XLSX.utils.book_append_sheet(wb, planilha(linhas, [16, 10, 16, 10, 11, 11, 9, 10, 13, 13], [8, 9], [4, 5]), 'Extrato');
    XLSX.writeFile(wb, `Extrato_${b.cliente.replace(/[^\w]+/g, '_').slice(0, 40)}_${clienteAtual.hoje}.xlsx`);
}
