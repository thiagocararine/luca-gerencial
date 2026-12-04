-- Cadastro de funcionários: a base da ficha do funcionário.
-- Rode DEPOIS da migration da folha (2026-11-30_folha_pagamento.sql):
--   node migrations/run.js migrations/2026-12-04_funcionarios.sql
--
-- - funcionarios: só nome, loja, empresa e situação (ativo/desligado). Valores de salário
--   continuam só nas tabelas da folha, atrás da senha do módulo.
--   O cadastro se monta sozinho na importação da folha (casando pelo nome).
-- - atende_lojas = 1: pessoa do escritório/financeiro que cobre as lojas (fins de semana) e
--   aparece na lista de funcionários de todas as lojas.
-- - sem_folha = 1: pessoa fora da folha (sem registro, avulso). Não gera aviso de
--   "não veio na folha".
-- - despesa_caixa.id_funcionario: a loja indica para quem foi a dobra, passagem, diária etc.

CREATE TABLE IF NOT EXISTS funcionarios (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nome VARCHAR(120) NOT NULL,
    nome_busca VARCHAR(120) NOT NULL,
    loja VARCHAR(40) NULL,
    empresa VARCHAR(40) NULL,
    ativo TINYINT(1) NOT NULL DEFAULT 1,
    data_admissao DATE NULL,
    data_desligamento DATE NULL,
    motivo_desligamento VARCHAR(150) NULL,
    atende_lojas TINYINT(1) NOT NULL DEFAULT 0,
    sem_folha TINYINT(1) NOT NULL DEFAULT 0,
    observacao TEXT NULL,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_funcionario_nome (nome_busca),
    KEY idx_funcionario_ativo (ativo, loja)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Avisos que o usuário mandou ignorar (ex.: "não veio na folha de 2026-11"), por chave.
CREATE TABLE IF NOT EXISTS folha_avisos_ignorados (
    chave VARCHAR(80) PRIMARY KEY,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE folha_funcionarios
    ADD COLUMN IF NOT EXISTS id_funcionario INT NULL,
    ADD INDEX IF NOT EXISTS idx_folhafunc_funcionario (id_funcionario);

ALTER TABLE folha_extras
    ADD COLUMN IF NOT EXISTS id_funcionario INT NULL,
    ADD INDEX IF NOT EXISTS idx_folhaextra_funcionario (id_funcionario);

ALTER TABLE despesa_caixa
    ADD COLUMN IF NOT EXISTS id_funcionario INT NULL,
    ADD INDEX IF NOT EXISTS idx_despesa_funcionario (id_funcionario);
