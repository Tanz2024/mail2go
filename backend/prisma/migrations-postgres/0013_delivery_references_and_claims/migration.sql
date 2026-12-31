-- 0013: student delivery references and parcel ownership claims (forward-only, additive; no existing
-- row is changed). Rollback in practice: stop serving the new endpoints (code revert); these tables are
-- then unused. See MAIL2GO_SMART_RECIPIENT_MATCHING_REPORT.md.

-- A permanent address-routing reference per student ("M2G-" + 8 random characters from an alphabet with
-- no look-alikes). NOT a login, ownership token or pickup credential: it only tells staff which account
-- the sender addressed, and is checked like any other label identifier. References are never deleted, so
-- the primary key guarantees one is never reused for another student; rotation retires the old one.
CREATE TABLE delivery_references (
  reference text PRIMARY KEY CHECK (reference ~ '^M2G-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$'),
  user_id text NOT NULL REFERENCES users(id),
  status text NOT NULL CHECK (status IN ('active','retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  CHECK (status = 'active' OR retired_at IS NOT NULL)
);
CREATE UNIQUE INDEX delivery_references_one_active_idx ON delivery_references(user_id) WHERE status = 'active';

-- A signed-in student's claim that an unidentified parcel is theirs. The tracking number is stored only as
-- a hash (claims can't be used to list parcels); the evidence is the student's own shipment/order record,
-- kept as a reference hash plus a short note, purged after the retention period.
CREATE TABLE parcel_claims (
  id text PRIMARY KEY,
  student_user_id text NOT NULL REFERENCES users(id),
  campus_id text NOT NULL REFERENCES campuses(id),
  parcel_id text REFERENCES parcels(id),
  tracking_hash text NOT NULL,
  tracking_last4 text NOT NULL,
  courier text,
  evidence_type text NOT NULL CHECK (evidence_type IN ('courier_app','online_store_order','courier_email')),
  evidence_reference_hash text NOT NULL,
  evidence_note text CHECK (evidence_note IS NULL OR length(evidence_note) <= 500),
  status text NOT NULL CHECK (status IN ('invited','pending','more_info','approved','rejected')),
  decided_by text REFERENCES users(id),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  evidence_purge_after timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE parcel_claims ADD COLUMN invited_at timestamptz;
-- One open claim per student per tracking number; many students may claim the same parcel (conflicts).
CREATE UNIQUE INDEX parcel_claims_one_open_idx ON parcel_claims(student_user_id, tracking_hash) WHERE status IN ('pending','more_info');
CREATE INDEX parcel_claims_queue_idx ON parcel_claims(campus_id, status, created_at);
CREATE INDEX parcel_claims_parcel_idx ON parcel_claims(parcel_id) WHERE parcel_id IS NOT NULL;
CREATE INDEX parcel_claims_unlinked_idx ON parcel_claims(tracking_hash) WHERE parcel_id IS NULL AND status IN ('pending','more_info');
