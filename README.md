# Luca Gerencial

Plataforma interna de gestão da Luca Mat: controle de estoque, produtos, entregas, logística, financeiro, conciliação e transportadoras. Backend em Node.js/Express servindo tanto a API quanto as páginas HTML do frontend.

## Requisitos

- Node.js 18+
- MySQL (banco `gerencial_lucamat`)

## Configuração

1. Instale as dependências:

   ```bash
   npm install
   ```

2. Copie o arquivo de exemplo de variáveis de ambiente e preencha com os valores reais:

   ```bash
   cp .env.exemple .env
   ```

   Variáveis usadas:

   | Variável | Descrição |
   | --- | --- |
   | `DB_HOST` | Host do servidor MySQL |
   | `DB_USER` | Usuário do banco |
   | `DB_PASSWORD` | Senha do banco |
   | `DB_DATABASE` | Nome do banco principal |
   | `DB_DATABASE_SEI` | Nome do banco auxiliar (SEI) |
   | `JWT_SECRET` | Chave secreta usada para assinar os tokens JWT |
   | `UPLOADS_BASE_PATH` | Diretório onde os uploads (comprovantes, anexos etc.) são armazenados |

3. Inicie o servidor:

   ```bash
   npm start
   ```

   Ou em modo desenvolvimento, com reinício automático ao alterar arquivos:

   ```bash
   npm run dev
   ```

Por padrão o servidor sobe em `http://localhost:3000`.

## Estrutura do projeto

- `index.js` — servidor principal (Express), monta os middlewares e registra as rotas.
- `routes/` — rotas da API, uma por módulo (`auth`, `despesas`, `dashboard`, `logistica`, `produtos`, `entregas`, `estoque`, `financeiro`, `conciliacao`, `settings`, `transporte`).
- `*.html` / `*.js` na raiz — páginas e scripts do frontend (estoque, financeiro, entregas, logística, etc.).
- `assets/` — arquivos estáticos servidos em `/assets`.
- `middlewares.js` — middlewares compartilhados (ex.: autenticação).
- `dbConfig.js` — configuração de conexão com o MySQL.

## API

Todas as rotas da API ficam sob o prefixo `/api`, por exemplo `/api/auth`, `/api/estoque`, `/api/financeiro`.

## Módulo Folha de Pagamento (trancado)

Conferência mensal da folha: adiantamento do dia 15 x folha processada, valor a pagar no fim do mês por funcionário, loja e empresa, e extras pagas fora da folha.

O módulo tem **senha própria**, além do login normal. Instalação no servidor:

1. Adicione ao `.env` um `FOLHA_SECRET` com pelo menos 32 caracteres aleatórios (veja `.env.exemple`). Opcional: `FOLHA_USUARIOS` com os IDs de `cad_user` liberados.
2. Crie as tabelas: `node migrations/run.js migrations/2026-11-30_folha_pagamento.sql`
   Depois, o cadastro de funcionários: `node migrations/run.js migrations/2026-12-04_funcionarios.sql`
3. Defina a senha (só pelo terminal do servidor; não existe tela para isso): `node scripts/folha_senha.js`
4. Reinicie o servidor e acesse `/folha` (link "Folha de Pagamento" no menu Financeiro, visível só para Administrador).

Regras de acesso: a sessão do módulo dura 30 minutos e fica só na aba aberta; 5 senhas erradas travam o desbloqueio por 15 minutos; trocar a senha derruba as sessões abertas; toda tentativa fica em `folha_acesso_log`.

Os dados de cada mês entram pelo botão **Importar conferência (.json)**. Os arquivos `folha_*.json` estão no `.gitignore`: **não versione dados de funcionários**.

### Funcionários e ficha

- **Cadastro:** se monta sozinho ao importar a folha (casa pelo nome) e fica na aba **Funcionários**: ativos e desligados, busca por parte do nome.
- **Cobre as lojas:** marque quem do escritório/financeiro cobre as lojas nos fins de semana. A pessoa aparece na lista de todas as lojas.
- **Fora da folha:** para quem é sem registro ou avulso.
- **Lojas:** no lançamento de despesas de **Pessoal** e **Transporte Pessoal** (dobra, passagem, diária...), a loja escolhe o funcionário digitando parte do nome.
  - Sem digitar, a lista mostra só a equipe da loja e quem cobre as lojas.
  - A loja vê só os nomes, nunca valores.
  - Antes da migration rodar, o campo não aparece e a tela das lojas fica como sempre.
- **Ficha:** clique no nome para ver, mês a mês, adiantamento, folha, extras e o que as lojas pagaram.
- **Atenção:** avisos automáticos:
  - pendentes de folha;
  - quem a folha indica que saiu;
  - quem não veio na última folha;
  - férias e afastados;
  - fim da experiência (45/90 dias, quando a admissão estiver preenchida).
