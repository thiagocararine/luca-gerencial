// scripts/folha_senha.js
// Define (ou troca) a senha que destranca o módulo Folha de Pagamento.
// Só roda no servidor, com acesso ao banco: não existe tela nem rota para mudar essa senha.
//
// Uso:  node scripts/folha_senha.js
// (a senha é digitada sem aparecer na tela e pedida duas vezes)

const readline = require('readline');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const dbConfig = require('../dbConfig');

function perguntarOculto(pergunta) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        rl._writeToOutput = (txt) => { if (txt.includes(pergunta)) rl.output.write(txt); };
        rl.question(pergunta, resposta => { rl.close(); process.stdout.write('\n'); resolve(resposta); });
    });
}

async function main() {
    if (!process.env.FOLHA_SECRET || process.env.FOLHA_SECRET.length < 32) {
        console.error('Defina FOLHA_SECRET no .env (no mínimo 32 caracteres aleatórios) antes de continuar.');
        console.error('Gerar um:  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
        process.exit(1);
    }
    const senha = await perguntarOculto('Nova senha do módulo Folha: ');
    if (senha.length < 10) {
        console.error('A senha precisa ter pelo menos 10 caracteres.');
        process.exit(1);
    }
    const confirma = await perguntarOculto('Repita a senha: ');
    if (senha !== confirma) {
        console.error('As senhas não conferem. Nada foi alterado.');
        process.exit(1);
    }
    const hash = await bcrypt.hash(senha, 12);
    const conn = await mysql.createConnection(dbConfig);
    await conn.query(
        `INSERT INTO folha_acesso (id, senha_hash) VALUES (1, ?)
         ON DUPLICATE KEY UPDATE senha_hash = VALUES(senha_hash)`,
        [hash]
    );
    await conn.end();
    console.log('Senha do módulo Folha definida. Sessões abertas com a senha antiga deixam de valer.');
}

main().catch(err => {
    console.error('Falha ao definir a senha:', err.message);
    process.exit(1);
});
