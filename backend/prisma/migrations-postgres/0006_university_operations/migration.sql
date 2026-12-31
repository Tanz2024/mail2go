-- University-grade operations (staging/test only; the SQLite runtime is unaffected).
-- Explicit permission grants, append-only security events, versioned centre
-- policies, unclaimed/return workflow, idempotent scheduled actions, shared rate
-- limiting, retention configuration with legal holds, and monitoring state.

CREATE TABLE permission_grants (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission text NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('university','campus','centre')),
  scope_id text NOT NULL,
  source text NOT NULL,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by text
);
CREATE UNIQUE INDEX permission_grants_active_idx ON permission_grants(user_id, permission, scope_type, scope_id) WHERE revoked_at IS NULL;

CREATE TABLE security_events (
  seq bigserial PRIMARY KEY,
  id text NOT NULL UNIQUE,
  at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL,
  actor_id text,
  account_id text,
  collection_centre_id text REFERENCES collection_centres(id),
  detail text NOT NULL,
  request_id text
);
CREATE INDEX security_events_action_at_idx ON security_events(action, at);

CREATE FUNCTION unimail_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER security_events_append_only BEFORE UPDATE OR DELETE ON security_events FOR EACH ROW EXECUTE FUNCTION unimail_reject_mutation();
CREATE TRIGGER security_events_no_truncate BEFORE TRUNCATE ON security_events FOR EACH STATEMENT EXECUTE FUNCTION unimail_reject_mutation();

CREATE TABLE centre_policy_versions (
  id text PRIMARY KEY,
  collection_centre_id text NOT NULL REFERENCES collection_centres(id),
  version integer NOT NULL CHECK (version > 0),
  effective_from timestamptz NOT NULL,
  policy jsonb NOT NULL,
  change_note text NOT NULL CHECK (length(change_note) BETWEEN 5 AND 500),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (collection_centre_id, version)
);
CREATE TRIGGER centre_policy_versions_append_only BEFORE UPDATE OR DELETE ON centre_policy_versions FOR EACH ROW EXECUTE FUNCTION unimail_reject_mutation();

ALTER TABLE parcels ADD COLUMN returned_at timestamptz;
ALTER TABLE parcels ADD COLUMN category text;
ALTER TABLE handover_records ADD COLUMN verification jsonb;

CREATE TABLE return_cases (
  id text PRIMARY KEY,
  parcel_id text NOT NULL REFERENCES parcels(id),
  collection_centre_id text NOT NULL REFERENCES collection_centres(id),
  status text NOT NULL CHECK (status IN ('review','authorized','returned','cancelled')),
  reason text NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  authorized_by text,
  authorized_at timestamptz,
  policy_version_id text REFERENCES centre_policy_versions(id),
  approval_reference text,
  returned_by text,
  returned_at timestamptz,
  carrier_reference text,
  cancelled_by text,
  cancelled_at timestamptz,
  cancel_reason text,
  -- Two-person rule and authorisation-before-return, enforced by the database too.
  CHECK (authorized_by IS NULL OR authorized_by <> requested_by),
  CHECK (status NOT IN ('authorized','returned') OR (authorized_by IS NOT NULL AND policy_version_id IS NOT NULL AND approval_reference IS NOT NULL)),
  CHECK (status <> 'returned' OR (returned_by IS NOT NULL AND carrier_reference IS NOT NULL))
);
CREATE UNIQUE INDEX return_cases_one_open_idx ON return_cases(parcel_id) WHERE status IN ('review','authorized');

CREATE TABLE scheduled_action_keys (
  key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('reminder','escalation')),
  parcel_id text NOT NULL REFERENCES parcels(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rate_limit_counters (
  key text NOT NULL,
  window_start bigint NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, window_start)
);

CREATE TABLE retention_policies (
  category text PRIMARY KEY CHECK (category IN ('operational_audit','security_audit','collections','notifications','email_outbox','returns')),
  retention_days integer CHECK (retention_days IS NULL OR retention_days BETWEEN 30 AND 3650),
  approval_reference text,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (category <> 'security_audit' OR retention_days IS NULL)
);

CREATE TABLE legal_holds (
  id text PRIMARY KEY,
  scope_type text NOT NULL CHECK (scope_type IN ('parcel','student','centre')),
  scope_id text NOT NULL,
  reason text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_by text,
  released_at timestamptz
);

CREATE TABLE oidc_pending_states (state_hash text PRIMARY KEY, nonce text NOT NULL, verifier text NOT NULL, next_path text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE alert_state (rule_id text PRIMARY KEY, state text NOT NULL CHECK (state IN ('ok','firing')), since timestamptz NOT NULL, last_notified_at timestamptz, value double precision);
CREATE TABLE alert_rules (rule_id text PRIMARY KEY, enabled boolean NOT NULL, threshold double precision NOT NULL, updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE worker_heartbeats (name text PRIMARY KEY, at timestamptz NOT NULL, ok boolean NOT NULL, detail text);
