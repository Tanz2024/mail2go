#!/usr/bin/env bash
# Runs the PostgreSQL tests one after another (or only those named: scripts/test-postgres.sh self-hosting otp).
# Browser suites (…-browser-test.sh) are included when WITH_BROWSER=true.
set -uo pipefail
cd "$(dirname "$0")/.."
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-5432}" UNIMAIL_POSTGRES_ALLOW_LOCAL=true
failed=() passed=0
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

# Some scripts only accept a database whose name says it may be deleted; each has its own prefix.
database_for() {
  case "$1" in
    migration|persistence) echo unimail_phase2a3_test_ ;;
    migration-integrity) echo unimail_phase16_test_ ;;
    populated-fixture) echo unimail_phase2a5_test_ ;;
    parcel-workflow-integration) echo unimail_phase2a8_test_ ;;
    outbox-integration) echo unimail_outbox_test_ ;;
    worker-process) echo unimail_worker_test_ ;;
    university-integration) echo unimail_test_univ_ ;;
    *) echo unimail_staging_test_ ;;
  esac
}

# Two scripts copy a SQLite trial database; start the trial server once to create one.
npm run -s api:build || exit 1
UNIMAIL_RUNTIME_PROVIDER=sqlite UNIMAIL_DB="$work/trial.sqlite" API_PORT=8790 node backend/dist/backend/src/main.js > "$work/trial.log" 2>&1 & trial=$!
for _ in $(seq 60); do curl -sf http://127.0.0.1:8790/api/health > /dev/null && break; sleep .25; done
kill "$trial"; wait "$trial" 2>/dev/null

for script in scripts/postgres-*-test.sh; do
  name="${script#scripts/postgres-}"; name="${name%-test.sh}"
  if [[ "$name" == *browser && "${WITH_BROWSER:-}" != true ]]; then continue; fi
  if [[ $# -gt 0 ]]; then wanted=false; for a in "$@"; do [[ "$name" == *"$a"* ]] && wanted=true; done; $wanted || continue; fi
  log="$(mktemp)"
  if UNIMAIL_PG_TEST_DB="$(database_for "$name")$$_$RANDOM" SQLITE_PATH="$work/trial.sqlite" bash "$script" > "$log" 2>&1; then echo "ok    $name"; passed=$((passed + 1)); else echo "FAIL  $name"; tail -30 "$log"; failed+=("$name"); fi
  rm -f "$log"
done
if [[ $# -eq 0 ]]; then
  # Unit tests that need a real server.
  db="unimail_provider_test_$$"; createdb "$db"
  if POSTGRES_PROVIDER_TEST_URL="postgresql://$PGHOST:$PGPORT/$db" npx vitest run --config frontend/vitest.config.mts frontend/tests/postgres-provider.test.ts > /dev/null 2>&1; then echo "ok    provider"; passed=$((passed + 1)); else echo "FAIL  provider"; failed+=(provider); fi
  dropdb "$db"
fi
echo "$passed passed, ${#failed[@]} failed${failed[*]:+: ${failed[*]}}"
[[ ${#failed[@]} -eq 0 && $passed -gt 0 ]]
