-- 0009: complete parcel email notifications (forward-only, additive; existing rows are unchanged).

-- HTML alternative alongside the existing plain-text body; NULL for rows queued before 0009.
ALTER TABLE email_outbox ADD COLUMN html_body text;
-- Notification kind on the outbox row (received, ready, hold, released, collected, reminder, account…).
ALTER TABLE email_outbox ADD COLUMN kind text;

-- One row per (parcel, ready cycle, reminder stage): the primary key is the duplicate guard,
-- so concurrent workers can never queue the same reminder twice.
CREATE TABLE parcel_reminders (
  parcel_id text NOT NULL REFERENCES parcels(id) ON DELETE CASCADE,
  ready_at timestamptz NOT NULL,
  stage integer NOT NULL CHECK (stage >= 1),
  notification_id text REFERENCES notifications(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (parcel_id, ready_at, stage)
);

-- Scheduler scan: only ready parcels, oldest first.
CREATE INDEX parcels_ready_due_idx ON parcels(ready_at) WHERE status = 'ready';
-- Student notification list, newest first, keyset-paginated.
CREATE INDEX notifications_student_created_idx ON notifications(student_user_id, created_at DESC, id DESC);
