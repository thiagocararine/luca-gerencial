// tesouraria.js

let contasCache = [];
let centrosCustoCache = [];
let movimentosDoDia = [];
let tabelaMovimentos = null;

// forma_pagamento guarda tags diferentes conforme o tipo do movimento:
// numa Saída, é a forma de pagamento; numa Entrada, é a origem do dinheiro.
// O rótulo exibido ao usuário muda, mas o valor salvo é o mesmo campo.
const OPCOES_SAIDA = {
    dinheiro: 'Dinheiro', pix: 'Pix', cartao: 'Cartão', boleto: 'Boleto', cheque: 'Cheque', outro: 'Outro'
};
const OPCOES_ENTRADA = {
    sangria: 'Sangria de Caixa', sobra: 'Sobra do Dia Anterior', transferencia: 'Transferência entre Contas',
    emprestimo: 'Empréstimo Recebido', aporte: 'Aporte', outro: 'Outro'
};
// Modalidades do apurado das lojas (entradas vindas do ERP): mesmas chaves salvas pelo backend.
const MODALIDADES_APURADO_LABEL = {
    dinheiro: 'Dinheiro', pix: 'Pix / Depósito', cartao_credito: 'Cartão de Crédito', cartao_debito: 'Cartão de Débito',
    boleto: 'Boleto', carteira: 'Carteira', site_mp: 'Venda Site (Mercado Pago)'
};
const FORMAS_PAGAMENTO_LABEL = { ...MODALIDADES_APURADO_LABEL, ...OPCOES_SAIDA, ...OPCOES_ENTRADA };
const TIPO_CENTRO_LABEL = {
    loja: 'Loja', transportadora: 'Transportadora', administrativo: 'Administrativo', outro: 'Outro'
};

let veiculosCache = [];
let filiaisCache = [];
// Grupos de despesa da própria tesouraria, cada um com seus tipos (não é a lista das lojas).
let classificacaoCache = [];
// 'entrada' ou 'saida': qual botão abriu o modal de lançamento.
let modoLancamento = 'saida';

// Importação do Contas a Pagar: aba atual e títulos carregados (cada um com `marcado`).
let modoImportar = 'baixados';
let titulosImportar = [];
let tabelaImportar = null;

document.addEventListener('DOMContentLoaded', async () => {
    if (!getToken()) {
        window.location.href = 'login.html';
        return;
    }

    const elUser = document.getElementById('user-name');
    if (elUser) elUser.textContent = getUserName();
    document.getElementById('logout-btn').addEventListener('click', logout);

    const inputData = document.getElementById('filtro-data');
    inputData.value = dataLocalHoje();
    inputData.addEventListener('change', () => carregarDia(inputData.value));

    setupModais();
    document.getElementById('lanc-grupo-despesa').addEventListener('change', handleGrupoLancamentoChange);
    document.getElementById('btn-dia-anterior').addEventListener('click', () => mudarDia(-1));
    document.getElementById('btn-dia-seguinte').addEventListener('click', () => mudarDia(1));
    document.querySelectorAll('.filtro-tipo').forEach(btn => btn.addEventListener('click', () => {
        filtroTipoMovimentos = btn.dataset.tipo;
        aplicarFiltrosMovimentos();
    }));
    document.getElementById('busca-movimentos').addEventListener('input', aplicarFiltrosMovimentos);
    document.getElementById('novo-centro-tipo').addEventListener('change', atualizarVisibilidadeFilialCentro);
    atualizarVisibilidadeFilialCentro();
    if (typeof feather !== 'undefined') feather.replace();

    await Promise.all([
        carregarContas(), carregarCentrosCusto(), carregarVeiculos(), carregarFiliais(), carregarClassificacao()
    ]);
    await carregarDia(inputData.value);
});

// toISOString() usa UTC: depois das 21h (horário de Brasília) já devolveria o dia seguinte.
function dataLocalHoje() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function apiHeaders(extra = {}) {
    return { 'Authorization': `Bearer ${getToken()}`, ...extra };
}

async function apiFetch(path, options = {}) {
    const res = await fetch(`${apiUrlBase}/tesouraria${path}`, {
        ...options,
        headers: { ...apiHeaders(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    });
    const data = await res.json().catch(() => ({}));
    // 401, ou 403 sem mensagem, vem do authenticateToken: login vencido (o token dura 8h).
    // Um 403 com mensagem é falta de permissão e segue como erro normal.
    // A promessa fica pendente de propósito: a página vai para o login, sem uma pilha de avisos de erro.
    if (res.status === 401 || (res.status === 403 && !data.error)) {
        avisarSessaoExpirada();
        return new Promise(() => {});
    }
    if (!res.ok) throw new Error(data.error || 'Erro na requisição.');
    return data;
}

// Várias chamadas falham juntas quando o login vence; avisa uma vez só e volta para o login.
let sessaoExpiradaAvisada = false;
async function avisarSessaoExpirada() {
    if (sessaoExpiradaAvisada) return;
    sessaoExpiradaAvisada = true;
    await dialogoAviso('Seu login venceu. Entre novamente para continuar.', 'aviso', 'Sessão expirada');
    logout();
}

// --- CARREGAMENTO ---

async function carregarContas() {
    try {
        contasCache = await apiFetch('/contas');
        preencherSelectContas(document.getElementById('lanc-conta'));
    } catch (err) {
        console.error('Erro ao carregar contas:', err);
        contasCache = [];
    }
}

async function carregarCentrosCusto() {
    try {
        centrosCustoCache = await apiFetch('/centros-custo');
        preencherSelectCentros(document.getElementById('lanc-centro-custo'));
    } catch (err) {
        console.error('Erro ao carregar centros de custo:', err);
        centrosCustoCache = [];
    }
}

async function carregarVeiculos() {
    try {
        const res = await fetch(`${apiUrlBase}/logistica/veiculos`, { headers: apiHeaders() });
        if (!res.ok) throw new Error('Falha ao buscar veículos.');
        veiculosCache = await res.json();
        const selVeiculo = document.getElementById('lanc-veiculo');
        selVeiculo.innerHTML = opcoesVeiculos({ dividir: true });
        ligarDivisaoVeiculos(selVeiculo, {
            getTotal: () => document.getElementById('lanc-valor').value,
            getCombustivel: () => ehGrupoCombustivel(document.getElementById('lanc-grupo-despesa').value),
            getTitulo: () => document.getElementById('lanc-descricao').value.trim()
        });
        selVeiculo.addEventListener('divisao-mudou', ajustarCamposVeiculoLancamento);
    } catch (err) {
        console.error('Erro ao carregar veículos:', err);
        veiculosCache = [];
    }
}

// Combustível e manutenção pedem o veículo; "Sem veículo" (0) para galão, gerador etc.
// dividir: inclui "Vários veículos", para uma nota com peças/abastecimento de carros diferentes.
function opcoesVeiculos({ dividir = false } = {}) {
    const ativos = veiculosCache.filter(v => !v.status || v.status === 'Ativo');
    return '<option value="">-- Selecione o veículo --</option>' +
        ativos.map(v => `<option value="${v.id}">${escapeHtml(v.placa)} · ${escapeHtml(v.modelo)}</option>`).join('') +
        '<option value="0">Sem veículo (galão / outros)</option>' +
        (dividir ? `<option value="${OPCAO_DIVIDIR}">Vários veículos (dividir o valor)…</option>` : '');
}

// --- DIVIDIR UM PAGAMENTO ENTRE VEÍCULOS ---
// O pagamento continua um só; cada parte (veículo, peça, valor) vai para o relatório do seu veículo.
const OPCAO_DIVIDIR = 'dividir';

function textoPartesVeiculo(partes) {
    return partes.map(p => {
        const v = veiculosCache.find(x => Number(x.id) === Number(p.id_veiculo));
        return `${p.placa || (v ? v.placa : '?')} ${formatarMoeda(p.valor)}`;
    }).join(' · ');
}

// Liga um <select> de veículo à divisão: ao escolher "Vários veículos" abre o editor; as partes
// ficam em select.partesVeiculo e o resumo aparece logo abaixo (clicável para editar).
// getTotal() devolve o valor do pagamento; getCombustivel() se pede litros.
function ligarDivisaoVeiculos(select, { getTotal, getCombustivel = () => false, getTitulo = () => '', partesIniciais = null }) {
    let resumo = select.parentElement.querySelector('.divisao-veiculos-resumo');
    if (!resumo) {
        resumo = document.createElement('button');
        resumo.type = 'button';
        resumo.className = 'divisao-veiculos-resumo hidden mt-1 w-full text-left text-[11px] text-amber-900 bg-amber-100 hover:bg-amber-200 rounded px-2 py-1';
        select.insertAdjacentElement('afterend', resumo);
    }
    let anterior = select.value;
    const mostrar = () => {
        const partes = select.value === OPCAO_DIVIDIR ? (select.partesVeiculo || []) : [];
        resumo.classList.toggle('hidden', partes.length === 0);
        resumo.innerHTML = partes.length ? `<b>${partes.length} veículos:</b> ${escapeHtml(textoPartesVeiculo(partes))} <span class="underline">editar</span>` : '';
        select.dispatchEvent(new CustomEvent('divisao-mudou', { bubbles: true }));
    };
    const editar = async () => {
        const total = Number(getTotal());
        if (!(total > 0)) {
            dialogoAviso('Informe o valor total do pagamento antes de dividir.');
            select.value = anterior === OPCAO_DIVIDIR ? anterior : '';
            return mostrar();
        }
        const partes = await editarDivisaoVeiculos({ total, partes: select.partesVeiculo || [], combustivel: getCombustivel(), titulo: getTitulo() });
        if (partes) select.partesVeiculo = partes;
        else if (!(select.partesVeiculo && select.partesVeiculo.length)) select.value = anterior === OPCAO_DIVIDIR ? '' : anterior;
        anterior = select.value;
        mostrar();
    };
    if (partesIniciais && partesIniciais.length) {
        select.partesVeiculo = partesIniciais.map(p => ({ ...p }));
        select.value = OPCAO_DIVIDIR;
        anterior = OPCAO_DIVIDIR;
    }
    select.addEventListener('change', () => {
        if (select.value === OPCAO_DIVIDIR) editar();
        else { anterior = select.value; mostrar(); }
    });
    resumo.addEventListener('click', editar);
    mostrar();
}

// Partes a mandar para a API ([] quando o select não está em "Vários veículos").
function partesDoSelect(select) {
    if (!select || select.value !== OPCAO_DIVIDIR) return [];
    return (select.partesVeiculo || []).map(p => ({
        id_veiculo: p.id_veiculo, descricao: p.descricao || null, valor: p.valor,
        litros: p.litros ?? null, odometro: p.odometro ?? null
    }));
}

// Editor: uma linha por veículo (veículo, peça/descrição, litros*, KM, valor). Só salva quando a
// soma bate com o total. Devolve as partes ou null (cancelou).
function editarDivisaoVeiculos({ total, partes = [], combustivel = false, titulo = '' }) {
    return new Promise(resolve => {
        const cent = v => Math.round(Number(v || 0) * 100) / 100;
        const ativos = veiculosCache.filter(v => !v.status || v.status === 'Ativo');
        const opcoes = '<option value="">-- veículo --</option>' +
            ativos.map(v => `<option value="${v.id}">${escapeHtml(v.placa)} · ${escapeHtml(v.modelo)}</option>`).join('');
        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 bg-gray-900/60 z-[130] flex items-center justify-center p-4';
        overlay.innerHTML = `
            <div class="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[95vh] flex flex-col text-sm">
                <div class="px-5 py-3 border-b border-gray-200">
                    <h3 class="font-bold text-gray-800">Dividir entre veículos</h3>
                    <p class="text-xs text-gray-500 break-words">Pagamento de <b>${formatarMoeda(total)}</b>${titulo ? ` · ${escapeHtml(titulo)}` : ''}. Informe o valor de cada veículo (ex.: a peça de cada carro).</p>
                </div>
                <div class="p-4 overflow-auto">
                    <table class="w-full text-xs">
                        <thead><tr class="text-[10px] uppercase text-gray-500">
                            <th class="text-left py-1 pr-2">Veículo</th><th class="text-left py-1 pr-2">Peça / descrição <span class="normal-case font-normal">opc.</span></th>
                            ${combustivel ? '<th class="text-right py-1 pr-2">Litros</th>' : ''}<th class="text-right py-1 pr-2">KM</th>
                            <th class="text-right py-1 pr-2">Valor (R$)</th><th></th>
                        </tr></thead>
                        <tbody></tbody>
                    </table>
                    <div class="flex flex-wrap gap-2 mt-2">
                        <button type="button" data-acao="adicionar" class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 font-semibold">+ Adicionar veículo</button>
                        <button type="button" data-acao="igual" class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 font-semibold" title="Divide o total em partes iguais">Dividir igual</button>
                        <button type="button" data-acao="resto" class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200 font-semibold" title="Põe o que falta na última linha">Falta na última linha</button>
                    </div>
                </div>
                <div class="px-5 py-3 border-t border-gray-200 flex flex-wrap items-center justify-between gap-2">
                    <span data-campo="saldo" class="font-semibold"></span>
                    <div class="flex gap-2">
                        <button type="button" data-acao="cancelar" class="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200 font-semibold">Cancelar</button>
                        <button type="button" data-acao="salvar" class="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold disabled:opacity-40">Salvar divisão</button>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const tbody = overlay.querySelector('tbody');
        const saldoEl = overlay.querySelector('[data-campo="saldo"]');
        const btnSalvar = overlay.querySelector('[data-acao="salvar"]');

        const novaLinha = (p = {}) => {
            const tr = document.createElement('tr');
            tr.className = 'border-t border-gray-100';
            tr.innerHTML = `
                <td class="py-1 pr-2"><select class="dv-veiculo w-full min-w-[9rem] border border-gray-300 rounded p-1">${opcoes}</select></td>
                <td class="py-1 pr-2"><input type="text" maxlength="200" class="dv-descricao w-full border border-gray-300 rounded p-1" placeholder="ex.: pastilha de freio"></td>
                ${combustivel ? '<td class="py-1 pr-2"><input type="number" step="0.01" min="0" class="dv-litros w-20 border border-gray-300 rounded p-1 text-right" placeholder="opc."></td>' : ''}
                <td class="py-1 pr-2"><input type="number" step="1" min="0" class="dv-km w-24 border border-gray-300 rounded p-1 text-right" placeholder="opc."></td>
                <td class="py-1 pr-2"><input type="number" step="0.01" min="0" class="dv-valor w-28 border border-gray-300 rounded p-1 text-right" placeholder="0,00"></td>
                <td class="py-1 text-right"><button type="button" data-acao="remover" class="text-gray-400 hover:text-red-600 px-1" title="Remover">✕</button></td>`;
            tr.querySelector('.dv-veiculo').value = p.id_veiculo ? String(p.id_veiculo) : '';
            tr.querySelector('.dv-descricao').value = p.descricao || '';
            if (combustivel) tr.querySelector('.dv-litros').value = p.litros > 0 ? p.litros : '';
            tr.querySelector('.dv-km').value = p.odometro > 0 ? p.odometro : '';
            tr.querySelector('.dv-valor').value = p.valor > 0 ? cent(p.valor).toFixed(2) : '';
            tbody.appendChild(tr);
        };
        const linhas = () => [...tbody.querySelectorAll('tr')];
        const lerPartes = () => linhas().map(tr => ({
            id_veiculo: Number(tr.querySelector('.dv-veiculo').value) || null,
            placa: (veiculosCache.find(v => String(v.id) === tr.querySelector('.dv-veiculo').value) || {}).placa || null,
            descricao: tr.querySelector('.dv-descricao').value.trim() || null,
            litros: combustivel && tr.querySelector('.dv-litros').value !== '' ? Number(tr.querySelector('.dv-litros').value) : null,
            odometro: tr.querySelector('.dv-km').value !== '' ? parseInt(tr.querySelector('.dv-km').value, 10) : null,
            valor: cent(tr.querySelector('.dv-valor').value)
        }));
        const atualizar = () => {
            const partesLidas = lerPartes();
            const falta = cent(total - partesLidas.reduce((acc, p) => acc + p.valor, 0));
            const completo = partesLidas.length >= 2 && partesLidas.every(p => p.id_veiculo && p.valor > 0);
            saldoEl.className = `font-semibold ${falta === 0 ? 'text-green-700' : 'text-red-600'}`;
            saldoEl.textContent = falta === 0 ? 'Divisão fecha com o total ✓'
                : (falta > 0 ? `Falta distribuir ${formatarMoeda(falta)}` : `Passou ${formatarMoeda(-falta)} do total`);
            btnSalvar.disabled = !(falta === 0 && completo);
            btnSalvar.title = partesLidas.length < 2 ? 'Divida em pelo menos 2 veículos' : (!completo ? 'Escolha o veículo e o valor de cada linha' : '');
        };
        const fechar = valor => { overlay.remove(); resolve(valor); };

        (partes.length ? partes : [{}, {}]).forEach(novaLinha);
        atualizar();
        tbody.addEventListener('input', atualizar);
        tbody.addEventListener('change', atualizar);
        overlay.addEventListener('click', e => {
            const acao = e.target.closest('[data-acao]')?.dataset.acao;
            if (!acao) return;
            if (acao === 'adicionar') { novaLinha(); atualizar(); }
            if (acao === 'remover') { e.target.closest('tr').remove(); atualizar(); }
            if (acao === 'igual') {
                const ls = linhas();
                if (!ls.length) return;
                const parte = Math.floor(total * 100 / ls.length) / 100;
                ls.forEach((tr, i) => {
                    tr.querySelector('.dv-valor').value = (i === ls.length - 1 ? cent(total - parte * (ls.length - 1)) : parte).toFixed(2);
                });
                atualizar();
            }
            if (acao === 'resto') {
                const ls = linhas();
                if (!ls.length) return;
                const outros = ls.slice(0, -1).reduce((acc, tr) => acc + cent(tr.querySelector('.dv-valor').value), 0);
                const resto = cent(total - outros);
                ls[ls.length - 1].querySelector('.dv-valor').value = resto > 0 ? resto.toFixed(2) : '';
                atualizar();
            }
            if (acao === 'cancelar') fechar(null);
            if (acao === 'salvar' && !btnSalvar.disabled) fechar(lerPartes());
        });
        tbody.querySelector('.dv-veiculo').focus();
    });
}

function grupoPedeVeiculo(nomeGrupo) {
    const grupo = classificacaoCache.find(g => g.nome === nomeGrupo);
    return !!(grupo && grupo.exige_veiculo);
}

function ehGrupoCombustivel(nomeGrupo) {
    return normalizarNome(nomeGrupo) === 'combustivel';
}

async function carregarFiliais() {
    try {
        const res = await fetch(`${apiUrlBase}/settings/parametros?cod=Unidades`, { headers: apiHeaders() });
        if (!res.ok) throw new Error('Falha ao buscar unidades.');
        filiaisCache = await res.json();
        const select = document.getElementById('novo-centro-filial');
        select.innerHTML = '<option value="">-- Vincular a uma Unidade (opcional) --</option>' +
            filiaisCache.map(f => `<option value="${f.ID}">${escapeHtml(f.NOME_PARAMETRO)}</option>`).join('');
    } catch (err) {
        console.error('Erro ao carregar unidades:', err);
        filiaisCache = [];
    }
}

async function carregarClassificacao() {
    try {
        classificacaoCache = await apiFetch('/classificacao');
    } catch (err) {
        console.error('Erro ao carregar grupos e tipos de despesa:', err);
        classificacaoCache = [];
    }
    preencherSelectGrupos(document.getElementById('lanc-grupo-despesa'));
    handleGrupoLancamentoChange();
}

function preencherSelectGrupos(select) {
    select.innerHTML = '<option value="">-- Selecione --</option>' +
        classificacaoCache.map(g => `<option value="${escapeHtml(g.nome)}">${escapeHtml(g.nome)}</option>`).join('');
}

// Tipo é opcional: um grupo pode ainda não ter tipos cadastrados.
function preencherSelectTipos(select, nomeGrupo) {
    const grupo = classificacaoCache.find(g => g.nome === nomeGrupo);
    const tipos = grupo ? grupo.tipos : [];
    select.innerHTML = `<option value="">${tipos.length ? '-- Selecione --' : '-- Nenhum --'}</option>` +
        tipos.map(t => `<option value="${escapeHtml(t.nome)}">${escapeHtml(t.nome)}</option>`).join('');
    select.disabled = tipos.length === 0;
}

// O veículo só aparece nos grupos marcados como "pede veículo" no cadastro.
function handleGrupoLancamentoChange() {
    const nomeGrupo = document.getElementById('lanc-grupo-despesa').value;
    preencherSelectTipos(document.getElementById('lanc-tipo-despesa'), nomeGrupo);
    const precisaVeiculo = grupoPedeVeiculo(nomeGrupo);
    document.getElementById('lanc-veiculo-wrap').classList.toggle('hidden', !precisaVeiculo);
    if (!precisaVeiculo) ['lanc-veiculo', 'lanc-litros', 'lanc-km'].forEach(id => { document.getElementById(id).value = ''; });
    limparDivisaoSeNaoDividindo(document.getElementById('lanc-veiculo'));
    ajustarCamposVeiculoLancamento();
}

// Dividido entre veículos: litros e KM vão em cada parte, não no pagamento.
function ajustarCamposVeiculoLancamento() {
    const dividindo = document.getElementById('lanc-veiculo').value === OPCAO_DIVIDIR;
    const combustivel = ehGrupoCombustivel(document.getElementById('lanc-grupo-despesa').value);
    document.querySelectorAll('.lanc-so-combustivel').forEach(el => el.classList.toggle('hidden', !combustivel || dividindo));
    document.querySelectorAll('.lanc-km-wrap').forEach(el => el.classList.toggle('hidden', dividindo));
    document.getElementById('lanc-veiculo').parentElement.classList.toggle('col-span-4', dividindo);
    document.getElementById('lanc-veiculo').parentElement.classList.toggle('col-span-2', !dividindo);
}

// Select voltou para um veículo comum (ou foi limpo): esquece a divisão e atualiza o resumo.
function limparDivisaoSeNaoDividindo(select) {
    if (select && select.value !== OPCAO_DIVIDIR && select.partesVeiculo) {
        select.partesVeiculo = null;
        select.dispatchEvent(new Event('change'));
    }
}

// Compara nomes sem acento e sem diferença de maiúsculas ("Combustivel" = "Combustível").
function normalizarNome(str) {
    return String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
}

// Sem conta pré-selecionada, para não lançar na conta errada sem perceber.
function preencherSelectContas(select) {
    if (!select) return;
    select.innerHTML = '<option value="">-- Selecione --</option>' +
        contasCache.map(c => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
}

function preencherSelectCentros(select) {
    if (!select) return;
    const base = '<option value="">-- Nenhum --</option>';
    select.innerHTML = base + centrosCustoCache.map(c =>
        `<option value="${c.id}">${escapeHtml(c.nome)} [${escapeHtml(TIPO_CENTRO_LABEL[c.tipo] || c.tipo)}]</option>`
    ).join('');
}

async function carregarDia(data) {
    try {
        movimentosDoDia = await apiFetch(`/movimentos?data=${data}`);
        renderKpis(movimentosDoDia);
        renderCardsContas(movimentosDoDia);
        renderTabelaMovimentos(movimentosDoDia);
        if (typeof renderFechamento === 'function') renderFechamento();
    } catch (err) {
        dialogoAviso('Erro ao carregar dados do dia: ' + err.message, 'erro');
    }
    await carregarPendencias(data);
}

function somar(lista) {
    return lista.reduce((acc, m) => acc + Number(m.valor || 0), 0);
}

function renderKpis(movimentos) {
    const efetivos = movimentos.filter(entraNoResultado);
    const entradas = efetivos.filter(m => m.tipo === 'entrada');
    const saidas = efetivos.filter(m => m.tipo === 'saida');
    const liquido = somar(entradas) - somar(saidas);

    document.getElementById('kpi-entradas').textContent = formatarMoeda(somar(entradas));
    document.getElementById('kpi-entradas-qtd').textContent = `${entradas.length} lançamento(s)`;
    document.getElementById('kpi-saidas').textContent = formatarMoeda(somar(saidas));
    const juros = saidas.reduce((acc, m) => acc + Number(m.valor_juros || 0), 0);
    document.getElementById('kpi-saidas-qtd').textContent =
        `${saidas.length} lançamento(s)${juros ? ` · juros ${formatarMoeda(juros)}` : ''}`;
    const elLiquido = document.getElementById('kpi-liquido');
    elLiquido.textContent = formatarMoeda(liquido);
    elLiquido.classList.toggle('text-red-700', liquido < 0);
    elLiquido.classList.toggle('text-gray-800', liquido >= 0);
}

// Pendência do card de KPI: títulos pagos no ERP que ainda não entraram. Fica fora do
// carregamento principal: se falhar, o dia abre do mesmo jeito.
async function carregarPendencias(data) {
    const [erp] = await Promise.allSettled([apiFetch(`/erp/titulos?modo=baixados&data=${data}`)]);

    const elErp = document.getElementById('kpi-pend-erp-valor');
    if (erp.status === 'fulfilled') {
        const titulos = erp.value;
        mostrarPendencia(elErp, titulos.length ? `${titulos.length} · ${formatarMoeda(somar(titulos))}` : 'nenhum', titulos.length > 0, 'text-blue-700');
    } else {
        mostrarPendencia(elErp, 'erro ao consultar', true, 'text-red-600');
    }
}

function mostrarPendencia(el, texto, destacar, cor) {
    el.textContent = texto;
    el.className = `font-bold whitespace-nowrap ${destacar ? cor : 'text-gray-400'}`;
}

// --- CONTAS (movimento do dia por conta) ---

// O valor é o líquido do dia (entradas - saídas), não o saldo da conta:
// saldo de verdade depende de saldo inicial/fechamento, que é a Fase C.
function renderCardsContas(movimentos) {
    const container = document.getElementById('cards-contas');
    container.innerHTML = contasCache.map(conta => {
        const movsConta = movimentos.filter(m => m.id_conta === conta.id && movimentoEfetivo(m));
        const entradas = somar(movsConta.filter(m => m.tipo === 'entrada'));
        const saidas = somar(movsConta.filter(m => m.tipo === 'saida'));
        const liquido = entradas - saidas;
        const semMovimento = movsConta.length === 0;
        return `
            <div class="bg-white rounded-lg border border-gray-200 shadow-sm px-3 py-1.5 min-w-[11rem] ${semMovimento ? 'opacity-60' : ''}">
                <p class="text-[10px] font-bold text-gray-500 uppercase tracking-wide truncate max-w-[14rem]" title="${escapeHtml(conta.nome)}">${escapeHtml(conta.nome)}</p>
                <p class="text-sm font-black ${liquido < 0 ? 'text-red-600' : 'text-gray-800'}">${formatarMoeda(liquido)}</p>
                <p class="text-[10px] whitespace-nowrap"><span class="text-green-700">↓ ${formatarMoeda(entradas)}</span> <span class="text-red-700 ml-1">↑ ${formatarMoeda(saidas)}</span></p>
            </div>`;
    }).join('') || '<p class="text-xs text-gray-400">Nenhuma conta cadastrada ainda. Use CADASTROS.</p>';
}

// --- TABELA DE MOVIMENTOS ---

let filtroTipoMovimentos = '';

function renderTabelaMovimentos(movimentos) {
    const dados = movimentos.map(m => ({
        ...m,
        classificacao: textoClassificacao(m),
        origem_label: ORIGEM_LABEL[m.origem] || m.origem,
        forma_label: FORMAS_PAGAMENTO_LABEL[m.forma_pagamento] || m.forma_pagamento || '-'
    }));

    if (tabelaMovimentos) {
        tabelaMovimentos.setData(dados).then(aplicarFiltrosMovimentos);
        return;
    }

    tabelaMovimentos = new Tabulator('#tabela-movimentos', {
        data: dados,
        layout: 'fitColumns',
        height: '100%',
        placeholder: 'Nenhum movimento lançado neste dia.',
        rowFormatter: row => {
            if (!movimentoEfetivo(row.getData())) row.getElement().style.opacity = '0.45';
        },
        columns: [
            {
                title: 'Tipo', field: 'tipo', width: 65,
                formatter: cell => cell.getValue() === 'entrada'
                    ? '<span class="text-green-600 font-bold">Entrada</span>' : '<span class="text-red-600 font-bold">Saída</span>'
            },
            {
                title: 'Valor', field: 'valor', width: 105, hozAlign: 'right',
                formatter: cell => {
                    const m = cell.getRow().getData();
                    return `<span class="font-bold ${m.tipo === 'entrada' ? 'text-green-700' : 'text-red-700'}">${formatarMoeda(cell.getValue())}</span>`;
                }
            },
            {
                title: 'Juros', field: 'valor_juros', width: 80, hozAlign: 'right',
                formatter: cell => Number(cell.getValue()) > 0 ? `<span class="text-amber-700 font-bold">${formatarMoeda(cell.getValue())}</span>` : '<span class="text-gray-300">-</span>'
            },
            { title: 'Descrição', field: 'descricao', widthGrow: 2.2, minWidth: 160, formatter: cell => escapeHtml(cell.getValue()) },
            { title: 'Conta', field: 'nome_conta', widthGrow: 1.2, minWidth: 110, formatter: cell => escapeHtml(cell.getValue()) },
            {
                title: 'Centro de Custo', field: 'nome_centro_custo', widthGrow: 1.1, minWidth: 100,
                formatter: cell => {
                    const m = cell.getRow().getData();
                    const base = escapeHtml(cell.getValue() || '-');
                    if ((m.veiculos_partes || []).length) return `${base} <span class="text-gray-400" title="Dividido entre veículos">· ${escapeHtml(textoPartesVeiculo(m.veiculos_partes))}</span>`;
                    return m.veiculo_placa ? `${base} <span class="text-gray-400">· ${escapeHtml(m.veiculo_placa)}</span>` : base;
                }
            },
            { title: 'Grupo / Tipo', field: 'classificacao', widthGrow: 1.3, minWidth: 110, formatter: cell => escapeHtml(cell.getValue()) },
            { title: 'Favorecido', field: 'favorecido', widthGrow: 1.2, minWidth: 90, formatter: cell => escapeHtml(cell.getValue() || '-') },
            { title: 'NF', field: 'numero_nf', width: 70, formatter: cell => escapeHtml(cell.getValue() || '-') },
            { title: 'Forma / Origem', field: 'forma_label', width: 100 },
            { title: 'Lançado por', field: 'origem_label', width: 105 },
            { title: 'Usuário', field: 'nome_usuario_lancamento', width: 95, formatter: cell => escapeHtml(cell.getValue()) },
            {
                title: 'Status', field: 'status', width: 90, headerSort: false,
                formatter: cell => {
                    const m = cell.getRow().getData();
                    if (m.id_movimento_estornado) return `<span class="text-gray-500 italic">Estorno de #${Number(m.id_movimento_estornado)}</span>`;
                    if (m.status === 'estornado') return '<span class="text-gray-500 italic">Estornado</span>';
                    return '<button class="text-red-600 hover:underline text-[11px] font-bold">Estornar</button>';
                },
                cellClick: (e, cell) => {
                    const m = cell.getRow().getData();
                    if (movimentoEfetivo(m)) estornarMovimento(m.id);
                }
            }
        ]
    });
    tabelaMovimentos.on('tableBuilt', aplicarFiltrosMovimentos);
}

const ORIGEM_LABEL = { manual: 'Manual', despesa_caixa: 'Despesa da loja', erp_apagar: 'Contas a Pagar', erp_receber: 'Apurado da loja' };

function aplicarFiltrosMovimentos() {
    document.querySelectorAll('.filtro-tipo').forEach(btn => {
        const ativo = btn.dataset.tipo === filtroTipoMovimentos;
        btn.classList.toggle('bg-gray-700', ativo);
        btn.classList.toggle('text-white', ativo);
        btn.classList.toggle('bg-white', !ativo);
        btn.classList.toggle('text-gray-600', !ativo);
    });
    if (!tabelaMovimentos) return;
    const termo = normalizarNome(document.getElementById('busca-movimentos').value);
    tabelaMovimentos.setFilter(m => {
        if (filtroTipoMovimentos && m.tipo !== filtroTipoMovimentos) return false;
        if (!termo) return true;
        return [m.descricao, m.favorecido, m.numero_nf, m.nome_conta, m.nome_centro_custo, m.classificacao]
            .some(v => normalizarNome(v).includes(termo));
    });
}

function mudarDia(dias) {
    const input = document.getElementById('filtro-data');
    const [ano, mes, dia] = input.value.split('-').map(Number);
    const d = new Date(ano, mes - 1, dia + dias);
    input.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    carregarDia(input.value);
}

async function estornarMovimento(id) {
    if (!await dialogoConfirmar('Isso cria um lançamento inverso e não pode ser desfeito.', { titulo: 'Estornar lançamento?', textoOk: 'Estornar', perigo: true })) return;
    try {
        await apiFetch(`/movimentos/${id}/estornar`, { method: 'POST' });
        await carregarDia(document.getElementById('filtro-data').value);
    } catch (err) {
        dialogoAviso('Erro ao estornar: ' + err.message, 'erro');
    }
}

// --- MODAIS ---

function setupModais() {
    document.getElementById('btn-nova-entrada').addEventListener('click', () => abrirModalLancamento('entrada'));
    document.getElementById('btn-nova-saida').addEventListener('click', () => abrirModalLancamento('saida'));
    document.getElementById('btn-fechar-modal-lancamento').addEventListener('click', fecharModalLancamento);
    document.getElementById('btn-cancelar-lancamento').addEventListener('click', fecharModalLancamento);
    document.getElementById('btn-salvar-lancamento').addEventListener('click', salvarLancamento);
    ['lanc-valor', 'lanc-juros'].forEach(id => document.getElementById(id).addEventListener('input', atualizarResumoJurosLancamento));

    document.getElementById('btn-apurado').addEventListener('click', abrirModalApurado);
    document.getElementById('btn-fechar-modal-apurado').addEventListener('click', () => fecharModal('modal-apurado'));
    document.getElementById('btn-cancelar-apurado').addEventListener('click', () => fecharModal('modal-apurado'));
    document.getElementById('btn-apurado-aplicar-conta').addEventListener('click', aplicarContaApurado);
    document.getElementById('btn-lancar-apurado').addEventListener('click', lancarApurado);

    document.getElementById('btn-exportar-pdf').addEventListener('click', exportarPDF);
    document.getElementById('btn-whatsapp').addEventListener('click', compartilharWhatsApp);

    document.getElementById('btn-gerenciar').addEventListener('click', abrirModalGerenciar);
    document.getElementById('btn-fechar-modal-gerenciar').addEventListener('click', () => fecharModal('modal-gerenciar'));
    document.getElementById('btn-add-conta').addEventListener('click', adicionarConta);
    document.getElementById('btn-add-centro').addEventListener('click', adicionarCentroCusto);
    document.getElementById('btn-add-grupo').addEventListener('click', adicionarGrupo);
    document.getElementById('btn-add-tipo').addEventListener('click', adicionarTipo);

    document.getElementById('btn-importar-erp').addEventListener('click', () => abrirModalImportar('baixados'));
    document.getElementById('kpi-pend-erp').addEventListener('click', () => abrirModalImportar('baixados'));
    document.getElementById('btn-fechar-modal-importar').addEventListener('click', () => fecharModal('modal-importar'));
    document.getElementById('btn-cancelar-importar').addEventListener('click', () => fecharModal('modal-importar'));
    document.querySelectorAll('.aba-importar').forEach(btn => {
        btn.addEventListener('click', () => carregarTitulosImportar(btn.dataset.modo));
    });
    document.getElementById('busca-importar').addEventListener('input', aplicarBuscaImportar);
    document.getElementById('imp-grupo-despesa').addEventListener('change', handleGrupoImportarChange);
    document.getElementById('btn-aplicar-conta-lote').addEventListener('click', aplicarContaLote);
    document.getElementById('btn-confirmar-importar').addEventListener('click', importarMarcados);
}

function abrirModal(id) {
    const modal = document.getElementById(id);
    modal.classList.remove('hidden');
    requestAnimationFrame(() => {
        modal.classList.remove('opacity-0');
        modal.querySelector('div').classList.remove('scale-95');
    });
}

function fecharModal(id) {
    const modal = document.getElementById(id);
    modal.classList.add('opacity-0');
    modal.querySelector('div').classList.add('scale-95');
    setTimeout(() => modal.classList.add('hidden'), 200);
}

// Entrada e Saída usam o mesmo modal, mas cada botão abre só os campos que fazem sentido:
// uma entrada (sangria, sobra...) não tem grupo de despesa, NF, veículo nem favorecido.
const MODOS_LANCAMENTO = {
    entrada: {
        titulo: 'Nova Entrada', icone: 'arrow-down-circle', corCabecalho: 'bg-green-50', corTitulo: 'text-green-900',
        corBotao: ['bg-green-600', 'hover:bg-green-700'], textoBotao: 'Salvar Entrada',
        labelConta: 'Conta onde entrou', labelCentro: 'Loja / Origem do valor', labelForma: 'Origem da Entrada', labelValor: 'Valor (R$)',
        opcoesForma: OPCOES_ENTRADA, placeholderDescricao: 'Ex: Sangria do caixa 2 da loja Santa Cruz'
    },
    saida: {
        titulo: 'Nova Saída', icone: 'arrow-up-circle', corCabecalho: 'bg-red-50', corTitulo: 'text-red-900',
        corBotao: ['bg-red-600', 'hover:bg-red-700'], textoBotao: 'Salvar Saída',
        labelConta: 'Conta de onde saiu', labelCentro: 'Centro de Custo', labelForma: 'Forma de Pagamento', labelValor: 'Valor total pago (R$)',
        opcoesForma: OPCOES_SAIDA, placeholderDescricao: 'Ex: Pagamento fornecedor X'
    }
};

function abrirModalLancamento(modo) {
    modoLancamento = modo;
    const cfg = MODOS_LANCAMENTO[modo];

    const cabecalho = document.getElementById('lanc-cabecalho');
    cabecalho.classList.remove('bg-green-50', 'bg-red-50');
    cabecalho.classList.add(cfg.corCabecalho);
    const titulo = document.getElementById('lanc-titulo');
    titulo.className = `text-lg font-bold flex items-center gap-2 ${cfg.corTitulo}`;
    titulo.innerHTML = `<i data-feather="${cfg.icone}" class="w-5 h-5"></i> ${cfg.titulo}`;
    const botao = document.getElementById('btn-salvar-lancamento');
    botao.classList.remove('bg-green-600', 'hover:bg-green-700', 'bg-red-600', 'hover:bg-red-700');
    botao.classList.add(...cfg.corBotao);
    document.getElementById('lanc-salvar-texto').textContent = cfg.textoBotao;

    document.getElementById('lanc-conta-label').textContent = cfg.labelConta;
    document.getElementById('lanc-centro-custo-label').textContent = cfg.labelCentro;
    document.getElementById('lanc-forma-pagamento-label').textContent = cfg.labelForma;
    document.getElementById('lanc-valor-label').textContent = cfg.labelValor;
    document.getElementById('lanc-forma-pagamento').innerHTML =
        Object.entries(cfg.opcoesForma).map(([valor, texto]) => `<option value="${valor}">${texto}</option>`).join('');
    document.getElementById('lanc-descricao').placeholder = cfg.placeholderDescricao;

    ['lanc-conta', 'lanc-centro-custo', 'lanc-valor', 'lanc-juros', 'lanc-descricao', 'lanc-favorecido', 'lanc-veiculo', 'lanc-litros', 'lanc-km',
        'lanc-numero-nf', 'lanc-data-despesa', 'lanc-grupo-despesa'].forEach(id => { document.getElementById(id).value = ''; });
    limparDivisaoSeNaoDividindo(document.getElementById('lanc-veiculo'));

    document.querySelectorAll('#modal-lancamento .campo-saida').forEach(el => el.classList.toggle('hidden', modo !== 'saida'));
    if (modo === 'saida') handleGrupoLancamentoChange();
    atualizarResumoJurosLancamento();

    if (typeof feather !== 'undefined') feather.replace();
    abrirModal('modal-lancamento');
}
function fecharModalLancamento() { fecharModal('modal-lancamento'); }

// Mostra quanto do total pago é o título e quanto é juros, para não haver dúvida se o juros soma ou não.
function atualizarResumoJurosLancamento() {
    const total = Number(document.getElementById('lanc-valor').value || 0);
    const juros = Number(document.getElementById('lanc-juros').value || 0);
    document.getElementById('lanc-juros-resumo').textContent = juros > 0
        ? `Título ${formatarMoeda(total - juros)} + juros ${formatarMoeda(juros)} = ${formatarMoeda(total)}`
        : 'Os juros já estão dentro do valor total pago.';
}

function atualizarVisibilidadeFilialCentro() {
    const ehLoja = document.getElementById('novo-centro-tipo').value === 'loja';
    document.getElementById('novo-centro-filial').classList.toggle('hidden', !ehLoja);
}

async function salvarLancamento() {
    const ehSaida = modoLancamento === 'saida';
    const valorCampo = id => document.getElementById(id).value.trim() || null;
    const payload = {
        tipo: modoLancamento,
        id_conta: Number(document.getElementById('lanc-conta').value),
        id_centro_custo: valorCampo('lanc-centro-custo'),
        data_movimento: document.getElementById('filtro-data').value,
        valor: Number(document.getElementById('lanc-valor').value),
        valor_juros: ehSaida ? Number(document.getElementById('lanc-juros').value || 0) : null,
        descricao: document.getElementById('lanc-descricao').value.trim(),
        forma_pagamento: document.getElementById('lanc-forma-pagamento').value,
        grupo_despesa: ehSaida ? valorCampo('lanc-grupo-despesa') : null,
        tipo_despesa: ehSaida ? valorCampo('lanc-tipo-despesa') : null,
        id_veiculo: ehSaida ? valorCampo('lanc-veiculo') : null,
        litros: ehSaida ? valorCampo('lanc-litros') : null,
        odometro: ehSaida ? valorCampo('lanc-km') : null,
        veiculos_partes: ehSaida ? partesDoSelect(document.getElementById('lanc-veiculo')) : [],
        numero_nf: ehSaida ? valorCampo('lanc-numero-nf') : null,
        data_despesa: ehSaida ? valorCampo('lanc-data-despesa') : null,
        favorecido: ehSaida ? valorCampo('lanc-favorecido') : null
    };

    if (!payload.id_conta || !payload.valor || !payload.descricao) {
        return dialogoAviso('Preencha conta, valor e descrição.');
    }
    if (ehSaida && !payload.grupo_despesa) {
        return dialogoAviso('Selecione o grupo de despesa.');
    }
    if (payload.veiculos_partes.length) {
        // Dividido: o veículo e os litros/KM vão em cada parte.
        payload.id_veiculo = payload.litros = payload.odometro = null;
    } else if (payload.id_veiculo === OPCAO_DIVIDIR) {
        return dialogoAviso('Divida o valor entre os veículos (ou escolha um veículo só).');
    }
    if (ehSaida && grupoPedeVeiculo(payload.grupo_despesa) && payload.id_veiculo === null && !payload.veiculos_partes.length) {
        return dialogoAviso(`${payload.grupo_despesa}: selecione o veículo (ou "Sem veículo").`);
    }
    if (ehSaida && payload.valor_juros && payload.valor_juros >= payload.valor) {
        return dialogoAviso('Os juros precisam ser menores que o valor total pago.');
    }

    try {
        await apiFetch('/movimentos', { method: 'POST', body: JSON.stringify(payload) });
        fecharModalLancamento();
        await carregarDia(document.getElementById('filtro-data').value);
    } catch (err) {
        dialogoAviso('Erro ao salvar lançamento: ' + err.message, 'erro');
    }
}

// --- APURADO DAS LOJAS (ERP Contas a Receber) ---

let tabelaApurado = null;
let tabelaApuradoPronta = null;

function abrirModalApurado() {
    document.getElementById('dia-apurado').textContent = formatarDataBR(document.getElementById('filtro-data').value);
    preencherSelectContas(document.getElementById('apurado-conta-lote'));
    abrirModal('modal-apurado');
    // A tabela só pode ser montada com o modal visível, senão o Tabulator calcula altura zero.
    requestAnimationFrame(carregarApurado);
}

async function carregarApurado() {
    const dataRef = document.getElementById('filtro-data').value;
    await montarTabelaApurado();
    tabelaApurado.setData([]);
    tabelaApurado.alert('Buscando o apurado no ERP...');
    try {
        const linhas = await apiFetch(`/apurado?data=${dataRef}`);
        tabelaApurado.clearAlert();
        tabelaApurado.setData(linhas.map(l => ({
            ...l,
            marcado: false,
            valor: l.valor_erp,
            taxa: 0,
            id_conta: l.id_conta_sugerida,
            id_centro_custo: l.id_centro_sugerido
        })));
    } catch (err) {
        tabelaApurado.clearAlert();
        dialogoAviso('Erro ao buscar o apurado: ' + err.message, 'erro');
    }
    atualizarResumoApurado();
}

// Aceita a taxa em reais ("12,50") ou em percentual do valor ("3,5%").
function interpretarTaxa(texto, valor) {
    let s = String(texto ?? '').trim().replace(/\s|R\$/g, '');
    if (!s) return 0;
    const percentual = s.endsWith('%');
    s = s.replace('%', '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const numero = Number(s);
    if (!Number.isFinite(numero) || numero < 0) return 0;
    const taxa = percentual ? Number(valor || 0) * numero / 100 : numero;
    return Math.round(taxa * 100) / 100;
}

function linhaApuradoLancada(l) {
    return !!l.id_movimento;
}

function montarTabelaApurado() {
    if (tabelaApuradoPronta) return tabelaApuradoPronta;
    const opcoesConta = () => contasCache.map(c => ({ label: c.nome, value: c.id }));
    const editavel = cell => !linhaApuradoLancada(cell.getRow().getData());

    tabelaApurado = new Tabulator('#tabela-apurado', {
        data: [],
        layout: 'fitColumns',
        height: '100%',
        index: 'chave',
        groupBy: 'loja',
        groupHeader: (loja, qtd, linhas) => {
            const total = linhas.reduce((acc, l) => acc + Number(l.valor_erp || 0), 0);
            return `${escapeHtml(loja)} <span class="text-gray-500 font-normal ml-2">ERP: ${formatarMoeda(total)}</span>`;
        },
        placeholder: 'Nenhum recebimento no ERP neste dia.',
        rowFormatter: row => {
            if (linhaApuradoLancada(row.getData())) row.getElement().style.background = '#f0fdf4';
        },
        columns: [
            {
                title: '', field: 'marcado', width: 40, hozAlign: 'center', headerSort: false,
                titleFormatter: () => '<input type="checkbox" id="apurado-marcar-todos" title="Marcar todas as linhas a lançar">',
                formatter: cell => linhaApuradoLancada(cell.getRow().getData())
                    ? '<i class="text-emerald-600 font-bold">✓</i>'
                    : `<input type="checkbox" ${cell.getValue() ? 'checked' : ''}>`,
                cellClick: (e, cell) => {
                    if (linhaApuradoLancada(cell.getRow().getData())) return;
                    cell.getRow().update({ marcado: !cell.getValue() });
                    atualizarResumoApurado();
                },
                headerClick: () => {
                    const linhas = tabelaApurado.getRows().filter(l => !linhaApuradoLancada(l.getData()));
                    const marcar = !linhas.every(l => l.getData().marcado);
                    linhas.forEach(l => l.update({ marcado: marcar }));
                    atualizarResumoApurado();
                }
            },
            { title: 'Modalidade', field: 'nome_modalidade', widthGrow: 1.4, minWidth: 150, headerSort: false },
            { title: 'Qtd', field: 'qtd', width: 55, hozAlign: 'right', headerSort: false },
            { title: 'Valor ERP', field: 'valor_erp', width: 110, hozAlign: 'right', headerSort: false, formatter: cell => formatarMoeda(cell.getValue()) },
            {
                title: 'Valor a lançar', field: 'valor', width: 120, hozAlign: 'right', headerSort: false,
                editor: 'number', editorParams: { min: 0, step: 0.01 }, editable: editavel,
                formatter: cell => {
                    const l = cell.getRow().getData();
                    if (linhaApuradoLancada(l)) return formatarMoeda(l.valor_lancado);
                    const difere = Math.abs(Number(cell.getValue() || 0) - Number(l.valor_erp || 0)) >= 0.01;
                    return `<span class="font-bold ${difere ? 'text-amber-700' : ''}" ${difere ? 'title="Diferente do ERP"' : ''}>${formatarMoeda(cell.getValue())}</span>`;
                }
            },
            {
                title: 'Taxa', field: 'taxa', width: 110, hozAlign: 'right', headerSort: false,
                editor: 'input', editable: cell => editavel(cell) && cell.getRow().getData().aceita_taxa,
                mutatorEdit: (valor, dados) => interpretarTaxa(valor, dados.valor),
                formatter: cell => {
                    const l = cell.getRow().getData();
                    if (linhaApuradoLancada(l)) return l.taxa_lancada ? formatarMoeda(l.taxa_lancada) : '-';
                    if (!l.aceita_taxa) return '<span class="text-gray-300">—</span>';
                    const taxa = Number(cell.getValue() || 0);
                    if (!taxa) return '<span class="text-gray-400">digitar ▾</span>';
                    const pct = Number(l.valor) > 0 ? (taxa / Number(l.valor) * 100).toFixed(2).replace('.', ',') : '0';
                    return `<span class="text-red-700">${formatarMoeda(taxa)}</span> <span class="text-gray-400 text-[10px]">${pct}%</span>`;
                }
            },
            {
                title: 'Líquido', field: 'liquido', width: 115, hozAlign: 'right', headerSort: false,
                formatter: cell => {
                    const l = cell.getRow().getData();
                    const liquido = linhaApuradoLancada(l)
                        ? Number(l.valor_lancado || 0) - Number(l.taxa_lancada || 0)
                        : Number(l.valor || 0) - Number(l.taxa || 0);
                    return `<span class="font-bold text-green-700">${formatarMoeda(liquido)}</span>`;
                }
            },
            {
                title: 'Conta', field: 'id_conta', widthGrow: 1.5, minWidth: 170, headerSort: false,
                editor: 'list', editorParams: () => ({ values: opcoesConta() }), editable: editavel,
                formatter: cell => {
                    const l = cell.getRow().getData();
                    if (linhaApuradoLancada(l)) return escapeHtml(l.conta_lancada);
                    const conta = contasCache.find(c => c.id === cell.getValue());
                    return conta ? escapeHtml(conta.nome) : '<span class="text-red-500 font-bold">Escolher ▾</span>';
                }
            },
            {
                title: 'Situação', field: 'id_movimento', width: 140, headerSort: false,
                formatter: cell => linhaApuradoLancada(cell.getRow().getData())
                    ? '<span class="text-emerald-700 font-bold">Lançado</span> <button class="text-red-600 hover:underline text-[11px] font-bold ml-1">Desfazer</button>'
                    : '<span class="text-gray-500">A lançar</span>',
                cellClick: (e, cell) => {
                    const l = cell.getRow().getData();
                    if (linhaApuradoLancada(l) && e.target.tagName === 'BUTTON') desfazerApurado(l);
                }
            }
        ]
    });
    tabelaApurado.on('cellEdited', cell => {
        // Valor ou taxa mudou: redesenha a linha para atualizar o % e o líquido.
        if (cell.getField() === 'valor' || cell.getField() === 'taxa') cell.getRow().reformat();
        atualizarResumoApurado();
    });
    tabelaApuradoPronta = new Promise(resolve => tabelaApurado.on('tableBuilt', resolve));
    return tabelaApuradoPronta;
}

function linhasApuradoMarcadas() {
    return tabelaApurado ? tabelaApurado.getData().filter(l => l.marcado && !linhaApuradoLancada(l)) : [];
}

function atualizarResumoApurado() {
    const dados = tabelaApurado ? tabelaApurado.getData() : [];
    const marcadas = linhasApuradoMarcadas();
    const bruto = marcadas.reduce((acc, l) => acc + Number(l.valor || 0), 0);
    const taxas = marcadas.reduce((acc, l) => acc + Number(l.taxa || 0), 0);
    const lancadas = dados.filter(linhaApuradoLancada).length;
    document.getElementById('resumo-apurado').textContent =
        `${dados.length} linha(s) · ${lancadas} já lançada(s) · ${marcadas.length} marcada(s): ` +
        `bruto ${formatarMoeda(bruto)} − taxas ${formatarMoeda(taxas)} = líquido ${formatarMoeda(bruto - taxas)}`;
    const todos = document.getElementById('apurado-marcar-todos');
    const pendentes = dados.filter(l => !linhaApuradoLancada(l));
    if (todos) todos.checked = pendentes.length > 0 && pendentes.every(l => l.marcado);
}

function aplicarContaApurado() {
    const idConta = Number(document.getElementById('apurado-conta-lote').value);
    if (!idConta) return dialogoAviso('Escolha a conta.');
    const marcadas = tabelaApurado.getRows().filter(l => l.getData().marcado && !linhaApuradoLancada(l.getData()));
    if (!marcadas.length) return dialogoAviso('Marque as linhas que vão para essa conta.');
    marcadas.forEach(l => l.update({ id_conta: idConta }));
}

async function lancarApurado() {
    const marcadas = linhasApuradoMarcadas();
    if (!marcadas.length) return dialogoAviso('Marque ao menos uma linha.');
    const semConta = marcadas.filter(l => !l.id_conta);
    if (semConta.length) return dialogoAviso(`Escolha a conta de ${semConta.length} linha(s) marcada(s) (coluna Conta em vermelho).`);
    if (marcadas.some(l => !(Number(l.valor) > 0))) return dialogoAviso('Há linha marcada com valor zerado.');
    const taxaInvalida = marcadas.find(l => Number(l.taxa || 0) >= Number(l.valor));
    if (taxaInvalida) return dialogoAviso(`${taxaInvalida.loja} · ${taxaInvalida.nome_modalidade}: a taxa precisa ser menor que o valor.`);

    const dataRef = document.getElementById('filtro-data').value;
    const bruto = marcadas.reduce((acc, l) => acc + Number(l.valor), 0);
    const taxas = marcadas.reduce((acc, l) => acc + Number(l.taxa || 0), 0);
    const semTaxa = marcadas.filter(l => l.aceita_taxa && !Number(l.taxa)).length;
    let mensagem = `${marcadas.length} linha(s) entram no dia ${formatarDataBR(dataRef)}: entradas de ${formatarMoeda(bruto)}`;
    mensagem += taxas ? ` e saídas de taxa de ${formatarMoeda(taxas)}.` : '.';
    if (semTaxa) mensagem += `\n${semTaxa} linha(s) de cartão/Pix estão sem taxa.`;
    if (!await dialogoConfirmar(mensagem, { titulo: 'Lançar apurado?', textoOk: 'Lançar' })) return;

    const payload = {
        data_movimento: dataRef,
        itens: marcadas.map(l => ({
            cod_filial: l.cod_filial, modalidade: l.modalidade, valor: Number(l.valor), taxa: Number(l.taxa || 0),
            id_conta: l.id_conta, id_centro_custo: l.id_centro_custo || null
        }))
    };

    const botao = document.getElementById('btn-lancar-apurado');
    botao.disabled = true;
    try {
        const resultado = await apiFetch('/apurado/lancar', { method: 'POST', body: JSON.stringify(payload) });
        let msg = resultado.message;
        if (resultado.ja_lancados.length) msg += `\nJá estavam lançadas e foram ignoradas: ${resultado.ja_lancados.join(', ')}.`;
        dialogoAviso(msg, 'sucesso', 'Apurado lançado');
        await carregarApurado();
        await carregarDia(dataRef);
    } catch (err) {
        dialogoAviso('Erro ao lançar o apurado: ' + err.message, 'erro');
    } finally {
        botao.disabled = false;
    }
}

async function desfazerApurado(l) {
    const taxa = l.taxa_lancada ? ` e a taxa de ${formatarMoeda(l.taxa_lancada)}` : '';
    const ok = await dialogoConfirmar(
        `A entrada de ${formatarMoeda(l.valor_lancado)} (${l.loja} · ${l.nome_modalidade})${taxa} ${taxa ? 'saem' : 'sai'} da tesouraria por estorno e a linha volta a ficar a lançar.`,
        { titulo: 'Desfazer lançamento?', textoOk: 'Desfazer', perigo: true }
    );
    if (!ok) return;
    try {
        await apiFetch(`/movimentos/${l.id_movimento}/estornar`, { method: 'POST' });
        await carregarApurado();
        await carregarDia(document.getElementById('filtro-data').value);
    } catch (err) {
        dialogoAviso('Erro ao desfazer: ' + err.message, 'erro');
    }
}

// --- IMPORTAR DO CONTAS A PAGAR ---

function formatarDataBR(iso) {
    if (!iso) return '-';
    const [ano, mes, dia] = iso.split('-');
    return `${dia}/${mes}/${ano}`;
}

function abrirModalImportar(modo) {
    const dataRef = document.getElementById('filtro-data').value;
    document.getElementById('dia-importar').textContent = formatarDataBR(dataRef);
    document.getElementById('busca-importar').value = '';

    preencherSelectGrupos(document.getElementById('imp-grupo-despesa'));
    handleGrupoImportarChange();
    document.getElementById('imp-veiculo').innerHTML = document.getElementById('lanc-veiculo').innerHTML;
    document.getElementById('imp-forma-pagamento').innerHTML =
        Object.entries(OPCOES_SAIDA).map(([valor, texto]) => `<option value="${valor}" ${valor === 'boleto' ? 'selected' : ''}>${texto}</option>`).join('');
    preencherSelectContas(document.getElementById('imp-conta-lote'));

    abrirModal('modal-importar');
    // A tabela só pode ser montada com o modal visível, senão o Tabulator calcula altura zero.
    requestAnimationFrame(() => carregarTitulosImportar(modo));
}

function handleGrupoImportarChange() {
    const nomeGrupo = document.getElementById('imp-grupo-despesa').value;
    preencherSelectTipos(document.getElementById('imp-tipo-despesa'), nomeGrupo);
    const grupo = classificacaoCache.find(g => g.nome === nomeGrupo);
    const precisaVeiculo = !!(grupo && grupo.exige_veiculo);
    document.getElementById('imp-veiculo-wrap').classList.toggle('hidden', !precisaVeiculo);
    if (!precisaVeiculo) document.getElementById('imp-veiculo').value = '';
}

async function carregarTitulosImportar(modo) {
    modoImportar = modo;
    document.querySelectorAll('.aba-importar').forEach(btn => {
        const ativa = btn.dataset.modo === modo;
        btn.classList.toggle('bg-blue-600', ativa);
        btn.classList.toggle('text-white', ativa);
        btn.classList.toggle('border-blue-600', ativa);
        btn.classList.toggle('bg-white', !ativa);
        btn.classList.toggle('text-gray-600', !ativa);
    });

    const dataRef = document.getElementById('filtro-data').value;
    await montarTabelaImportar();
    tabelaImportar.setData([]);
    tabelaImportar.alert('Buscando títulos no Contas a Pagar...');
    try {
        const titulos = await apiFetch(`/erp/titulos?modo=${modo}&data=${dataRef}`);
        titulosImportar = titulos.map(t => ({
            ...t,
            marcado: false,
            id_conta: t.id_conta_sugerida,
            id_centro_custo: t.id_centro_sugerido || '',
            // Título em aberto: o juros digitado soma ao valor do título. Pago: o ERP já traz o total com juros.
            valor_titulo: t.pago ? null : t.valor
        }));
        tabelaImportar.clearAlert();
        tabelaImportar.setData(titulosImportar);
        aplicarBuscaImportar();
    } catch (err) {
        tabelaImportar.clearAlert();
        dialogoAviso('Erro ao buscar títulos: ' + err.message, 'erro');
    }
    atualizarResumoImportar();
}

// O Tabulator só aceita dados depois do evento tableBuilt; a promessa é reaproveitada nas próximas aberturas.
let tabelaImportarPronta = null;
function montarTabelaImportar() {
    if (tabelaImportarPronta) return tabelaImportarPronta;
    const opcoesConta = () => contasCache.map(c => ({ label: c.nome, value: c.id }));
    const opcoesCentro = () => [{ label: '-- Nenhum --', value: '' }, ...centrosCustoCache.map(c => ({ label: c.nome, value: c.id }))];

    tabelaImportar = new Tabulator('#tabela-importar', {
        data: [],
        layout: 'fitColumns',
        height: '100%',
        index: 'ap_regist',
        placeholder: 'Nenhum título pendente nesta aba.',
        columns: [
            {
                title: '', field: 'marcado', width: 40, hozAlign: 'center', headerSort: false,
                titleFormatter: () => '<input type="checkbox" id="imp-marcar-todos" title="Marcar todos os da lista">',
                formatter: cell => `<input type="checkbox" ${cell.getValue() ? 'checked' : ''}>`,
                cellClick: (e, cell) => {
                    cell.getRow().update({ marcado: !cell.getValue() });
                    atualizarResumoImportar();
                },
                headerClick: () => {
                    const linhas = tabelaImportar.getRows('active');
                    const marcar = !linhas.every(l => l.getData().marcado);
                    linhas.forEach(l => l.update({ marcado: marcar }));
                    atualizarResumoImportar();
                }
            },
            { title: 'Vencimento', field: 'vencimento', width: 95, formatter: cell => formatarDataBR(cell.getValue()) },
            { title: 'Fornecedor', field: 'fornecedor', widthGrow: 2, minWidth: 160, formatter: cell => escapeHtml(cell.getValue()) },
            { title: 'NF', field: 'nf', width: 85, formatter: cell => escapeHtml(cell.getValue() || '-') },
            { title: 'Filial', field: 'filial', width: 65 },
            { title: 'Indicação', field: 'indicacao', widthGrow: 1.4, minWidth: 135, formatter: cell => escapeHtml(cell.getValue() || '-') },
            {
                title: 'Pago pelo ERP em', field: 'chave_pagamento', widthGrow: 1.3, minWidth: 140,
                formatter: cell => escapeHtml(cell.getValue() || (cell.getRow().getData().pago ? '-' : 'Em aberto'))
            },
            {
                title: 'Conta', field: 'id_conta', widthGrow: 1.5, minWidth: 170, editor: 'list',
                editorParams: () => ({ values: opcoesConta() }),
                formatter: cell => {
                    const conta = contasCache.find(c => c.id === cell.getValue());
                    return conta ? escapeHtml(conta.nome) : '<span class="text-red-500 font-bold">Escolher ▾</span>';
                }
            },
            {
                title: 'Centro de Custo', field: 'id_centro_custo', widthGrow: 1.3, minWidth: 130, editor: 'list',
                editorParams: () => ({ values: opcoesCentro() }),
                formatter: cell => {
                    const centro = centrosCustoCache.find(c => c.id === cell.getValue());
                    return centro ? escapeHtml(centro.nome) : '<span class="text-gray-400">-- ▾</span>';
                }
            },
            {
                title: 'Juros', field: 'juros', width: 90, hozAlign: 'right', editor: 'number',
                editorParams: { min: 0, step: 0.01 },
                formatter: cell => Number(cell.getValue()) > 0
                    ? `<span class="text-amber-700 font-bold">${formatarMoeda(cell.getValue())}</span>`
                    : '<span class="text-gray-400">- ▾</span>'
            },
            {
                title: 'Total pago', field: 'valor', width: 110, hozAlign: 'right', editor: 'number',
                editorParams: { min: 0.01, step: 0.01 },
                formatter: cell => formatarMoeda(cell.getValue())
            }
        ]
    });
    tabelaImportar.on('cellEdited', cell => {
        const t = cell.getRow().getData();
        if (cell.getField() === 'juros' && t.valor_titulo != null) {
            cell.getRow().update({ valor: Math.round((Number(t.valor_titulo) + Number(t.juros || 0)) * 100) / 100 });
        }
        atualizarResumoImportar();
    });
    tabelaImportar.on('dataFiltered', () => setTimeout(atualizarResumoImportar));
    tabelaImportarPronta = new Promise(resolve => tabelaImportar.on('tableBuilt', resolve));
    return tabelaImportarPronta;
}

function aplicarBuscaImportar() {
    if (!tabelaImportar) return;
    const termo = normalizarNome(document.getElementById('busca-importar').value);
    if (!termo) {
        tabelaImportar.clearFilter();
        return;
    }
    tabelaImportar.setFilter(t => [t.fornecedor, t.nf, t.controle].some(v => normalizarNome(v).includes(termo)));
}

function titulosMarcados() {
    return tabelaImportar ? tabelaImportar.getData().filter(t => t.marcado) : [];
}

function atualizarResumoImportar() {
    const marcados = titulosMarcados();
    const total = marcados.reduce((acc, t) => acc + Number(t.valor || 0), 0);
    const juros = marcados.reduce((acc, t) => acc + Number(t.juros || 0), 0);
    const linhas = tabelaImportar ? tabelaImportar.getRows('active') : [];
    document.getElementById('resumo-importar').textContent =
        `${linhas.length} título(s) na lista · ${marcados.length} marcado(s) · ${formatarMoeda(total)}` +
        (juros ? ` (juros ${formatarMoeda(juros)})` : '');
    const todos = document.getElementById('imp-marcar-todos');
    if (todos) todos.checked = linhas.length > 0 && linhas.every(l => l.getData().marcado);
}

function aplicarContaLote() {
    const idConta = Number(document.getElementById('imp-conta-lote').value);
    if (!idConta) return dialogoAviso('Escolha a conta.');
    const marcados = tabelaImportar.getRows().filter(l => l.getData().marcado);
    if (!marcados.length) return dialogoAviso('Marque os títulos que vão para essa conta.');
    marcados.forEach(l => l.update({ id_conta: idConta }));
}

async function importarMarcados() {
    const marcados = titulosMarcados();
    if (!marcados.length) return dialogoAviso('Marque ao menos um título.');
    const semConta = marcados.filter(t => !t.id_conta);
    if (semConta.length) {
        return dialogoAviso(`Escolha a conta de ${semConta.length} título(s) marcado(s) (coluna Conta em vermelho).`);
    }
    if (marcados.some(t => !(Number(t.valor) > 0))) return dialogoAviso('Há título marcado com valor zerado.');
    const jurosAlto = marcados.find(t => Number(t.juros) > 0 && Number(t.juros) >= Number(t.valor));
    if (jurosAlto) return dialogoAviso(`${jurosAlto.fornecedor}: os juros precisam ser menores que o total pago.`);

    const grupo = document.getElementById('imp-grupo-despesa').value;
    if (!grupo) return dialogoAviso('Selecione o grupo de despesa.');

    const dataRef = document.getElementById('filtro-data').value;
    const total = marcados.reduce((acc, t) => acc + Number(t.valor), 0);
    if (!await dialogoConfirmar(`${marcados.length} título(s), total ${formatarMoeda(total)}, entram como saída no dia ${formatarDataBR(dataRef)}.`, { titulo: 'Importar títulos?', textoOk: 'Importar' })) return;

    const payload = {
        data_movimento: dataRef,
        grupo_despesa: grupo,
        tipo_despesa: document.getElementById('imp-tipo-despesa').value || null,
        id_veiculo: document.getElementById('imp-veiculo').value || null,
        forma_pagamento: document.getElementById('imp-forma-pagamento').value,
        itens: marcados.map(t => ({
            ap_regist: t.ap_regist, id_conta: t.id_conta, id_centro_custo: t.id_centro_custo || null,
            valor: Number(t.valor), juros: Number(t.juros || 0)
        }))
    };

    const botao = document.getElementById('btn-confirmar-importar');
    botao.disabled = true;
    try {
        const resultado = await apiFetch('/erp/importar', { method: 'POST', body: JSON.stringify(payload) });
        let msg = resultado.message;
        if (resultado.ja_importados.length) msg += `\n${resultado.ja_importados.length} já estavam na tesouraria e foram ignorados.`;
        dialogoAviso(msg, 'sucesso', 'Importação concluída');
        await carregarTitulosImportar(modoImportar);
        await carregarDia(dataRef);
    } catch (err) {
        dialogoAviso('Erro ao importar: ' + err.message, 'erro');
    } finally {
        botao.disabled = false;
    }
}

// --- GERENCIAR CONTAS E CENTROS DE CUSTO ---

async function abrirModalGerenciar() {
    abrirModal('modal-gerenciar');
    await Promise.all([renderListaGerenciarContas(), renderListaGerenciarCentros(), renderListaGerenciarGrupos()]);
    if (typeof feather !== 'undefined') feather.replace();
}

async function renderListaGerenciarContas() {
    const container = document.getElementById('lista-gerenciar-contas');
    try {
        const [todasContas, vinculosErp] = await Promise.all([apiFetch('/contas?todos=1'), apiFetch('/contas-erp')]);
        container.innerHTML = todasContas.map(c => `
            <div class="border border-gray-200 rounded px-2 py-1.5 text-xs ${c.ativo ? '' : 'opacity-50'}">
                <div class="flex items-center justify-between">
                    <span class="font-medium text-gray-700 truncate" title="${escapeHtml(c.nome)}">${escapeHtml(c.nome)}</span>
                    <div class="flex items-center gap-2 shrink-0">
                        <button class="text-indigo-600 hover:underline" data-acao="renomear-conta" data-id="${c.id}" data-nome="${escapeHtml(c.nome)}">Renomear</button>
                        <button class="${c.ativo ? 'text-red-600' : 'text-green-600'} hover:underline" data-acao="toggle-conta" data-id="${c.id}" data-ativo="${c.ativo}">${c.ativo ? 'Desativar' : 'Reativar'}</button>
                    </div>
                </div>
                ${vinculosErp.filter(v => v.id_conta === c.id).map(v => `
                    <div class="flex items-center justify-between pl-3 mt-0.5 text-gray-500" title="Pagamentos do ERP com esta conta já vêm com ela sugerida na importação">
                        <span class="truncate">ERP: ${escapeHtml(v.chave)}</span>
                        <button class="text-red-500 hover:underline shrink-0" data-acao="remover-vinculo-erp" data-chave="${escapeHtml(v.chave)}">Desvincular</button>
                    </div>`).join('')}
            </div>`).join('') || '<p class="text-xs text-gray-400">Nenhuma conta cadastrada.</p>';

        container.querySelectorAll('[data-acao="remover-vinculo-erp"]').forEach(btn => {
            btn.addEventListener('click', () => removerVinculoErp(btn.dataset.chave));
        });

        container.querySelectorAll('[data-acao="renomear-conta"]').forEach(btn => {
            btn.addEventListener('click', () => renomearConta(btn.dataset.id, btn.dataset.nome));
        });
        container.querySelectorAll('[data-acao="toggle-conta"]').forEach(btn => {
            btn.addEventListener('click', () => alternarAtivoConta(btn.dataset.id, btn.dataset.ativo === '1' || btn.dataset.ativo === 'true'));
        });

        contasCache = todasContas.filter(c => c.ativo);
        preencherSelectContas(document.getElementById('lanc-conta'));
    } catch (err) {
        container.innerHTML = `<p class="text-xs text-red-500">Erro ao carregar contas: ${escapeHtml(err.message)}</p>`;
    }
}

async function renderListaGerenciarCentros() {
    const container = document.getElementById('lista-gerenciar-centros');
    try {
        const todosCentros = await apiFetch('/centros-custo?todos=1');
        container.innerHTML = todosCentros.map(c => `
            <div class="flex items-center justify-between border border-gray-200 rounded px-2 py-1.5 text-xs ${c.ativo ? '' : 'opacity-50'}">
                <span class="font-medium text-gray-700 truncate">${escapeHtml(c.nome)} <span class="text-gray-400">[${TIPO_CENTRO_LABEL[c.tipo] || c.tipo}${c.nome_filial ? ' · ' + escapeHtml(c.nome_filial) : ''}]</span></span>
                <div class="flex items-center gap-2 shrink-0">
                    <button class="text-indigo-600 hover:underline" data-acao="renomear-centro" data-id="${c.id}" data-nome="${escapeHtml(c.nome)}">Renomear</button>
                    <button class="${c.ativo ? 'text-red-600' : 'text-green-600'} hover:underline" data-acao="toggle-centro" data-id="${c.id}" data-ativo="${c.ativo}">${c.ativo ? 'Desativar' : 'Reativar'}</button>
                </div>
            </div>`).join('') || '<p class="text-xs text-gray-400">Nenhum centro de custo cadastrado.</p>';

        container.querySelectorAll('[data-acao="renomear-centro"]').forEach(btn => {
            btn.addEventListener('click', () => renomearCentro(btn.dataset.id, btn.dataset.nome));
        });
        container.querySelectorAll('[data-acao="toggle-centro"]').forEach(btn => {
            btn.addEventListener('click', () => alternarAtivoCentro(btn.dataset.id, btn.dataset.ativo === '1' || btn.dataset.ativo === 'true'));
        });

        centrosCustoCache = todosCentros.filter(c => c.ativo);
        preencherSelectCentros(document.getElementById('lanc-centro-custo'));
    } catch (err) {
        container.innerHTML = `<p class="text-xs text-red-500">Erro ao carregar centros de custo: ${escapeHtml(err.message)}</p>`;
    }
}

async function adicionarConta() {
    const nome = document.getElementById('nova-conta-nome').value.trim();
    const tipo = document.getElementById('nova-conta-tipo').value;
    if (!nome) return dialogoAviso('Informe o nome da conta.');

    try {
        await apiFetch('/contas', { method: 'POST', body: JSON.stringify({ nome, tipo }) });
        document.getElementById('nova-conta-nome').value = '';
        await renderListaGerenciarContas();
    } catch (err) {
        dialogoAviso('Erro ao adicionar conta: ' + err.message, 'erro');
    }
}

async function renomearConta(id, nomeAtual) {
    const novoNome = await dialogoTexto('Novo nome da conta', nomeAtual);
    if (!novoNome || novoNome.trim() === '' || novoNome === nomeAtual) return;
    try {
        await apiFetch(`/contas/${id}`, { method: 'PUT', body: JSON.stringify({ nome: novoNome.trim() }) });
        await renderListaGerenciarContas();
    } catch (err) {
        dialogoAviso('Erro ao renomear conta: ' + err.message, 'erro');
    }
}

async function alternarAtivoConta(id, ativoAtual) {
    try {
        await apiFetch(`/contas/${id}`, { method: 'PUT', body: JSON.stringify({ ativo: ativoAtual ? 0 : 1 }) });
        await renderListaGerenciarContas();
    } catch (err) {
        dialogoAviso('Erro ao atualizar conta: ' + err.message, 'erro');
    }
}

async function removerVinculoErp(chave) {
    if (!await dialogoConfirmar(`"${chave}" deixa de sugerir esta conta. Na próxima importação você escolhe a conta de novo.`, { titulo: 'Desvincular conta do ERP?', textoOk: 'Desvincular', perigo: true })) return;
    try {
        await apiFetch(`/contas-erp?chave=${encodeURIComponent(chave)}`, { method: 'DELETE' });
        await renderListaGerenciarContas();
    } catch (err) {
        dialogoAviso('Erro ao desvincular: ' + err.message, 'erro');
    }
}

async function adicionarCentroCusto() {
    const nome = document.getElementById('novo-centro-nome').value.trim();
    const tipo = document.getElementById('novo-centro-tipo').value;
    const id_filial = tipo === 'loja' ? (document.getElementById('novo-centro-filial').value || null) : null;
    if (!nome) return dialogoAviso('Informe o nome do centro de custo.');

    try {
        await apiFetch('/centros-custo', { method: 'POST', body: JSON.stringify({ nome, tipo, id_filial }) });
        document.getElementById('novo-centro-nome').value = '';
        await renderListaGerenciarCentros();
    } catch (err) {
        dialogoAviso('Erro ao adicionar centro de custo: ' + err.message, 'erro');
    }
}

async function renomearCentro(id, nomeAtual) {
    const novoNome = await dialogoTexto('Novo nome do centro de custo', nomeAtual);
    if (!novoNome || novoNome.trim() === '' || novoNome === nomeAtual) return;
    try {
        await apiFetch(`/centros-custo/${id}`, { method: 'PUT', body: JSON.stringify({ nome: novoNome.trim() }) });
        await renderListaGerenciarCentros();
    } catch (err) {
        dialogoAviso('Erro ao renomear centro de custo: ' + err.message, 'erro');
    }
}

async function alternarAtivoCentro(id, ativoAtual) {
    try {
        await apiFetch(`/centros-custo/${id}`, { method: 'PUT', body: JSON.stringify({ ativo: ativoAtual ? 0 : 1 }) });
        await renderListaGerenciarCentros();
    } catch (err) {
        dialogoAviso('Erro ao atualizar centro de custo: ' + err.message, 'erro');
    }
}

async function renderListaGerenciarGrupos() {
    const container = document.getElementById('lista-gerenciar-grupos');
    try {
        const todosGrupos = await apiFetch('/classificacao?todos=1');
        container.innerHTML = todosGrupos.map(g => `
            <div class="border border-gray-200 rounded px-2 py-1.5 text-xs ${g.ativo ? '' : 'opacity-50'}">
                <div class="flex items-center justify-between">
                    <span class="font-bold text-gray-700 truncate" title="${escapeHtml(g.nome)}">${escapeHtml(g.nome)}</span>
                    <div class="flex items-center gap-2 shrink-0">
                        <label class="flex items-center gap-1 text-gray-600 cursor-pointer" title="Pede o veículo no lançamento">
                            <input type="checkbox" data-acao="veiculo-grupo" data-id="${g.id}" data-valor="${g.exige_veiculo ? 1 : 0}" ${g.exige_veiculo ? 'checked' : ''}> veículo
                        </label>
                        <button class="text-indigo-600 hover:underline" data-acao="renomear-grupo" data-id="${g.id}" data-nome="${escapeHtml(g.nome)}">Renomear</button>
                        <button class="${g.ativo ? 'text-red-600' : 'text-green-600'} hover:underline" data-acao="toggle-grupo" data-id="${g.id}" data-valor="${g.ativo ? 1 : 0}">${g.ativo ? 'Desativar' : 'Reativar'}</button>
                    </div>
                </div>
                <div class="mt-1 pl-3 space-y-0.5">
                    ${g.tipos.map(t => `
                        <div class="flex items-center justify-between ${t.ativo ? '' : 'opacity-50'}">
                            <span class="text-gray-600 truncate">• ${escapeHtml(t.nome)}</span>
                            <div class="flex items-center gap-2 shrink-0">
                                <button class="text-indigo-600 hover:underline" data-acao="renomear-tipo" data-id="${t.id}" data-nome="${escapeHtml(t.nome)}">Renomear</button>
                                <button class="${t.ativo ? 'text-red-600' : 'text-green-600'} hover:underline" data-acao="toggle-tipo" data-id="${t.id}" data-valor="${t.ativo ? 1 : 0}">${t.ativo ? 'Desativar' : 'Reativar'}</button>
                            </div>
                        </div>`).join('') || '<p class="text-gray-400 italic">Sem tipos cadastrados</p>'}
                </div>
            </div>`).join('') || '<p class="text-xs text-gray-400">Nenhum grupo cadastrado.</p>';

        const acoes = {
            'renomear-grupo': btn => renomearItem('grupos', btn.dataset.id, btn.dataset.nome, 'Novo nome do grupo'),
            'veiculo-grupo': btn => atualizarItem('grupos', btn.dataset.id, { exige_veiculo: btn.dataset.valor === '1' ? 0 : 1 }),
            'toggle-grupo': btn => atualizarItem('grupos', btn.dataset.id, { ativo: btn.dataset.valor === '1' ? 0 : 1 }),
            'renomear-tipo': btn => renomearItem('tipos', btn.dataset.id, btn.dataset.nome, 'Novo nome do tipo'),
            'toggle-tipo': btn => atualizarItem('tipos', btn.dataset.id, { ativo: btn.dataset.valor === '1' ? 0 : 1 })
        };
        container.querySelectorAll('[data-acao]').forEach(btn => {
            btn.addEventListener('click', () => acoes[btn.dataset.acao](btn));
        });

        // Só grupos ativos recebem tipos novos e aparecem nos lançamentos.
        const ativos = todosGrupos.filter(g => g.ativo);
        document.getElementById('novo-tipo-grupo').innerHTML = '<option value="">-- Grupo do novo tipo --</option>' +
            ativos.map(g => `<option value="${g.id}">${escapeHtml(g.nome)}</option>`).join('');
        classificacaoCache = ativos.map(g => ({ ...g, tipos: g.tipos.filter(t => t.ativo) }));
        preencherSelectGrupos(document.getElementById('lanc-grupo-despesa'));
        } catch (err) {
        container.innerHTML = `<p class="text-xs text-red-500">Erro ao carregar grupos: ${escapeHtml(err.message)}</p>`;
    }
}

async function adicionarGrupo() {
    const nome = document.getElementById('novo-grupo-nome').value.trim();
    const exige_veiculo = document.getElementById('novo-grupo-veiculo').checked;
    if (!nome) return dialogoAviso('Informe o nome do grupo.');
    try {
        await apiFetch('/grupos', { method: 'POST', body: JSON.stringify({ nome, exige_veiculo }) });
        document.getElementById('novo-grupo-nome').value = '';
        document.getElementById('novo-grupo-veiculo').checked = false;
        await renderListaGerenciarGrupos();
    } catch (err) {
        dialogoAviso('Erro ao adicionar grupo: ' + err.message, 'erro');
    }
}

async function adicionarTipo() {
    const id_grupo = document.getElementById('novo-tipo-grupo').value;
    const nome = document.getElementById('novo-tipo-nome').value.trim();
    if (!id_grupo || !nome) return dialogoAviso('Escolha o grupo e informe o nome do tipo.');
    try {
        await apiFetch('/tipos', { method: 'POST', body: JSON.stringify({ id_grupo: Number(id_grupo), nome }) });
        document.getElementById('novo-tipo-nome').value = '';
        await renderListaGerenciarGrupos();
        document.getElementById('novo-tipo-grupo').value = id_grupo;
    } catch (err) {
        dialogoAviso('Erro ao adicionar tipo: ' + err.message, 'erro');
    }
}

// recurso: 'grupos' ou 'tipos'.
async function renomearItem(recurso, id, nomeAtual, pergunta) {
    const novoNome = await dialogoTexto(pergunta, nomeAtual);
    if (!novoNome || novoNome.trim() === '' || novoNome === nomeAtual) return;
    await atualizarItem(recurso, id, { nome: novoNome.trim() });
}

async function atualizarItem(recurso, id, dados) {
    try {
        await apiFetch(`/${recurso}/${id}`, { method: 'PUT', body: JSON.stringify(dados) });
        await renderListaGerenciarGrupos();
    } catch (err) {
        dialogoAviso('Erro ao atualizar: ' + err.message, 'erro');
    }
}

// --- EXPORTAÇÃO ---

function textoClassificacao(m) {
    return [m.grupo_despesa, m.tipo_despesa].filter(Boolean).join(' / ') || '-';
}

function formatarMoeda(valor) {
    return Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// Seguro tanto para conteúdo quanto para valores de atributo (escapa aspas).
function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Só entra nos totais o que é lançamento válido: nem o original estornado,
// nem o registro de estorno (que é só trilha de auditoria).
function movimentoEfetivo(m) {
    return m.status === 'ativo' && !m.id_movimento_estornado;
}

// Transferência (dinheiro mudando de lugar) e fundo (controle do caixa da loja) não entram nos totais do dia.
function entraNoResultado(m) {
    return movimentoEfetivo(m) && (m.natureza || 'normal') === 'normal';
}

// Lojas do apurado: o código vem no origem_ref dos lançamentos do ERP ("AAAA-MM-DD|COD|modalidade[|taxa|consumo]").
const LOJAS_BOLETIM = [
    { cod: 'LCMAT', nome: 'Nova Campinas' },
    { cod: 'TNASC', nome: 'Parada Angélica' },
    { cod: 'LUCAM', nome: 'Santa Cruz' },
    { cod: 'VMNAF', nome: 'Piabetá' }
];
const COLUNAS_MODALIDADE_BOLETIM = { dinheiro: 'dinheiro', pix: 'pix', cartao_credito: 'credito', cartao_debito: 'debito' };

// Quanto cada loja trouxe no dia: entradas por modalidade, taxas, despesas da loja e a contribuição.
// O que não vem do apurado (aportes, depósitos, outros recursos) fica em "outrosRecursos".
function resumoPorLoja(efetivos) {
    const lojas = new Map(LOJAS_BOLETIM.map(l => [l.cod, {
        ...l, dinheiro: 0, pix: 0, credito: 0, debito: 0, outros: 0, taxas: 0, despesas: 0
    }]));
    let outrosRecursos = 0;
    efetivos.forEach(m => {
        const partes = String(m.origem_ref || '').split('|');
        const loja = (m.origem === 'erp_receber' || m.origem === 'despesa_caixa') ? lojas.get(partes[1]) : null;
        const valor = Number(m.valor);
        if (!loja) {
            if (m.tipo === 'entrada') outrosRecursos += valor;
            return;
        }
        if (m.tipo === 'entrada') loja[COLUNAS_MODALIDADE_BOLETIM[partes[2]] || 'outros'] += valor;
        else if (m.origem === 'despesa_caixa') loja.despesas += valor;
        else loja.taxas += valor;
    });
    const linhas = [...lojas.values()].map(l => {
        const total = l.dinheiro + l.pix + l.credito + l.debito + l.outros;
        return { ...l, total, contribuicao: total - l.taxas - l.despesas };
    }).filter(l => l.total || l.taxas || l.despesas);
    const somaContribuicao = linhas.reduce((acc, l) => acc + l.contribuicao, 0);
    linhas.forEach(l => { l.pct = somaContribuicao ? l.contribuicao / somaContribuicao * 100 : 0; });
    return { linhas, outrosRecursos, somaContribuicao };
}

// Totais do dia usados no PDF e no WhatsApp (estornos não entram).
function resumoDoDia(movimentos = movimentosDoDia) {
    const efetivos = movimentos.filter(entraNoResultado);
    const entradas = efetivos.filter(m => m.tipo === 'entrada');
    const saidas = efetivos.filter(m => m.tipo === 'saida');

    const porConta = contasCache.map(conta => {
        const doConta = efetivos.filter(m => m.id_conta === conta.id);
        const e = somar(doConta.filter(m => m.tipo === 'entrada'));
        const s = somar(doConta.filter(m => m.tipo === 'saida'));
        return { nome: conta.nome, entradas: e, saidas: s, liquido: e - s, qtd: doConta.length };
    }).filter(c => c.qtd > 0);

    const agruparSaidas = (chave, semNome) => {
        const mapa = new Map();
        saidas.forEach(m => {
            const nome = chave(m) || semNome;
            mapa.set(nome, (mapa.get(nome) || 0) + Number(m.valor));
        });
        return [...mapa.entries()].map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor);
    };

    const comJuros = saidas.filter(m => Number(m.valor_juros) > 0);
    return {
        efetivos, entradas, saidas, comJuros,
        porLoja: resumoPorLoja(efetivos),
        totalJuros: comJuros.reduce((acc, m) => acc + Number(m.valor_juros), 0),
        totalEntradas: somar(entradas),
        totalSaidas: somar(saidas),
        liquido: somar(entradas) - somar(saidas),
        porConta,
        porCentro: agruparSaidas(m => m.nome_centro_custo, 'Sem centro de custo'),
        porGrupo: agruparSaidas(m => m.grupo_despesa, 'Sem classificação')
    };
}

function dataPorExtenso(iso) {
    const [ano, mes, dia] = iso.split('-').map(Number);
    const texto = new Date(ano, mes - 1, dia).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
}

// Período do fechamento (fim de semana/feriado) que está na tela, ou null (só o dia).
function periodoDoRelatorio() {
    return typeof periodoParaRelatorio === 'function' ? periodoParaRelatorio() : null;
}

// Despesas das lojas como o Fechamento mostra: o que as lojas lançaram (lido na hora), não a cópia
// gravada junto com o dinheiro do apurado (que fica velha se a loja lança depois).
function comDespesasVivas(movimentos, data, caixa) {
    if (!Array.isArray(caixa)) return movimentos;
    const semCopia = movimentos.filter(m => !(m.origem === 'despesa_caixa' && m.tipo === 'saida'));
    const vivas = caixa.filter(l => Number(l.consumido) > 0).map(l => ({
        id: `loja-${data}-${l.cod_filial}`, tipo: 'saida', status: 'ativo', natureza: 'normal',
        origem: 'despesa_caixa', origem_ref: `${data}|${l.cod_filial}|dinheiro|consumo`, forma_pagamento: 'dinheiro',
        valor: Number(l.consumido), descricao: `Despesas do caixa - ${l.loja}`, grupo_despesa: 'Despesas das lojas',
        nome_conta: '-', nome_centro_custo: l.loja, nome_usuario_lancamento: 'lojas', _dia: data
    }));
    return [...semCopia, ...vivas];
}

function movimentosDoRelatorio(periodo) {
    if (periodo) return periodo.dias.flatMap(d => comDespesasVivas(d.movimentos, d.data, d.caixa));
    const caixa = typeof caixaLojasFechamento !== 'undefined' ? caixaLojasFechamento : null;
    return comDespesasVivas(movimentosDoDia, document.getElementById('filtro-data').value, caixa);
}

function rotuloDiaRelatorio(iso) {
    const [ano, mes, dia] = iso.split('-').map(Number);
    const semana = new Date(ano, mes - 1, dia).toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
    return `${semana.charAt(0).toUpperCase() + semana.slice(1)} ${formatarDataBR(iso).slice(0, 5)}`;
}

// A4 paisagem (297 x 210 mm): cabeçalho, 4 indicadores, entradas por loja, resumos e o detalhe.
// Com `periodo` (fim de semana/feriado): soma os dias, mostra o resumo por dia e a data de cada lançamento.
function gerarPDF(periodo = periodoDoRelatorio()) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const dataRef = document.getElementById('filtro-data').value;
    const r = resumoDoDia(movimentosDoRelatorio(periodo));
    const tituloData = periodo
        ? `${dataPorExtenso(periodo.de)} a ${dataPorExtenso(periodo.ate)}`
        : dataPorExtenso(dataRef);
    const largura = doc.internal.pageSize.getWidth();
    const altura = doc.internal.pageSize.getHeight();
    const margem = 12;
    const util = largura - margem * 2;
    const COR = { indigo: [49, 46, 129], verde: [21, 128, 61], vermelho: [185, 28, 28], cinza: [71, 85, 105], claro: [241, 245, 249] };

    // Cabeçalho
    doc.setFillColor(...COR.indigo);
    doc.rect(0, 0, largura, 22, 'F');
    doc.setTextColor(255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(periodo ? 'BOLETIM DE TESOURARIA · PERÍODO' : 'BOLETIM DE TESOURARIA', margem, 10);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text(tituloData, margem, 16.5);
    const agora = new Date();
    doc.setFontSize(8);
    doc.text(`Gerado em ${agora.toLocaleDateString('pt-BR')} às ${agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`, largura - margem, 10, { align: 'right' });
    doc.text(`por ${getUserName()}`, largura - margem, 15, { align: 'right' });

    const percentual = (valor, total) => total ? `${(valor / total * 100).toFixed(1).replace('.', ',')}%` : '-';

    // Indicadores
    const indicadores = [
        { rotulo: 'TOTAL DE ENTRADAS', valor: formatarMoeda(r.totalEntradas), detalhe: `${r.entradas.length} lançamento(s)`, cor: COR.verde },
        { rotulo: 'TOTAL DE SAÍDAS', valor: formatarMoeda(r.totalSaidas), detalhe: `${r.saidas.length} lançamento(s)`, cor: COR.vermelho },
        { rotulo: periodo ? 'LÍQUIDO DO PERÍODO' : 'LÍQUIDO DO DIA', valor: formatarMoeda(r.liquido), detalhe: 'entradas - saídas', cor: r.liquido < 0 ? COR.vermelho : COR.indigo },
        { rotulo: 'JUROS E MULTAS PAGOS', valor: formatarMoeda(r.totalJuros), detalhe: r.comJuros.length ? `${r.comJuros.length} pagamento(s) com juros · ${percentual(r.totalJuros, r.totalSaidas)} das saídas` : 'nenhum pagamento com juros', cor: r.totalJuros ? [180, 83, 9] : COR.cinza }
    ];
    const espaco = 5;
    const larguraKpi = (util - espaco * 3) / 4;
    indicadores.forEach((k, i) => {
        const x = margem + i * (larguraKpi + espaco);
        doc.setFillColor(...COR.claro);
        doc.rect(x, 27, larguraKpi, 18, 'F');
        doc.setFillColor(...k.cor);
        doc.rect(x, 27, 1.5, 18, 'F');
        doc.setTextColor(100);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.text(k.rotulo, x + 5, 32);
        doc.setTextColor(...k.cor);
        doc.setFontSize(14);
        doc.text(k.valor, x + 5, 39);
        doc.setTextColor(130);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.text(k.detalhe, x + 5, 43);
    });

    const estiloResumo = {
        theme: 'grid',
        styles: { fontSize: 7.5, cellPadding: 1.4, lineColor: [226, 232, 240], lineWidth: 0.1 },
        headStyles: { fillColor: COR.cinza, textColor: 255, fontStyle: 'bold' },
        footStyles: { fillColor: [226, 232, 240], textColor: 30, fontStyle: 'bold' },
        // Título e total das colunas de valor alinhados à direita, como os valores.
        didParseCell: dados => { if (dados.section !== 'body' && dados.column.index >= 1) dados.cell.styles.halign = 'right'; }
    };

    // Entradas por loja: quanto cada loja trouxe no dia, por modalidade, e o que sobra depois das
    // taxas e das despesas da própria loja (contribuição). Largura inteira, logo abaixo dos indicadores.
    const pl = r.porLoja;
    const moedaOuTraco = v => v ? formatarMoeda(v) : '-';
    const negativoOuTraco = v => v ? formatarMoeda(-v) : '-';
    const somaLojas = campo => pl.linhas.reduce((acc, l) => acc + l[campo], 0);
    const corpoLojas = pl.linhas.map(l => [
        l.nome, moedaOuTraco(l.dinheiro), moedaOuTraco(l.pix), moedaOuTraco(l.credito), moedaOuTraco(l.debito), moedaOuTraco(l.outros),
        formatarMoeda(l.total), negativoOuTraco(l.taxas), negativoOuTraco(l.despesas), formatarMoeda(l.contribuicao),
        `${l.pct.toFixed(1).replace('.', ',')}%`
    ]);
    if (pl.outrosRecursos) {
        corpoLojas.push([{ content: 'Outros recursos (aportes, depósitos, lançamentos manuais)', colSpan: 6, styles: { fontStyle: 'italic', textColor: 90 } },
            formatarMoeda(pl.outrosRecursos), '', '', formatarMoeda(pl.outrosRecursos), '']);
    }
    doc.autoTable({
        ...estiloResumo,
        startY: 51,
        margin: { left: margem, right: margem },
        head: [['Entradas por loja', 'Dinheiro', 'Pix / Depósito', 'Crédito', 'Débito', 'Outros', 'Total', '(-) Taxas', '(-) Desp. da loja', 'Contribuição', '%']],
        body: corpoLojas.length ? corpoLojas : [[{ content: 'Apurado das lojas ainda não lançado neste dia', colSpan: 11, styles: { textColor: 120 } }]],
        foot: [['Total', moedaOuTraco(somaLojas('dinheiro')), moedaOuTraco(somaLojas('pix')), moedaOuTraco(somaLojas('credito')),
            moedaOuTraco(somaLojas('debito')), moedaOuTraco(somaLojas('outros')), formatarMoeda(somaLojas('total') + pl.outrosRecursos),
            negativoOuTraco(somaLojas('taxas')), negativoOuTraco(somaLojas('despesas')),
            formatarMoeda(pl.somaContribuicao + pl.outrosRecursos), pl.linhas.length ? '100%' : '']],
        columnStyles: {
            0: { cellWidth: 'auto', fontStyle: 'bold' },
            1: { halign: 'right', cellWidth: 22 }, 2: { halign: 'right', cellWidth: 22 }, 3: { halign: 'right', cellWidth: 22 },
            4: { halign: 'right', cellWidth: 22 }, 5: { halign: 'right', cellWidth: 20 }, 6: { halign: 'right', cellWidth: 24, fontStyle: 'bold' },
            7: { halign: 'right', cellWidth: 20, textColor: COR.vermelho }, 8: { halign: 'right', cellWidth: 24, textColor: COR.vermelho },
            9: { halign: 'right', cellWidth: 25, fontStyle: 'bold', textColor: COR.verde }, 10: { halign: 'right', cellWidth: 13 }
        }
    });
    let fimResumos = doc.lastAutoTable.finalY;

    if (periodo) {
        const porDia = periodo.dias.map(d => {
            const efetivos = comDespesasVivas(d.movimentos, d.data, d.caixa).filter(entraNoResultado);
            const saidas = efetivos.filter(m => m.tipo === 'saida');
            const entradas = somar(efetivos.filter(m => m.tipo === 'entrada'));
            const taxas = somar(saidas.filter(m => m.origem === 'erp_receber'));
            const despLojas = somar(saidas.filter(m => m.origem === 'despesa_caixa'));
            const pagamentos = somar(saidas) - taxas - despLojas;
            return { data: d.data, entradas, taxas, despLojas, pagamentos, liquido: entradas - somar(saidas) };
        });
        const soma = campo => porDia.reduce((acc, d) => acc + d[campo], 0);
        const linha = (rotulo, campo, sinal = 1) => [rotulo, ...porDia.map(d => formatarMoeda(sinal * d[campo])), formatarMoeda(sinal * soma(campo))];
        const colunas = {};
        for (let i = 1; i <= porDia.length + 1; i++) colunas[i] = { halign: 'right' };
        doc.autoTable({
            ...estiloResumo,
            startY: fimResumos + 5,
            margin: { left: margem, right: margem },
            head: [['Resumo por dia', ...porDia.map(d => rotuloDiaRelatorio(d.data)), 'Total do período']],
            body: [
                linha('Entradas', 'entradas'),
                linha('(-) Taxas das maquininhas', 'taxas', -1),
                linha('(-) Despesas das lojas', 'despLojas', -1),
                linha('(-) Pagamentos', 'pagamentos', -1)
            ],
            foot: [linha('Líquido', 'liquido')],
            columnStyles: { 0: { fontStyle: 'bold', cellWidth: 50 }, ...colunas }
        });
        fimResumos = doc.lastAutoTable.finalY;
    }

    // Saídas lado a lado (e "Por conta" só quando há mais de uma conta no dia).
    const resumosSaidas = [
        { linhas: r.porCentro.map(l => [l.nome, formatarMoeda(l.valor), percentual(l.valor, r.totalSaidas)]), head: ['Saídas por centro de custo', 'Valor', '%'], foot: ['Total', formatarMoeda(r.totalSaidas), r.totalSaidas ? '100%' : '-'] },
        { linhas: r.porGrupo.map(l => [l.nome, formatarMoeda(l.valor), percentual(l.valor, r.totalSaidas)]), head: ['Saídas por grupo de despesa', 'Valor', '%'], foot: ['Total', formatarMoeda(r.totalSaidas), r.totalSaidas ? '100%' : '-'] }
    ];
    if (r.porConta.length > 1) {
        resumosSaidas.push({ linhas: r.porConta.map(c => [c.nome, formatarMoeda(c.entradas), formatarMoeda(c.saidas)]), head: ['Por conta', 'Entradas', 'Saídas'], foot: ['Total', formatarMoeda(r.totalEntradas), formatarMoeda(r.totalSaidas)] });
    }
    const larguraResumo = (util - espaco * (resumosSaidas.length - 1)) / resumosSaidas.length;
    // As tabelas lado a lado não podem quebrar de página (sobraria uma página quase vazia):
    // se não couberem no que resta, começam na página seguinte.
    const alturaSaidas = (Math.max(...resumosSaidas.map(t => Math.max(t.linhas.length, 1))) + 2) * 6.3;
    let inicioSaidas = fimResumos + 5;
    if (inicioSaidas + alturaSaidas > altura - 14) {
        doc.addPage();
        inicioSaidas = 22;
    }
    fimResumos = inicioSaidas;
    resumosSaidas.forEach((t, i) => {
        doc.autoTable({
            ...estiloResumo,
            startY: inicioSaidas,
            tableWidth: larguraResumo,
            margin: { left: margem + i * (larguraResumo + espaco) },
            head: [t.head],
            body: t.linhas.length ? t.linhas : [['Sem saídas', '', '']],
            foot: [t.foot],
            columnStyles: { 1: { halign: 'right', cellWidth: 24 }, 2: { halign: 'right', cellWidth: t.head[2] === '%' ? 13 : 24 } }
        });
        fimResumos = Math.max(fimResumos, doc.lastAutoTable.finalY);
    });

    // Detalhe: só o que não está resumido acima. As entradas do apurado, as taxas e as despesas
    // das lojas já aparecem na tabela "Entradas por loja"; aqui ficam os pagamentos e os outros
    // lançamentos (aportes, depósitos, saídas manuais), um por linha.
    const resumidosAcima = m => m.origem === 'erp_receber' || m.origem === 'despesa_caixa';
    const outrasEntradas = r.entradas.filter(m => !resumidosAcima(m));
    const pagamentos = r.saidas.filter(m => !resumidosAcima(m));
    const nomeDe = m => String(m.favorecido || m.descricao || '-').trim();
    const ordenar = lista => [...lista].sort((a, b) => (a._dia || '').localeCompare(b._dia || '') || nomeDe(a).localeCompare(nomeDe(b), 'pt-BR'));
    const parcela = m => { const p = String(m.descricao || '').match(/\(parc\. (\d+)\)/); return p ? ` · p.${p[1]}` : ''; };
    const linhaDetalhe = m => [
        ...(periodo ? [m._dia ? formatarDataBR(m._dia).slice(0, 5) : '-'] : []),
        nomeDe(m),
        textoClassificacao(m),
        m.nome_centro_custo || '-',
        m.numero_nf ? `${m.numero_nf}${parcela(m)}` : '-',
        ORIGEM_LABEL[m.origem] || m.origem || '-',
        Number(m.valor_juros) > 0 ? formatarMoeda(m.valor_juros) : '',
        formatarMoeda(m.valor)
    ];
    const deslocamento = periodo ? 1 : 0;
    const colunasDetalhe = cor => {
        const c = {};
        if (periodo) c[0] = { cellWidth: 13 };
        c[deslocamento] = { cellWidth: 'auto', fontStyle: 'bold' };
        c[deslocamento + 1] = { cellWidth: 58 };
        c[deslocamento + 2] = { cellWidth: 30 };
        c[deslocamento + 3] = { cellWidth: 24 };
        c[deslocamento + 4] = { cellWidth: 24 };
        c[deslocamento + 5] = { cellWidth: 20, halign: 'right', textColor: [180, 83, 9] };
        c[deslocamento + 6] = { cellWidth: 26, halign: 'right', textColor: cor, fontStyle: 'bold' };
        return c;
    };
    const cabecalhoDetalhe = primeira => [[...(periodo ? ['Dia'] : []), primeira, 'Grupo / Tipo', 'Centro de custo', 'NF', 'Origem', 'Juros', 'Valor']];
    const vazioAntes = periodo ? [''] : [];
    const estiloDetalhe = {
        margin: { left: margem, right: margem, top: 16, bottom: 14 },
        theme: 'striped',
        showFoot: 'lastPage',
        rowPageBreak: 'avoid',
        styles: { fontSize: 7.5, cellPadding: { top: 1.2, bottom: 1.2, left: 1.5, right: 1.5 }, overflow: 'linebreak', valign: 'middle' },
        headStyles: { fillColor: COR.indigo, textColor: 255, fontStyle: 'bold' },
        footStyles: { fillColor: [226, 232, 240], textColor: 30, fontStyle: 'bold' },
        didParseCell: dados => { if (dados.section !== 'body' && dados.column.index >= deslocamento + 5) dados.cell.styles.halign = 'right'; },
        didDrawPage: dados => {
            // Páginas seguintes: cabeçalho curto para não perder a referência do dia.
            if (dados.pageNumber > 1) {
                doc.setTextColor(...COR.indigo);
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(9);
                doc.text(`Boletim de Tesouraria - ${periodo ? `${formatarDataBR(periodo.de)} a ${formatarDataBR(periodo.ate)}` : formatarDataBR(dataRef)} (continuação)`, margem, 10);
            }
        }
    };
    const tituloSecao = (texto, y) => {
        // Título sozinho no pé da página fica feio: começa a seção na página seguinte.
        if (y > altura - 40) { doc.addPage(); y = 22; }
        doc.setTextColor(...COR.indigo);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text(texto, margem, y);
        return y + 2;
    };

    let y = fimResumos + 8;
    if (outrasEntradas.length) {
        y = tituloSecao(periodo ? 'OUTROS RECURSOS DO PERÍODO' : 'OUTROS RECURSOS DO DIA', y);
        doc.autoTable({
            ...estiloDetalhe,
            startY: y,
            head: cabecalhoDetalhe('Descrição'),
            body: ordenar(outrasEntradas).map(linhaDetalhe),
            foot: [[...vazioAntes, 'Total', '', '', '', '', '', formatarMoeda(somar(outrasEntradas))]],
            columnStyles: colunasDetalhe(COR.verde)
        });
        y = doc.lastAutoTable.finalY + 8;
    }
    y = tituloSecao(`${periodo ? 'PAGAMENTOS DO PERÍODO' : 'PAGAMENTOS DO DIA'} (${pagamentos.length})`, y);
    const jurosPagos = pagamentos.reduce((acc, m) => acc + Number(m.valor_juros || 0), 0);
    doc.autoTable({
        ...estiloDetalhe,
        startY: y,
        head: cabecalhoDetalhe('Favorecido'),
        body: pagamentos.length ? ordenar(pagamentos).map(linhaDetalhe) : [[{ content: 'Nenhum pagamento.', colSpan: 7 + deslocamento, styles: { textColor: 120 } }]],
        foot: [[...vazioAntes, 'Total dos pagamentos', '', '', '', '', jurosPagos ? formatarMoeda(jurosPagos) : '', formatarMoeda(somar(pagamentos))]],
        columnStyles: colunasDetalhe(COR.vermelho)
    });

    // Rodapé com numeração em todas as páginas
    const totalPaginas = doc.internal.getNumberOfPages();
    for (let p = 1; p <= totalPaginas; p++) {
        doc.setPage(p);
        doc.setDrawColor(203, 213, 225);
        doc.line(margem, altura - 9, largura - margem, altura - 9);
        doc.setTextColor(120);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.text('Luca Gerencial · Tesouraria · estornos não aparecem neste relatório · o valor pago já inclui os juros', margem, altura - 5);
        doc.text(`Página ${p} de ${totalPaginas}`, largura - margem, altura - 5, { align: 'right' });
    }

    return doc;
}

function exportarPDF() {
    const periodo = periodoDoRelatorio();
    if (!movimentosDoRelatorio(periodo).some(movimentoEfetivo)) return dialogoAviso(`Nenhum movimento válido para o relatório neste ${periodo ? 'período' : 'dia'}.`);
    const doc = gerarPDF(periodo);
    doc.save(periodo ? `Tesouraria_${periodo.de}_a_${periodo.ate}.pdf` : `Tesouraria_${document.getElementById('filtro-data').value}.pdf`);
}

function textoWhatsApp() {
    const dataRef = document.getElementById('filtro-data').value;
    const periodo = periodoDoRelatorio();
    const r = resumoDoDia(movimentosDoRelatorio(periodo));
    let texto = `*Boletim de Tesouraria — ${periodo ? `${formatarDataBR(periodo.de)} a ${formatarDataBR(periodo.ate)}` : formatarDataBR(dataRef)}*\n\n`;
    texto += `Entradas: ${formatarMoeda(r.totalEntradas)}\n`;
    texto += `Saídas: ${formatarMoeda(r.totalSaidas)}\n`;
    if (r.totalJuros) texto += `  (das quais juros e multas: ${formatarMoeda(r.totalJuros)})\n`;
    texto += `*Líquido do ${periodo ? 'período' : 'dia'}: ${formatarMoeda(r.liquido)}*\n`;
    if (periodo) {
        texto += `\n*Por dia*\n`;
        periodo.dias.forEach(d => {
            const dia = resumoDoDia(comDespesasVivas(d.movimentos, d.data, d.caixa));
            texto += `• ${rotuloDiaRelatorio(d.data)}: ${formatarMoeda(dia.liquido)} (↓ ${formatarMoeda(dia.totalEntradas)} / ↑ ${formatarMoeda(dia.totalSaidas)})\n`;
        });
    }
    if (r.porLoja.linhas.length) {
        texto += `\n*Contribuição por loja* (entradas − taxas − despesas da loja)\n`;
        r.porLoja.linhas.forEach(l => {
            texto += `• ${l.nome}: ${formatarMoeda(l.contribuicao)} (${l.pct.toFixed(1).replace('.', ',')}%) · entradas ${formatarMoeda(l.total)}\n`;
        });
        if (r.porLoja.outrosRecursos) texto += `• Outros recursos: ${formatarMoeda(r.porLoja.outrosRecursos)}\n`;
    }
    if (r.porConta.length > 1) {
        texto += `\n*Por conta*\n`;
        r.porConta.forEach(c => { texto += `• ${c.nome}: ${formatarMoeda(c.liquido)} (↓ ${formatarMoeda(c.entradas)} / ↑ ${formatarMoeda(c.saidas)})\n`; });
    }
    if (r.porCentro.length) {
        texto += `\n*Saídas por centro de custo*\n`;
        r.porCentro.forEach(c => { texto += `• ${c.nome}: ${formatarMoeda(c.valor)}\n`; });
    }
    if (r.porGrupo.length) {
        texto += `\n*Saídas por grupo*\n`;
        r.porGrupo.forEach(g => { texto += `• ${g.nome}: ${formatarMoeda(g.valor)}\n`; });
    }
    return texto;
}

async function compartilharWhatsApp() {
    const dataRef = document.getElementById('filtro-data').value;
    const texto = textoWhatsApp();

    // No celular, tenta compartilhar o PDF junto do texto. No desktop nem sempre é suportado
    // para arquivos, então cai para abrir o WhatsApp só com o texto (o PDF é baixado à parte).
    const periodo = periodoDoRelatorio();
    if (movimentosDoRelatorio(periodo).some(movimentoEfetivo) && navigator.canShare) {
        try {
            const blob = gerarPDF(periodo).output('blob');
            const file = new File([blob], periodo ? `Tesouraria_${periodo.de}_a_${periodo.ate}.pdf` : `Tesouraria_${dataRef}.pdf`, { type: 'application/pdf' });
            if (navigator.canShare({ files: [file] })) {
                await navigator.share({ text: texto, files: [file], title: 'Boletim de Tesouraria' });
                return;
            }
        } catch (err) {
            console.warn('Compartilhamento com arquivo não disponível, usando o texto.', err);
        }
    }

    window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank');
}
