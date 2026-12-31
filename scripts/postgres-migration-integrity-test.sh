#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

: "${UNIMAIL_PG_TEST_DB:?Set an explicit disposable database name, e.g. unimail_phase16_test_20261019}"
case "$UNIMAIL_PG_TEST_DB" in
  unimail_phase16_test_*) ;;
  *) echo "Refusing cleanup: database name must begin unimail_phase16_test_" >&2; exit 1 ;;
esac

createdb "$UNIMAIL_PG_TEST_DB" 2>/dev/null || { echo "Database already exists; refusing to reuse it" >&2; exit 1; }
cleanup() { dropdb "$UNIMAIL_PG_TEST_DB"; }
trap cleanup EXIT
# The import targets the current schema, so every migration is applied.
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
expected_parcels="$(node -e 'const {readAndValidateSqlite}=require("./backend/dist/backend/src/migration/validate-sqlite");console.log(readAndValidateSqlite(process.argv[1]).data.parcels.length)' "${SQLITE_PATH:-data/unimail.sqlite}")"
(( expected_parcels > 0 )) || { echo "The SQLite fixture has no parcels" >&2; exit 1; }
export POSTGRES_MIGRATION_URL="postgresql://localhost/$UNIMAIL_PG_TEST_DB" UNIMAIL_POSTGRES_ALLOW_LOCAL=true
node backend/dist/backend/src/migration/import-postgres.js "${SQLITE_PATH:-data/unimail.sqlite}" >/dev/null
node backend/dist/backend/src/migration/import-postgres.js "${SQLITE_PATH:-data/unimail.sqlite}" >/dev/null
psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -c "UPDATE users SET display_name = 'synthetic-conflict' WHERE id = 'stu-aina'" >/dev/null
if node backend/dist/backend/src/migration/import-postgres.js "${SQLITE_PATH:-data/unimail.sqlite}" >/dev/null 2>&1; then
  echo "Expected conflicting student import to fail" >&2
  exit 1
fi
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atqc "SELECT display_name FROM users WHERE id='stu-aina'")" = "synthetic-conflict"
test "$(psql "$UNIMAIL_PG_TEST_DB" -Atqc "SELECT count(*) FROM parcels")" = "$expected_parcels"
echo "PostgreSQL integrity test passed: repeat import, conflict rejection and rollback"
