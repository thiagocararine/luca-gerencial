-- Folha de Pagamento — módulo trancado por senha própria (só o Thiago).
-- Guarda, por competência (mês), a conferência adiantamento (dia 15) x folha processada,
-- o que vai ser pago no fim do mês e as extras pagas fora da folha.
--
-- Rode com:
--   node migrations/run.js migrations/2026-11-30_folha_pagamento.sql
-- Depois defina a senha do módulo (só no servidor):
--   node scripts/folha_senha.js

CREATE TABLE IF NOT EXISTS folha_acesso (
    id TINYINT PRIMARY KEY,
    senha_hash VARCHAR(100) NOT NULL,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS folha_acesso_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    id_usuario INT NULL,
    nome_usuario VARCHAR(100) NULL,
    ip VARCHAR(60) NULL,
    sucesso TINYINT(1) NOT NULL,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_folhalog_data (criado_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS folha_competencias (
    id INT AUTO_INCREMENT PRIMARY KEY,
    competencia CHAR(7) NOT NULL,
    data_pagamento DATE NULL,
    status ENUM('aberta','fechada') NOT NULL DEFAULT 'aberta',
    observacao TEXT NULL,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_folha_competencia (competencia)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- pagar_em: FIM_MES (entra no pagamento do fim do mês), QUINTO_DIA, NAO_PAGA,
-- VERIFICAR (ainda sem decisão) ou PENDENTE (recebeu adiantamento mas veio sem folha processada).
CREATE TABLE IF NOT EXISTS folha_funcionarios (
    id INT AUTO_INCREMENT PRIMARY KEY,
    id_competencia INT NOT NULL,
    loja VARCHAR(40) NOT NULL,
    empresa VARCHAR(40) NOT NULL,
    funcionario VARCHAR(120) NOT NULL,
    situacao VARCHAR(150) NULL,
    adiant_pago DECIMAL(12,2) NULL,
    adiant_folha DECIMAL(12,2) NOT NULL DEFAULT 0,
    estorno_ct DECIMAL(12,2) NOT NULL DEFAULT 0,
    liquido DECIMAL(12,2) NULL,
    ajuste DECIMAL(12,2) NOT NULL DEFAULT 0,
    pagar_em ENUM('FIM_MES','QUINTO_DIA','NAO_PAGA','VERIFICAR','PENDENTE') NOT NULL DEFAULT 'FIM_MES',
    observacao TEXT NULL,
    pago TINYINT(1) NOT NULL DEFAULT 0,
    pago_em DATETIME NULL,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_folhafunc_comp FOREIGN KEY (id_competencia) REFERENCES folha_competencias(id) ON DELETE CASCADE,
    KEY idx_folhafunc_comp (id_competencia)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS folha_extras (
    id INT AUTO_INCREMENT PRIMARY KEY,
    id_competencia INT NOT NULL,
    loja VARCHAR(40) NOT NULL,
    empresa VARCHAR(40) NOT NULL,
    funcionario VARCHAR(120) NOT NULL,
    valor DECIMAL(12,2) NULL,
    motivo VARCHAR(200) NULL,
    referencia VARCHAR(200) NULL,
    pago TINYINT(1) NOT NULL DEFAULT 0,
    pago_em DATETIME NULL,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_folhaextra_comp FOREIGN KEY (id_competencia) REFERENCES folha_competencias(id) ON DELETE CASCADE,
    KEY idx_folhaextra_comp (id_competencia)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
