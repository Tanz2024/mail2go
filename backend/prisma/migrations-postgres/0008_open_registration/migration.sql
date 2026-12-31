-- 0008: verified open registration (forward-only, additive; no existing rows are changed).

-- OIDC authorization requests in flight (state is stored only as a SHA-256 hash; single use).
CREATE TABLE oidc_pending_logins (
  state_hash text PRIMARY KEY,
  nonce text NOT NULL,
  verifier text NOT NULL,
  next_path text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX oidc_pending_created_idx ON oidc_pending_logins(created_at);

-- What the identity provider asserted at link time and most recent sign-in (audit/reconciliation).
ALTER TABLE identity_provider_accounts ADD COLUMN tenant_id text;
ALTER TABLE identity_provider_accounts ADD COLUMN email citext;
ALTER TABLE identity_provider_accounts ADD COLUMN last_login_at timestamptz;

-- Onboarding and how the student identity was established. NULL source = provisioned before 0008.
ALTER TABLE student_profiles ADD COLUMN onboarded_at timestamptz;
ALTER TABLE student_profiles ADD COLUMN identity_source text CHECK (identity_source IN ('provisioned','entra_oidc','mailbox_verification'));

-- Mailbox-ownership proof for self-registration (token stored only as a hash; single use).
CREATE TABLE email_verifications (
  id text PRIMARY KEY,
  email citext NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('student_registration')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verifications_email_idx ON email_verifications(email, purpose, used_at, expires_at);

-- Staff never self-assign access: a verified identity can only ask; an administrator decides.
CREATE TABLE staff_access_requests (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  university_id text NOT NULL REFERENCES universities(id),
  note text,
  status text NOT NULL CHECK (status IN ('pending','approved','rejected','withdrawn')),
  decided_by text REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX staff_access_one_pending_idx ON staff_access_requests(user_id) WHERE status = 'pending';
CREATE INDEX staff_access_queue_idx ON staff_access_requests(university_id, status, created_at);
