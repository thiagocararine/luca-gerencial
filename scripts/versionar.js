// scripts/versionar.js
// Atualiza o "?v=" dos arquivos .js e .css do próprio sistema em todas as páginas .html.
// O código de versão é tirado do conteúdo do arquivo (8 primeiros caracteres do MD5):
// mudou o arquivo, muda o código e o navegador baixa o novo; não mudou, continua do cache.
// Arquivos de CDN (http/https) não são tocados.
//
// Uso (antes de cada commit que muda js/css):  npm run versionar

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const raiz = path.join(__dirname, '..');
const cacheHash = new Map();

function hashDoArquivo(relativo) {
    const caminho = path.join(raiz, relativo.replace(/^\//, ''));
    if (cacheHash.has(caminho)) return cacheHash.get(caminho);
    const hash = fs.existsSync(caminho)
        ? crypto.createHash('md5').update(fs.readFileSync(caminho)).digest('hex').slice(0, 8)
        : null;
    cacheHash.set(caminho, hash);
    return hash;
}

// src="arquivo.js?v=..." ou href="assets/style.css" (com ou sem versão)
const referencia = /(<(?:script|link)\b[^>]*?\b(?:src|href)=")((?!https?:|\/\/)[^"?#]+\.(?:js|css))(?:\?v=[^"]*)?(")/g;

let paginas = 0;
let trocas = 0;
for (const nome of fs.readdirSync(raiz).filter(n => n.endsWith('.html'))) {
    const arquivo = path.join(raiz, nome);
    const original = fs.readFileSync(arquivo, 'utf8');
    const novo = original.replace(referencia, (tudo, antes, recurso, depois) => {
        const hash = hashDoArquivo(recurso);
        if (!hash) return tudo; // arquivo não existe aqui: deixa como está
        const trocado = `${antes}${recurso}?v=${hash}${depois}`;
        if (trocado !== tudo) trocas++;
        return trocado;
    });
    if (novo !== original) {
        fs.writeFileSync(arquivo, novo, 'utf8');
        paginas++;
        console.log(`  ${nome}`);
    }
}
console.log(trocas ? `${trocas} versão(ões) atualizada(s) em ${paginas} página(s).` : 'Tudo já está com a versão certa.');
