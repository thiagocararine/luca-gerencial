// routes/funcionarios_comum.js
// Regras de nome e de loja usadas pela Folha (cadastro de funcionários) e pelas despesas das lojas.

// Nome como vai para o cadastro: sem espaços repetidos e sem anotação entre parênteses no fim
// (a planilha às vezes traz "FULANO (INICIO 17/09)").
function nomeLimpo(nome) {
    return String(nome || '')
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase()
        .slice(0, 120);
}

function semAcento(texto) {
    return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
}

// Chave de casamento: maiúsculas, sem acento. "JAIRO SANTOS DA CONCEIÇÃO" = "JAIRO SANTOS DA CONCEICAO".
function nomeBusca(nome) {
    return semAcento(nomeLimpo(nome));
}

// A folha chama a loja de "PARADA ANGELICA", "ADM"...; a despesa usa o nome da filial
// ("Parada Angélica", "Escritório (Lojas)", "Mendes dos Santos").
function mesmaLoja(lojaFolha, filial) {
    const a = semAcento(lojaFolha);
    const b = semAcento(filial);
    if (!a || !b) return false;
    if (a === b) return true;
    if (a === 'ADM') return b.startsWith('ESCRITORIO');
    return b.startsWith(a) || a.startsWith(b);
}

// A coluna despesa_caixa.id_funcionario só existe depois da migration 2026-12-04.
// Enquanto não existir, as despesas das lojas seguem funcionando sem o campo.
let colunaDespesaOk = false;
async function despesaTemFuncionario(pool) {
    if (colunaDespesaOk) return true;
    try {
        const [rows] = await pool.query(
            `SELECT COUNT(*) AS n FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'despesa_caixa' AND column_name = 'id_funcionario'`
        );
        const [tab] = await pool.query(
            `SELECT COUNT(*) AS n FROM information_schema.tables
             WHERE table_schema = DATABASE() AND table_name = 'funcionarios'`
        );
        colunaDespesaOk = Number(rows[0].n) > 0 && Number(tab[0].n) > 0;
    } catch (e) {
        colunaDespesaOk = false;
    }
    return colunaDespesaOk;
}

// Grupos de despesa que pedem o funcionário na tela das lojas.
const GRUPOS_PESSOAL = ['PESSOAL', 'TRANSPORTE PESSOAL'];
function grupoDePessoal(grupo) {
    return GRUPOS_PESSOAL.includes(semAcento(grupo));
}

module.exports = { nomeLimpo, nomeBusca, semAcento, mesmaLoja, despesaTemFuncionario, grupoDePessoal };
