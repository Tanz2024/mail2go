CREATE TABLE postgres_password_reset_tokens (id text PRIMARY KEY, account_id text NOT NULL REFERENCES legacy_auth_accounts(id) ON DELETE CASCADE, token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz);
CREATE INDEX postgres_reset_account_idx ON postgres_password_reset_tokens(account_id, used_at, expires_at);
