#!/usr/bin/env bash
# Real-browser Mail2Go ID (passkeys): Next.js → Nest (PostgreSQL) → outbox worker → capture relay.
# Chromium's virtual authenticator (DevTools WebAuthn domain) stands in for Face ID / Touch ID /
# Windows Hello. Disposable database and synthetic identities only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_staging_test_id_${$}_$(date +%s)"
STAGING_PORT="${STAGING_PORT:-4727}" RELAY_PORT="${RELAY_PORT:-4728}"
WORK="$(mktemp -d)"; CAPTURE="$WORK/mail.jsonl"; pids=()
cleanup() { local s=$?; for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npx tsc -p backend/tsconfig.json
SETUP_TOKEN="admin-setup-token-$(node -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')"
SETUP_HASH=$(node -e 'console.log(require("node:crypto").createHash("sha256").update(process.argv[1]).digest("hex"))' "$SETUP_TOKEN")
psql "$DB" -v ON_ERROR_STOP=1 -q --set=sh="$SETUP_HASH" <<'SQL'
INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu');
INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A');
INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','Mon–Fri 9:00–17:00');
INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc-1','cc','A',1,1,'M','shared_shelf',10);
INSERT INTO users (id,email,display_name,status) VALUES ('adm','admin@example.edu','Centre Admin','active');
INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('adm','supervisor','cc');
INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('adm','c',now());
INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('adm','cc',now());
INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g1','adm','admin.staff.manage','campus','c','synthetic','test');
INSERT INTO legacy_auth_accounts VALUES ('a-adm','admin@example.edu','!passkey-only','staff','adm',false);
INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at,user_id) VALUES ('ev-adm','admin@example.edu','id_passkey_setup',:'sh',now()+interval '1 hour','adm');
SQL
CAPTURE="$CAPTURE" RELAY_PORT="$RELAY_PORT" node -e 'require("node:http").createServer((q,r)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{require("node:fs").appendFileSync(process.env.CAPTURE,JSON.stringify(JSON.parse(b))+"\n");r.writeHead(202);r.end()})}).listen(+process.env.RELAY_PORT,"127.0.0.1")' & pids+=($!)
export UNIMAIL_RUNTIME_PROVIDER=postgres UNIMAIL_POSTGRES_STAGING=true POSTGRES_RUNTIME_URL="postgresql://localhost/$DB" UNIMAIL_COOKIE_SECURE=false UNIMAIL_WEB_URL="http://localhost:3324" \
  UNIMAIL_MAIL_TRANSPORT=webhook UNIMAIL_MAIL_WEBHOOK_URL="http://127.0.0.1:$RELAY_PORT" UNIMAIL_REGISTRATION_UNIVERSITY_ID=u UNIMAIL_ID_ENABLED=true UNIMAIL_ID_PILOT_ALLOWED_EMAILS=2024777001@student.example.edu \
  UNIMAIL_RATE_LIMITS='{"id.passkey.source":{"limit":2000},"id.link.source":{"limit":2000},"id.enroll.source":{"limit":2000}}'
API_PORT="$STAGING_PORT" node backend/dist/backend/src/main.js & pids+=($!)
UNIMAIL_POSTGRES_WORKER_INTERVAL_MS=100 node backend/dist/backend/src/postgres-worker.js & pids+=($!)
for i in $(seq 1 80); do curl -sf "http://127.0.0.1:$STAGING_PORT/api/health" >/dev/null && break; sleep 0.2; done
STAGING_PORT="$STAGING_PORT" MAIL_CAPTURE_FILE="$CAPTURE" ADMIN_SETUP_TOKEN="$SETUP_TOKEN" npx playwright test -c frontend/playwright.postgres-mail2go-id.config.ts "$@"
