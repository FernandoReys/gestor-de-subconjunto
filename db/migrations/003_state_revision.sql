-- Proteção contra edição simultânea (controle otimista de concorrência).
-- Não destrutiva: aplique em transação, depois de backup/branch do banco, ANTES de publicar o código que a usa.
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0;

-- Bloqueia a linha de app_settings até o fim da transação, confere se o cliente partiu
-- da revisão atual e avança a revisão. Se outro dispositivo salvou antes, aborta com SQLSTATE GS409.
CREATE OR REPLACE FUNCTION gestor_claim_revision(expected bigint) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE current_revision bigint;
BEGIN
  INSERT INTO app_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  SELECT revision INTO current_revision FROM app_settings WHERE id = 1 FOR UPDATE;
  IF current_revision IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Os dados foram alterados por outra sessão (revisão %, esperada %).', current_revision, expected
      USING ERRCODE = 'GS409';
  END IF;
  UPDATE app_settings SET revision = current_revision + 1 WHERE id = 1;
  RETURN current_revision + 1;
END;
$$;
