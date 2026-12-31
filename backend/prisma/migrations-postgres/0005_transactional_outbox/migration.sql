ALTER TABLE email_outbox ADD COLUMN idempotency_key text;
ALTER TABLE email_outbox ADD COLUMN lease_token text;
ALTER TABLE email_outbox ADD COLUMN lease_expires_at timestamptz;
ALTER TABLE email_outbox ADD COLUMN last_error_code text;
CREATE UNIQUE INDEX email_outbox_idempotency_key_idx ON email_outbox(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX email_outbox_lease_idx ON email_outbox(status, next_attempt_at, lease_expires_at);
