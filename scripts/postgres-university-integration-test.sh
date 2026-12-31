#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

# Real-PostgreSQL integration test for migration 0006: shared rate limiting across
# independent connection pools, append-only triggers, return-case constraints and
# idempotent scheduled actions. Synthetic data only; disposable database only.

: "${UNIMAIL_PG_TEST_DB:?Set an explicit disposable database name, e.g. unimail_test_univ_$(date +%Y%m%d%H%M%S)}"
case "$UNIMAIL_PG_TEST_DB" in
  unimail_test_univ_*) ;;
  *) echo "Refusing: database name must begin unimail_test_univ_" >&2; exit 1 ;;
esac

created=0
cleanup() {
  local status=$?
  if (( created )); then
    dropdb "$UNIMAIL_PG_TEST_DB" >/dev/null 2>&1 || { echo "cleanup failed for $UNIMAIL_PG_TEST_DB" >&2; (( status == 0 )) && status=1; }
  fi
  exit "$status"
}
trap cleanup EXIT

createdb "$UNIMAIL_PG_TEST_DB" 2>/dev/null || { echo "Database already exists or cannot be created; refusing to reuse it" >&2; exit 1; }
created=1
for m in $(ls backend/prisma/migrations-postgres); do
  psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f "backend/prisma/migrations-postgres/$m/migration.sql" >/dev/null
done
POSTGRES_UNIVERSITY_TEST_URL="postgresql://localhost/$UNIMAIL_PG_TEST_DB" npx vitest run --config frontend/vitest.config.mts frontend/tests/postgres-university.test.ts
echo "PostgreSQL university operations integration passed: $UNIMAIL_PG_TEST_DB"
