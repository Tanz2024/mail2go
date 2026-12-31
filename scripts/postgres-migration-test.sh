#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

: "${UNIMAIL_PG_TEST_DB:?Set an explicit disposable database name, e.g. unimail_phase15_test_20261019}"
case "$UNIMAIL_PG_TEST_DB" in
  unimail_phase2a3_test_*) ;;
  *) echo "Refusing cleanup: database name must begin unimail_phase2a3_test_" >&2; exit 1 ;;
esac

createdb "$UNIMAIL_PG_TEST_DB" 2>/dev/null || { echo "Database already exists; refusing to reuse it" >&2; exit 1; }
cleanup() { dropdb "$UNIMAIL_PG_TEST_DB"; }
trap cleanup EXIT
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0001_foundation/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0002_fidelity/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0003_pickup_credentials/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0004_auth_reset_tokens/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0005_transactional_outbox/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0006_university_operations/migration.sql >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f backend/prisma/migrations-postgres/0007_storage_kinds/migration.sql >/dev/null
echo "PostgreSQL schema integration test passed: migrations 0001_foundation and 0002_fidelity: $UNIMAIL_PG_TEST_DB"
