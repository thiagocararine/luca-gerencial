-- Divisão de um pagamento da tesouraria entre vários veículos (ex.: peças de carros diferentes
-- compradas numa nota só). O pagamento continua um lançamento só em tesouraria_movimentos, com
-- id_veiculo = 0 ("sem veículo único"); cada parte fica aqui com o seu veículo e o seu valor.
-- A soma das partes é sempre o valor do pagamento. Estornar o pagamento derruba as partes juntas
-- (os relatórios só leem partes de pagamento ativo).
--
-- Rode com:
--   node migrations/run.js migrations/2026-12-03_tesouraria_divisao_veiculos.sql

CREATE TABLE IF NOT EXISTS tesouraria_movimento_veiculos (
    id INT AUTO_INCREMENT PRIMARY KEY,
    id_movimento INT NOT NULL,
    id_veiculo INT NOT NULL,
    descricao VARCHAR(200) NULL,
    valor DECIMAL(12,2) NOT NULL,
    litros DECIMAL(10,2) NULL,
    odometro INT NULL,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_tmv_movimento (id_movimento),
    KEY idx_tmv_veiculo (id_veiculo),
    CONSTRAINT fk_tmv_movimento FOREIGN KEY (id_movimento) REFERENCES tesouraria_movimentos(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
