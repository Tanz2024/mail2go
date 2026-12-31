-- 0012: passwordless sign-in — authoritative eligibility registry and six-digit email OTP.
-- Forward-only and additive: no existing row is changed or removed. Feature-flagged (UNIMAIL_OTP_ENABLED).
-- Rollback in practice: set UNIMAIL_OTP_ENABLED=false; the new tables are then unused (see
-- docs/MAIL2GO_PASSWORDLESS_ROLLOUT.md). Nothing here is dropped by a later migration.

-- Who may sign in at all. Rows come only from an approved roster import or directory sync
-- (backend/src/eligibility-import.ts); an address that merely looks right is never enough.
CREATE TABLE eligible_identities (
  id text PRIMARY KEY,
  university_id text NOT NULL REFERENCES universities(id),
  identity_type text NOT NULL CHECK (identity_type IN ('student','staff')),
  identity_number text NOT NULL CHECK (identity_number ~ '^[A-Z0-9-]{3,20}$'),
  email citext NOT NULL CHECK (email::text = lower(email::text) AND position('@' in email::text) > 1),
  status text NOT NULL CHECK (status IN ('active','inactive','revoked')),
  campus_id text REFERENCES campuses(id),
  source text NOT NULL CHECK (length(source) BETWEEN 2 AND 80),
  source_reference text,
  verified_at timestamptz NOT NULL,
  -- The Mail2Go account provisioned from this record (set on first verified sign-in). One record per account.
  user_id text UNIQUE REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (university_id, identity_type, identity_number)
);
-- One institutional address belongs to exactly one identity in a university (no collisions across types).
CREATE UNIQUE INDEX eligible_identities_email_idx ON eligible_identities(university_id, email);
CREATE INDEX eligible_identities_status_idx ON eligible_identities(university_id, identity_type, status);

-- Every roster import / sync run (dry runs included): who, what file, what changed.
CREATE TABLE eligibility_imports (
  id text PRIMARY KEY,
  university_id text NOT NULL REFERENCES universities(id),
  source text NOT NULL,
  operator text NOT NULL,
  file_sha256 text NOT NULL,
  dry_run boolean NOT NULL,
  inserted integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  unchanged integer NOT NULL DEFAULT 0,
  deactivated integer NOT NULL DEFAULT 0,
  rejected integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- OTP challenges (table exists since 0001, unused until now): bind to the eligibility record and
-- allow a newer code to supersede an older one. code_hash is a keyed HMAC, never the code.
ALTER TABLE otp_challenges ADD COLUMN eligible_identity_id text REFERENCES eligible_identities(id);
ALTER TABLE otp_challenges ADD COLUMN superseded_at timestamptz;
CREATE INDEX otp_challenges_identity_open_idx ON otp_challenges(eligible_identity_id) WHERE consumed_at IS NULL AND superseded_at IS NULL;

-- Every OTP request, eligible or not, keyed only by keyed hashes. Limits count attempts (not just
-- sends) so an ineligible identity is throttled exactly like an eligible one (no enumeration).
CREATE TABLE otp_request_events (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  identity_key text NOT NULL,
  email_key text NOT NULL,
  ip_key text,
  outcome text NOT NULL CHECK (outcome IN ('sent','refused','rate_limited','budget_exhausted','cooldown','disabled')),
  reason text
);
CREATE INDEX otp_request_events_identity_idx ON otp_request_events(identity_key, at);
CREATE INDEX otp_request_events_email_idx ON otp_request_events(email_key, at);
CREATE INDEX otp_request_events_outcome_idx ON otp_request_events(outcome, at);

-- Temporary verification cooldown after repeated wrong codes; progressive but always time-limited.
CREATE TABLE otp_lockouts (
  identity_key text PRIMARY KEY,
  failures integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  lockouts integer NOT NULL DEFAULT 0,
  last_lockout_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- OTP emails: the code is never in body/html (they hold a placeholder). The worker decrypts it at send
-- time and clears the ciphertext once the row is final; a consumed or superseded challenge is not sent.
ALTER TABLE email_outbox ADD COLUMN secret_ciphertext text;
ALTER TABLE email_outbox ADD COLUMN otp_challenge_id text REFERENCES otp_challenges(id);

-- Students provisioned from the registry are recorded as such.
ALTER TABLE student_profiles DROP CONSTRAINT IF EXISTS student_profiles_identity_source_check;
ALTER TABLE student_profiles ADD CONSTRAINT student_profiles_identity_source_check CHECK (identity_source IN ('provisioned','entra_oidc','mailbox_verification','google_workspace','eligibility_registry'));
