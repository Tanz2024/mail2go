#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

# Real-browser (Chromium, Pixel 7 profile) staff→student workflow against the
# explicitly opt-in PostgreSQL staging API on a disposable database.
# The SQLite runtime is not involved and is not switched.

: "${UNIMAIL_PG_TEST_DB:?Set a new disposable database name, e.g. unimail_staging_test_browser_$(date +%Y%m%d%H%M%S)}"
case "$UNIMAIL_PG_TEST_DB" in unimail_staging_test_*) ;; *) echo "Refusing: database must begin unimail_staging_test_" >&2; exit 1;; esac
STAGING_PORT="${STAGING_PORT:-4710}" RELAY_PORT="${RELAY_PORT:-4711}"
WORK="$(mktemp -d)"; export MAIL_CAPTURE_FILE="$WORK/mail.jsonl"
created=0; api_pid=""; worker_pid=""; relay_pid=""
cleanup() {
  local s=$?
  for p in "$api_pid" "$worker_pid" "$relay_pid"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null || true; done
  rm -rf "$WORK"
  if (( created )); then dropdb "$UNIMAIL_PG_TEST_DB" >/dev/null 2>&1 || { echo "cleanup failed for $UNIMAIL_PG_TEST_DB" >&2; s=1; }; fi
  exit "$s"
}
trap cleanup EXIT
createdb "$UNIMAIL_PG_TEST_DB" 2>/dev/null || { echo "Database exists or cannot be created; refusing to reuse it" >&2; exit 1; }
created=1
for m in $(ls backend/prisma/migrations-postgres); do psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f "backend/prisma/migrations-postgres/$m/migration.sql" >/dev/null; done
npx tsc -p backend/tsconfig.json
if [[ "${POSTGRES_BROWSER_SERVER:-}" == "start" ]]; then
  export NEXT_DIST_DIR=.next-pg-staging
  API_PROXY_TARGET="http://127.0.0.1:${STAGING_PORT}" npm run build >/dev/null
fi
export UNIMAIL_POSTGRES_STAGING=true POSTGRES_STAGING_URL="postgresql://localhost/$UNIMAIL_PG_TEST_DB"
node - <<'NODE'
const {Pool}=require('pg'); const {scryptSync}=require('node:crypto');
const hash=(p)=>`scrypt:synthetic-salt:${scryptSync(p,'synthetic-salt',32).toString('hex')}`;
(async()=>{ const pool=new Pool({connectionString:process.env.POSTGRES_STAGING_URL});
 await pool.query("INSERT INTO universities VALUES ('u','SYN','Synthetic','synthetic.invalid')");
 await pool.query("INSERT INTO campuses VALUES ('c','u','SYN','Synthetic')");
 await pool.query("INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','SYN','Synthetic Centre','none','always')");
 for (let i=1;i<=6;i++) await pool.query("INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class) VALUES ($1,'cc','A',1,$2,'L')",[`loc-${i}`,i]);
 // A shared holding shelf, so the multi-viewport runs never fill the centre (unmatched parcels go here).
 await pool.query("INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc-hold','cc','H',1,1,'L','shared_shelf',200)");
 // Addresses follow the synthetic address rules set below (student number in the student address).
 await pool.query("INSERT INTO users (id,email,display_name,status) VALUES ('stu','syn-1@student.synthetic.invalid','Synthetic Student','active'),('stf','staff@synthetic.invalid','Synthetic Staff','active'),('adm','admin@synthetic.invalid','Synthetic Admin','active'),('sup','supervisor@synthetic.invalid','Synthetic Supervisor','active')");
 await pool.query("INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('stu','SYN-1','active','c')");
 // Three different students who share one name (duplicate-name safety).
 for (const [id,num] of [['amir1','AMIR-001'],['amir2','AMIR-002'],['amir3','AMIR-003']]) {
  await pool.query("INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,'Muhammad Amir','active')",[id,`${num.toLowerCase()}@student.synthetic.invalid`]);
  await pool.query("INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ($1,$2,'active','c')",[id,num]);
  await pool.query("INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,'c',now())",[id]);
  await pool.query("INSERT INTO legacy_auth_accounts VALUES ($1,$2,$3,'student',$4,false)",[`a-${id}`,`${num.toLowerCase()}@student.synthetic.invalid`,hash('synthetic-pass'),id]);
  await pool.query("INSERT INTO eligible_identities (id,university_id,identity_type,identity_number,email,status,campus_id,source,verified_at,user_id) VALUES ($1,'u','student',$2,$3,'active','c','synthetic browser roster',now(),$4)",[`e-${id}`,num,`${num.toLowerCase()}@student.synthetic.invalid`,id]);
 }
 await pool.query("INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('stf','parcel_officer','cc'),('adm','campus_admin','cc'),('sup','supervisor','cc')");
 await pool.query("INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stu','c',now()),('stf','c',now()),('sup','c',now())");
 await pool.query("INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('stf','cc',now()),('adm','cc',now()),('sup','cc',now())");
 await pool.query("INSERT INTO legacy_auth_accounts VALUES ('ast','syn-1@student.synthetic.invalid',$1,'student','stu',false),('asf','staff@synthetic.invalid',$1,'staff','stf',false),('aad','admin@synthetic.invalid',$1,'staff','adm',false),('asu','supervisor@synthetic.invalid',$1,'staff','sup',false)",[hash('synthetic-pass')]);
 // The authoritative registry: sign-in codes go only to these identities.
 await pool.query(`INSERT INTO eligible_identities (id,university_id,identity_type,identity_number,email,status,campus_id,source,verified_at,user_id) VALUES
  ('e-stu','u','student','SYN-1','syn-1@student.synthetic.invalid','active','c','synthetic browser roster',now(),'stu'),
  ('e-stf','u','staff','STF-1','staff@synthetic.invalid','active',NULL,'synthetic browser roster',now(),'stf'),
  ('e-adm','u','staff','ADM-1','admin@synthetic.invalid','active',NULL,'synthetic browser roster',now(),'adm'),
  ('e-sup','u','staff','SUP-1','supervisor@synthetic.invalid','active',NULL,'synthetic browser roster',now(),'sup')`);
 await pool.query("INSERT INTO permission_grants(id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g-storage','adm','admin.storage.manage','centre','cc','test','adm'),('g-audit','adm','audit.view','centre','cc','test','adm')");
 await pool.end(); })().catch(e=>{console.error(e);process.exit(1);});
NODE
# Passwordless sign-in in an isolated environment: email codes for synthetic addresses only, delivered to a
# local stub of the Resend API that writes them to $MAIL_CAPTURE_FILE (the test reads codes from there).
# Nothing here is reachable outside this machine, and no authentication step is skipped.
CAPTURE="$MAIL_CAPTURE_FILE" RELAY_PORT="$RELAY_PORT" node -e 'require("node:http").createServer((q,r)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{require("node:fs").appendFileSync(process.env.CAPTURE,JSON.stringify(JSON.parse(b))+"\n");r.writeHead(200,{"content-type":"application/json"});r.end("{\"id\":\"re_synthetic\"}")})}).listen(+process.env.RELAY_PORT,"127.0.0.1")' &
relay_pid=$!
export UNIMAIL_RUNTIME_PROVIDER=postgres POSTGRES_RUNTIME_URL="$POSTGRES_STAGING_URL" UNIMAIL_COOKIE_SECURE=false \
  UNIMAIL_REGISTRATION_UNIVERSITY_ID=u UNIMAIL_OTP_ENABLED=true UNIMAIL_OTP_SECRET="synthetic-staging-browser-otp-secret-0123456789" \
  UNIMAIL_OTP_STUDENT_EMAIL_PATTERN='^([a-z0-9-]+)@student\.synthetic\.invalid$' UNIMAIL_OTP_STAFF_EMAIL_PATTERN='^[a-z]+@synthetic\.invalid$' \
  UNIMAIL_OTP_RESEND_SECONDS=1 UNIMAIL_OTP_PER_IDENTITY_15M=200 UNIMAIL_OTP_PER_IDENTITY_24H=200 \
  UNIMAIL_MAIL_TRANSPORT=resend RESEND_API_KEY=re_synthetic UNIMAIL_RESEND_URL="http://127.0.0.1:$RELAY_PORT/emails" UNIMAIL_MAIL_FROM="Mail2Go <no-reply@mail2go.test>" \
  UNIMAIL_RATE_LIMITS='{"otp.verify.source":{"limit":5000},"login.source":{"limit":5000}}'
API_PORT="$STAGING_PORT" node backend/dist/backend/src/main.js &
api_pid=$!
UNIMAIL_POSTGRES_WORKER_INTERVAL_MS=100 node backend/dist/backend/src/postgres-worker.js &
worker_pid=$!
for i in $(seq 1 80); do curl -sf "http://127.0.0.1:$STAGING_PORT/api/health" >/dev/null && break; sleep 0.2; done
curl -sf "http://127.0.0.1:$STAGING_PORT/api/auth/methods" | grep -q '"otp":true' || { echo "email sign-in is not ready in the isolated API" >&2; exit 1; }
STAGING_PORT="$STAGING_PORT" npx playwright test -c frontend/playwright.postgres-staging.config.ts "$@"
