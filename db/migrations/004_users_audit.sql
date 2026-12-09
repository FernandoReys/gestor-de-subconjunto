-- Contas individuais com papéis e auditoria atribuída.
-- Não destrutiva e idempotente: aplique em transação, depois de backup/branch do banco
-- e depois da 003, ANTES de publicar o código que a usa.

-- users já existe desde a 002. external_subject continua obrigatório e recebe 'local:<usuário>'.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users (lower(username));
DO $$ BEGIN
  ALTER TABLE users ADD CONSTRAINT users_username_format CHECK (username ~ '^[a-z0-9._-]{3,40}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Limite de tentativas de login compartilhado entre instâncias serverless.
CREATE TABLE IF NOT EXISTS login_attempts (
  key text PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0,
  window_until timestamptz NOT NULL
);

-- audit_logs já existe desde a 002 (sem uso até agora).
ALTER TABLE audit_logs ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_name text NOT NULL DEFAULT 'sistema';
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS summary text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS audit_logs_user_idx ON audit_logs (user_id, occurred_at DESC);
