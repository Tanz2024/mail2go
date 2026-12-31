#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

SQLITE_PATH="$(mktemp /tmp/unimail-secret-redaction.XXXXXX)"
trap 'rm -f "$SQLITE_PATH"' EXIT
SECRET='distinctive-session-hash-must-not-appear'
UNIMAIL_DB="$SQLITE_PATH" UNIMAIL_SEED_PASSWORD='synthetic-only' SECRET="$SECRET" node - <<'NODE'
const { Store } = require('./backend/dist/backend/src/store');
const { DatabaseSync } = require('node:sqlite');
new Store(process.env.UNIMAIL_DB);
const db = new DatabaseSync(process.env.UNIMAIL_DB);
db.exec('PRAGMA foreign_keys=OFF');
db.prepare('INSERT INTO sessions (token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)').run(process.env.SECRET, 'missing-account', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
db.close();
NODE

if SECRET="$SECRET" SQLITE_PATH="$SQLITE_PATH" node - <<'NODE'
const { readAndValidateSqlite } = require('./backend/dist/backend/src/migration/validate-sqlite');
const result = readAndValidateSqlite(process.env.SQLITE_PATH);
const message = result.report.errors.join('\n');
if (result.report.valid || message.includes(process.env.SECRET) || !message.includes('missing account')) process.exit(1);
NODE
then
  echo "Secret-redaction regression passed"
else
  echo "Secret-redaction regression failed" >&2
  exit 1
fi
