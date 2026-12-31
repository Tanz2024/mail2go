#!/usr/bin/env bash
# Real-browser passwordless sign-in: Next.js → Nest (PostgreSQL) → outbox worker → stub Resend API.
# Registry loaded with the eligibility-import tool; codes read from the captured provider calls.
# Chromium's virtual authenticator stands in for Face ID / Touch ID. Disposable database, synthetic data.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_staging_test_otp_${$}_$(date +%s)"
STAGING_PORT="${STAGING_PORT:-4731}" RELAY_PORT="${RELAY_PORT:-4732}"
WORK="$(mktemp -d)"; CAPTURE="$WORK/mail.jsonl"; pids=()
cleanup() { local s=$?; for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; rm -rf "$WORK"; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npx tsc -p backend/tsconfig.json
psql "$DB" -v ON_ERROR_STOP=1 -q <<'SQL'
INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu');
INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','NTH','North campus (synthetic)'),('cb','u','STH','South campus (synthetic)');
INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Mail Centre A','Block A','Mon–Fri 9:00–17:00'),('ccb','cb','CB','Mail Centre B','Block B','Mon–Fri 9:00–17:00');
INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc-1','cc','A',1,1,'M','shared_shelf',10);
SQL
cat > "$WORK/roster.csv" <<'CSV'
identity_type,identity_number,email,status,campus_code
student,2024888001,2024888001@student.example.edu,active,NTH
student,2024888002,2024888002@student.example.edu,inactive,NTH
staff,STF100,officer@example.edu,active,
CSV
export UNIMAIL_RUNTIME_PROVIDER=postgres UNIMAIL_POSTGRES_STAGING=true POSTGRES_RUNTIME_URL="postgresql://localhost/$DB" UNIMAIL_COOKIE_SECURE=false UNIMAIL_WEB_URL="http://localhost:3326" \
  UNIMAIL_MAIL_TRANSPORT=resend RESEND_API_KEY=re_synthetic UNIMAIL_RESEND_URL="http://127.0.0.1:$RELAY_PORT/emails" UNIMAIL_MAIL_FROM="Mail2Go <no-reply@mail2go.test>" \
  UNIMAIL_REGISTRATION_UNIVERSITY_ID=u UNIMAIL_ID_ENABLED=true UNIMAIL_OTP_ENABLED=true UNIMAIL_LEGACY_PASSWORD_LOGIN=false UNIMAIL_OTP_SECRET="synthetic-browser-otp-secret-0123456789abcdef" \
  UNIMAIL_RATE_LIMITS='{"id.passkey.source":{"limit":2000},"otp.verify.source":{"limit":2000}}'
node backend/dist/backend/src/postgres/eligibility-import.js --file "$WORK/roster.csv" --university u --source "Synthetic browser roster" --operator browser-test --apply
CAPTURE="$CAPTURE" RELAY_PORT="$RELAY_PORT" node -e 'require("node:http").createServer((q,r)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{require("node:fs").appendFileSync(process.env.CAPTURE,JSON.stringify(JSON.parse(b))+"\n");r.writeHead(200,{"content-type":"application/json"});r.end("{\"id\":\"re_x\"}")})}).listen(+process.env.RELAY_PORT,"127.0.0.1")' & pids+=($!)
API_PORT="$STAGING_PORT" node backend/dist/backend/src/main.js & pids+=($!)
UNIMAIL_POSTGRES_WORKER_INTERVAL_MS=100 node backend/dist/backend/src/postgres-worker.js & pids+=($!)
for i in $(seq 1 80); do curl -sf "http://127.0.0.1:$STAGING_PORT/api/health" >/dev/null && break; sleep 0.2; done
STAGING_PORT="$STAGING_PORT" MAIL_CAPTURE_FILE="$CAPTURE" POSTGRES_RUNTIME_URL="$POSTGRES_RUNTIME_URL" npx playwright test -c frontend/playwright.postgres-passwordless.config.ts "$@"
