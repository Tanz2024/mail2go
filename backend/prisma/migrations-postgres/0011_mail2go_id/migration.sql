-- 0011: Mail2Go ID — passkeys (WebAuthn), passwordless enrollment, session metadata, recovery approval.
-- Forward-only and additive: no existing row is changed or removed. Feature-flagged (UNIMAIL_ID_ENABLED).

-- Registered passkeys. The credential id is globally unique (no credential can belong to two accounts).
CREATE TABLE webauthn_credentials (
  id text PRIMARY KEY,                         -- credential id, base64url
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key bytea NOT NULL,                   -- COSE public key
  sign_count bigint NOT NULL DEFAULT 0,
  transports text[],
  device_type text,                            -- singleDevice | multiDevice
  backed_up boolean,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text
);
CREATE INDEX webauthn_credentials_active_idx ON webauthn_credentials(user_id) WHERE revoked_at IS NULL;

-- WebAuthn challenges: random, single-use, short-lived. Registration challenges are bound to a user.
CREATE TABLE webauthn_challenges (
  id text PRIMARY KEY,
  challenge text NOT NULL UNIQUE,
  purpose text NOT NULL CHECK (purpose IN ('registration','authentication','reauthentication')),
  user_id text REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webauthn_challenges_expiry_idx ON webauthn_challenges(expires_at);

-- Email links used by Mail2Go ID (mailbox proof only; never a staff permission).
ALTER TABLE email_verifications DROP CONSTRAINT IF EXISTS email_verifications_purpose_check;
ALTER TABLE email_verifications ADD CONSTRAINT email_verifications_purpose_check CHECK (purpose IN ('student_registration','google_link','id_student_enrollment','id_staff_application','id_passkey_setup','id_recovery'));
ALTER TABLE email_verifications ADD COLUMN user_id text REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE email_verifications ADD COLUMN staff_number text;

-- Session metadata for device/session management, idle timeout and step-up re-authentication.
ALTER TABLE legacy_auth_sessions ADD COLUMN session_id text;
ALTER TABLE legacy_auth_sessions ADD COLUMN auth_method text;
ALTER TABLE legacy_auth_sessions ADD COLUMN user_agent text;
ALTER TABLE legacy_auth_sessions ADD COLUMN last_seen_at timestamptz;
ALTER TABLE legacy_auth_sessions ADD COLUMN reauth_at timestamptz;
-- Every new session records activity, whichever sign-in created it (password, Google, SSO, passkey),
-- so the inactivity limit applies to all of them. Existing sessions keep NULL (absolute 8 h only).
ALTER TABLE legacy_auth_sessions ALTER COLUMN last_seen_at SET DEFAULT now();
CREATE UNIQUE INDEX legacy_auth_sessions_session_id_idx ON legacy_auth_sessions(session_id) WHERE session_id IS NOT NULL;

-- Staff applications carry the staff id the applicant gave (an identifier, never a secret).
ALTER TABLE staff_access_requests ADD COLUMN staff_number text;

-- Staff / administrator recovery: an email link alone is never enough. A different administrator
-- approves first; the requester then still has to prove the mailbox, and re-enrolls a passkey.
CREATE TABLE account_recovery_requests (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending','approved','rejected','completed','expired')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by text REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  completed_at timestamptz
);
CREATE UNIQUE INDEX account_recovery_one_open_idx ON account_recovery_requests(user_id) WHERE status IN ('pending','approved');
