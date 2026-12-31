-- Phase 2A.1: additive schema fidelity. Never alter the SQLite runtime.
CREATE TABLE legacy_auth_accounts (
  id text PRIMARY KEY,
  email citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL,
  subject_id text NOT NULL,
  disabled boolean NOT NULL DEFAULT false
);
CREATE TABLE legacy_auth_sessions (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES legacy_auth_accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX legacy_auth_sessions_account_idx ON legacy_auth_sessions(account_id, expires_at);
ALTER TABLE student_profiles ADD COLUMN preferred_name text;
ALTER TABLE student_profiles ADD COLUMN campus_id text REFERENCES campuses(id);
ALTER TABLE handover_records ADD COLUMN storage_location_label text;
ALTER TABLE proxy_requests ADD COLUMN authorization_code_ciphertext text;
ALTER TABLE proxy_requests ADD COLUMN created_at timestamptz;
ALTER TABLE proxy_requests ADD COLUMN rejection_reason text;
ALTER TABLE proxy_requests ADD COLUMN cancelled_at timestamptz;
ALTER TABLE audit_events ADD COLUMN legacy_actor_id text;
ALTER TABLE email_outbox ADD COLUMN legacy_notification_id text;
CREATE TABLE legacy_snapshot_metadata (
  id text PRIMARY KEY,
  version integer NOT NULL CHECK (version >= 0)
);
CREATE TABLE shelf_search_attempts (
  id text PRIMARY KEY,
  parcel_id text NOT NULL REFERENCES parcels(id),
  staff_user_id text NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL,
  found boolean NOT NULL,
  searched_location_id text REFERENCES storage_locations(id),
  note text
);
CREATE INDEX shelf_search_attempts_parcel_idx ON shelf_search_attempts(parcel_id, started_at);
