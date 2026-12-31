#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

: "${UNIMAIL_PG_TEST_DB:?Set an explicit disposable database name}"
: "${SQLITE_PATH:?Set SQLITE_PATH to a synthetic SQLite database}"
case "$UNIMAIL_PG_TEST_DB" in
  unimail_phase2a3_test_*) ;;
  *) echo "Refusing database cleanup: name must begin unimail_phase2a3_test_" >&2; exit 1 ;;
esac
test -f "$SQLITE_PATH" || { echo "SQLite fixture does not exist: $SQLITE_PATH" >&2; exit 1; }

createdb "$UNIMAIL_PG_TEST_DB"
cleanup() { dropdb "$UNIMAIL_PG_TEST_DB"; }
trap cleanup EXIT
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0001_foundation/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0002_fidelity/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0003_pickup_credentials/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0004_auth_reset_tokens/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0005_transactional_outbox/migration.sql >/dev/null
POSTGRES_MIGRATION_URL="postgresql://localhost/$UNIMAIL_PG_TEST_DB" UNIMAIL_POSTGRES_ALLOW_LOCAL=true node backend/dist/backend/src/migration/import-postgres.js "$SQLITE_PATH" >/tmp/unimail-phase2a2-import-report.json

test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM universities')" = 1
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM legacy_auth_accounts')" -gt 0
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) FROM parcels')" -gt 0
psql "$UNIMAIL_PG_TEST_DB" -Atc 'SELECT count(*) AS campuses FROM campuses; SELECT count(*) AS centres FROM collection_centres; SELECT count(*) AS students FROM student_profiles; SELECT count(*) AS parcels FROM parcels; SELECT count(*) AS auth_accounts FROM legacy_auth_accounts; SELECT count(*) AS outbox FROM email_outbox;'
echo "PostgreSQL persistence import test passed: $UNIMAIL_PG_TEST_DB"
