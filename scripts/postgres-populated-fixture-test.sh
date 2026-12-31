#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

: "${UNIMAIL_PG_TEST_DB:?Set an explicit disposable database name}"
case "$UNIMAIL_PG_TEST_DB" in
  unimail_phase2a5_test_*) ;;
  *) echo "Refusing database cleanup: name must begin unimail_phase2a5_test_" >&2; exit 1 ;;
esac

SQLITE_PATH="$(mktemp /tmp/unimail-phase2a3-fixture.XXXXXX)"
database_created=0
cleanup() {
  local status=$?
  if (( database_created )); then
    if ! dropdb "$UNIMAIL_PG_TEST_DB" >/dev/null 2>&1; then
      echo "cleanup failed for database created by this invocation: $UNIMAIL_PG_TEST_DB" >&2
      (( status == 0 )) && status=1
    fi
  fi
  rm -f "$SQLITE_PATH"
  exit "$status"
}
trap cleanup EXIT

if ! createdb "$UNIMAIL_PG_TEST_DB"; then
  echo "Refusing to continue: createdb did not create $UNIMAIL_PG_TEST_DB" >&2
  exit 1
fi
database_created=1

if [[ "${UNIMAIL_PG_FIXTURE_TEST_MODE:-}" == "cleanup-only" ]]; then
  eval "${UNIMAIL_PG_FIXTURE_TEST_COMMAND:-true}"
  exit $?
fi

UNIMAIL_DB="$SQLITE_PATH" UNIMAIL_SEED_PASSWORD='phase2a3-synthetic-password' node - <<'NODE'
const { Store } = require('./backend/dist/backend/src/store');
const { DatabaseSync } = require('node:sqlite');
const store = new Store(process.env.UNIMAIL_DB);
const data = store.read();
const db = new DatabaseSync(process.env.UNIMAIL_DB);
const accountRow = db.prepare('SELECT id,email FROM accounts ORDER BY id LIMIT 1').get();
if (!accountRow) throw new Error('synthetic account fixture was not seeded');
db.prepare('INSERT INTO sessions (token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)').run('synthetic-session-valid-hash', accountRow.id, '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
db.prepare('INSERT INTO sessions (token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)').run('synthetic-session-expired-hash', accountRow.id, '2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00.000Z');
const notificationIds = data.notifications.slice(0, 3).map((notification) => notification.id);
if (notificationIds.length !== 3) throw new Error('synthetic notification fixture is unexpectedly short');
db.prepare('INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,last_error,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('outbox-pending', notificationIds[0], 'student1@synthetic.invalid', 'Synthetic pending', 'Synthetic pending body', 'pending', 2, '2026-01-02T00:00:00.000Z', null, '2026-01-01T00:00:00.000Z', null);
db.prepare('INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,last_error,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('outbox-sent', notificationIds[1], 'student2@synthetic.invalid', 'Synthetic sent', 'Synthetic sent body', 'sent', 1, null, null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
db.prepare('INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,last_error,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('outbox-failed', notificationIds[2], 'student3@synthetic.invalid', 'Synthetic failed', 'Synthetic failed body', 'failed', 4, '2026-01-03T00:00:00.000Z', 'synthetic delivery failure', '2026-01-01T00:00:00.000Z', null);
db.prepare('INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,last_error,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('outbox-password-reset', 'password-reset-synthetic-reference', 'reset@synthetic.invalid', 'Synthetic reset', 'Synthetic reset body', 'sent', 1, null, null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:02:00.000Z');
db.prepare('INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,last_error,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('outbox-unknown-orphan', 'unknown-synthetic-reference', 'orphan@synthetic.invalid', 'Synthetic orphan', 'Synthetic orphan body', 'failed', 3, '2026-01-04T00:00:00.000Z', 'synthetic orphan failure', '2026-01-01T00:00:00.000Z', null);
db.close();
NODE

psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0001_foundation/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0002_fidelity/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0003_pickup_credentials/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0004_auth_reset_tokens/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0005_transactional_outbox/migration.sql >/dev/null
POSTGRES_MIGRATION_URL="postgresql://localhost/$UNIMAIL_PG_TEST_DB" UNIMAIL_POSTGRES_ALLOW_LOCAL=true node backend/dist/backend/src/migration/import-postgres.js "$SQLITE_PATH" >/tmp/unimail-phase2a3-import-report.json
# 0006 must apply cleanly on top of imported (populated) data without changing it.
before_parcels="$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM parcels')"
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0006_university_operations/migration.sql >/dev/null
# 0007 on populated data: every existing location becomes an individual slot; assignments are kept.
before_assigned="$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM parcels WHERE storage_location_id IS NOT NULL')"
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0007_storage_kinds/migration.sql >/dev/null
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM parcels WHERE storage_location_id IS NOT NULL')" = "$before_assigned"
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM storage_locations WHERE storage_kind <> 'individual_slot' OR capacity <> 1")" = 0
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM parcels')" = "$before_parcels"
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM parcels WHERE returned_at IS NOT NULL")" = 0

test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM legacy_auth_sessions')" = 2
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM email_outbox')" = 5
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM email_outbox WHERE status IN ('pending','sent','failed')")" = 5
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM email_outbox WHERE next_attempt_at IS NOT NULL")" = 3
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM email_outbox WHERE sent_at IS NOT NULL")" = 2
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM email_outbox WHERE notification_id IS NOT NULL")" = 3
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM email_outbox WHERE notification_id IS NULL AND legacy_notification_id IN ('password-reset-synthetic-reference','unknown-synthetic-reference')")" = 2
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc "SELECT count(*) FROM information_schema.columns WHERE table_name='pickup_credentials' AND column_name='code'")" = 0
psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) AS sessions FROM legacy_auth_sessions; SELECT status,count(*) FROM email_outbox GROUP BY status ORDER BY status;'
echo "Populated PostgreSQL persistence fixture passed: $UNIMAIL_PG_TEST_DB"
