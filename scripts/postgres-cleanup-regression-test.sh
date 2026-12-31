#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d /tmp/unimail-cleanup-regression.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
mkdir "$BIN"

cat >"$BIN/createdb" <<'SH'
#!/usr/bin/env bash
if [[ "${MOCK_CREATEDB_STATUS:-0}" != 0 ]]; then exit "$MOCK_CREATEDB_STATUS"; fi
exit 0
SH
cat >"$BIN/dropdb" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$MOCK_DROPDB_LOG"
exit "${MOCK_DROPDB_STATUS:-0}"
SH
chmod +x "$BIN/createdb" "$BIN/dropdb"

run_case() {
  local name="$1" expected="$2" createdb_status="$3" dropdb_status="$4" command="$5"
  : >"$TMP/dropdb.log"
  set +e
  PATH="$BIN:$PATH" MOCK_CREATEDB_STATUS="$createdb_status" MOCK_DROPDB_STATUS="$dropdb_status" MOCK_DROPDB_LOG="$TMP/dropdb.log" \
    UNIMAIL_PG_TEST_DB="unimail_phase2a5_test_${name}" UNIMAIL_PG_FIXTURE_TEST_MODE=cleanup-only \
    UNIMAIL_PG_FIXTURE_TEST_COMMAND="$command" bash "$ROOT/scripts/postgres-populated-fixture-test.sh"
  local actual=$?
  set -e
  [[ "$actual" == "$expected" ]] || { echo "$name: expected exit $expected, got $actual" >&2; return 1; }
  if [[ "$createdb_status" != 0 ]]; then
    [[ ! -s "$TMP/dropdb.log" ]] || { echo "$name: dropdb was called after failed creation" >&2; return 1; }
  elif [[ "${dropdb_status}" == 0 ]]; then
    grep -Fxq "unimail_phase2a5_test_${name}" "$TMP/dropdb.log" || { echo "$name: exact created database was not dropped" >&2; return 1; }
  else
    grep -Fxq "unimail_phase2a5_test_${name}" "$TMP/dropdb.log" || { echo "$name: cleanup was not attempted" >&2; return 1; }
  fi
}

run_case already-exists 1 1 0 true
run_case later-failure 7 0 0 'exit 7'
run_case success 0 0 0 true
run_case test-and-cleanup-fail 7 0 1 'exit 7'
run_case cleanup-only-fail 1 0 1 true
echo "PostgreSQL cleanup regression passed: failed creation is never dropped and cleanup preserves ownership/status"
