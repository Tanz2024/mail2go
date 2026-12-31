#!/usr/bin/env bash
# Real-browser local-account onboarding against Next.js → Nest (PostgreSQL) →
# independent outbox worker → local capture relay (JSON lines on disk).
# Disposable database and synthetic identities only; SQLite is not involved.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_staging_test_accounts_${$}_$(date +%s)"
STAGING_PORT="${STAGING_PORT:-4712}"
RELAY_PORT="${RELAY_PORT:-4713}"
CAPTURE="$(mktemp -d)/mail.jsonl"
pids=()
cleanup() { local s=$?; for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for m in $(ls backend/prisma/migrations-postgres); do psql "$DB" -v ON_ERROR_STOP=1 -f "backend/prisma/migrations-postgres/$m/migration.sql" >/dev/null; done
npx tsc -p backend/tsconfig.json
URL="postgresql://localhost/$DB"
HASH=$(node -e 'const {randomBytes,scryptSync}=require("node:crypto");const s=randomBytes(16).toString("hex");console.log(`scrypt:${s}:${scryptSync("synthetic-pass",s,64).toString("hex")}`)')
psql "$DB" -v ON_ERROR_STOP=1 --set=hash="$HASH" >/dev/null <<'SQL'
INSERT INTO universities (id,code,name,email_domain) VALUES ('u','SYN','Synthetic','synthetic.invalid');
INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','SYN','Synthetic');
INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','SYN','Synthetic Centre','none','configured');
INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc-1','cc','A',1,1,'M','shared_shelf',10);
INSERT INTO users (id,email,display_name,status) VALUES ('onboard','onboard.student@synthetic.invalid','Onboard Student','active'),('other','other.student@synthetic.invalid','Other Student','active'),('stf','staff@synthetic.invalid','Synthetic Staff','active'),('adm','admin@synthetic.invalid','Synthetic Admin','active');
INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('onboard','SYN-2001','active','c'),('other','SYN-2002','active','c');
INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('stf','parcel_officer','cc'),('adm','campus_admin','cc');
INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('onboard','c',now()),('other','c',now()),('stf','c',now()),('adm','c',now());
INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('stf','cc',now()),('adm','cc',now());
INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g-identity','adm','admin.identity.manage','campus','c','synthetic','test');
INSERT INTO legacy_auth_accounts VALUES ('a-onboard','onboard.student@synthetic.invalid','!unactivated','student','onboard',false),('a-other','other.student@synthetic.invalid',:'hash','student','other',false),('a-stf','staff@synthetic.invalid',:'hash','staff','stf',false),('a-adm','admin@synthetic.invalid',:'hash','staff','adm',false);
INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,ready_at,updated_at,storage_location_id) VALUES ('p-other','OTHER-PARCEL-1','Synthetic','M','other','cc','Other','ready',now(),now(),now(),'loc-1');
SQL
CAPTURE="$CAPTURE" RELAY_PORT="$RELAY_PORT" node -e 'require("node:http").createServer((q,r)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{require("node:fs").appendFileSync(process.env.CAPTURE,JSON.stringify(JSON.parse(b))+"\n");r.writeHead(202);r.end()})}).listen(+process.env.RELAY_PORT,"127.0.0.1")' & pids+=($!)
export UNIMAIL_RUNTIME_PROVIDER=postgres UNIMAIL_POSTGRES_STAGING=true POSTGRES_RUNTIME_URL="$URL" UNIMAIL_COOKIE_SECURE=false UNIMAIL_WEB_URL="http://localhost:3321" UNIMAIL_MAIL_TRANSPORT=webhook UNIMAIL_MAIL_WEBHOOK_URL="http://127.0.0.1:$RELAY_PORT"
API_PORT="$STAGING_PORT" node backend/dist/backend/src/main.js & pids+=($!)
UNIMAIL_POSTGRES_WORKER_INTERVAL_MS=100 node backend/dist/backend/src/postgres-worker.js & pids+=($!)
for i in $(seq 1 80); do curl -sf "http://127.0.0.1:$STAGING_PORT/api/health" >/dev/null && break; sleep 0.2; done
STAGING_PORT="$STAGING_PORT" MAIL_CAPTURE_FILE="$CAPTURE" npx playwright test -c frontend/playwright.postgres-accounts.config.ts "$@"
