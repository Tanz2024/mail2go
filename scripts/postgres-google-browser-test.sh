#!/usr/bin/env bash
# Real-browser Google Workspace sign-in: Next.js → Nest (PostgreSQL) → outbox worker → capture relay,
# with a synthetic Google-style provider (hd / email / email_verified) reached through the web
# origin's /api proxy. Microsoft is configured too, to prove it stays hidden. Synthetic data only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_staging_test_google_${$}_$(date +%s)"
STAGING_PORT="${STAGING_PORT:-4724}" RELAY_PORT="${RELAY_PORT:-4725}" IDP_PORT="${IDP_PORT:-4726}"
WORK="$(mktemp -d)"; CAPTURE="$WORK/mail.jsonl"; pids=()
cleanup() { local s=$?; for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npx tsc -p backend/tsconfig.json
HASH=$(node -e 'const {randomBytes,scryptSync}=require("node:crypto");const s=randomBytes(16).toString("hex");console.log(`scrypt:${s}:${scryptSync("synthetic-pass",s,64).toString("hex")}`)')
psql "$DB" -v ON_ERROR_STOP=1 -q --set=hash="$HASH" <<'SQL'
INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu');
INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A');
INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A, ground floor','Mon–Fri 9:00–17:00');
INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc-1','cc','A',1,1,'M','shared_shelf',10);
INSERT INTO users (id,email,display_name,status) VALUES ('adm','admin@example.edu','Centre Admin','active');
INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('adm','supervisor','cc');
INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('adm','c',now());
INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('adm','cc',now());
INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g1','adm','admin.staff.manage','campus','c','synthetic','test');
INSERT INTO legacy_auth_accounts VALUES ('a-adm','admin@example.edu',:'hash','staff','adm',false);
SQL
CAPTURE="$CAPTURE" RELAY_PORT="$RELAY_PORT" node -e 'require("node:http").createServer((q,r)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{require("node:fs").appendFileSync(process.env.CAPTURE,JSON.stringify(JSON.parse(b))+"\n");r.writeHead(202);r.end()})}).listen(+process.env.RELAY_PORT,"127.0.0.1")' & pids+=($!)
# Synthetic Google-style provider. POST /__as {sub,hd,email,name,verified} chooses the next sign-in.
IDP_PORT="$IDP_PORT" node -e '
const http=require("node:http"),c=require("node:crypto");const iss=`http://127.0.0.1:${process.env.IDP_PORT}`,kp=c.generateKeyPairSync("rsa",{modulusLength:2048}),jwk={...kp.publicKey.export({format:"jwk"}),kid:"g1",alg:"RS256",use:"sig"};let who={};const codes=new Map();let n=0;
const jwt=x=>{const e=o=>Buffer.from(JSON.stringify(o)).toString("base64url");const i=`${e({alg:"RS256",kid:"g1"})}.${e(x)}`;return `${i}.${c.sign("sha256",Buffer.from(i),kp.privateKey).toString("base64url")}`};
http.createServer((q,s)=>{const u=new URL(q.url,iss);let raw="";q.on("data",d=>raw+=d);q.on("end",()=>{const j=(st,b)=>{s.writeHead(st,{"content-type":"application/json"});s.end(JSON.stringify(b))};
if(u.pathname==="/__as"){who=JSON.parse(raw);return j(200,{ok:true})}
if(u.pathname==="/.well-known/openid-configuration")return j(200,{issuer:iss,authorization_endpoint:`${iss}/o/oauth2/v2/auth`,token_endpoint:`${iss}/token`,jwks_uri:`${iss}/certs`});
if(u.pathname==="/certs")return j(200,{keys:[jwk]});
if(u.pathname==="/o/oauth2/v2/auth"){const code=`c${++n}`;codes.set(code,{ch:u.searchParams.get("code_challenge"),nonce:u.searchParams.get("nonce"),who:{...who}});s.writeHead(302,{location:`${u.searchParams.get("redirect_uri")}?code=${code}&state=${u.searchParams.get("state")}`});return s.end()}
if(u.pathname==="/token"){const f=new URLSearchParams(raw),e=codes.get(f.get("code"));codes.delete(f.get("code"));if(!e||c.createHash("sha256").update(f.get("code_verifier")||"").digest("base64url")!==e.ch)return j(400,{error:"invalid_grant"});const now=Math.floor(Date.now()/1000);const t={iss,aud:"google-client.apps",sub:e.who.sub,email:e.who.email,email_verified:e.who.verified??true,name:e.who.name,nonce:e.nonce,iat:now,exp:now+300};if(e.who.hd)t.hd=e.who.hd;return j(200,{id_token:jwt(t)})}
j(404,{})})}).listen(+process.env.IDP_PORT,"127.0.0.1")' & pids+=($!)
export UNIMAIL_RUNTIME_PROVIDER=postgres UNIMAIL_POSTGRES_STAGING=true POSTGRES_RUNTIME_URL="postgresql://localhost/$DB" UNIMAIL_COOKIE_SECURE=false UNIMAIL_WEB_URL="http://localhost:3323" \
  UNIMAIL_MAIL_TRANSPORT=webhook UNIMAIL_MAIL_WEBHOOK_URL="http://127.0.0.1:$RELAY_PORT" UNIMAIL_REGISTRATION_UNIVERSITY_ID=u \
  UNIMAIL_GOOGLE_ENABLED=true UNIMAIL_GOOGLE_STUDENT_DOMAIN=student.example.edu UNIMAIL_GOOGLE_STAFF_DOMAIN=example.edu UNIMAIL_GOOGLE_ISSUER="http://127.0.0.1:$IDP_PORT" UNIMAIL_GOOGLE_CLIENT_ID=google-client.apps UNIMAIL_GOOGLE_CLIENT_SECRET=google-secret \
  UNIMAIL_GOOGLE_REDIRECT_URI="http://localhost:3323/api/auth/google/callback" \
  UNIMAIL_OIDC_ENABLED=true UNIMAIL_OIDC_ISSUER="http://127.0.0.1:1" UNIMAIL_OIDC_CLIENT_ID=x UNIMAIL_OIDC_CLIENT_SECRET=x UNIMAIL_OIDC_REDIRECT_URI="http://127.0.0.1:1/cb" \
  UNIMAIL_RATE_LIMITS='{"sso.source":{"limit":1000}}'
API_PORT="$STAGING_PORT" node backend/dist/backend/src/main.js & pids+=($!)
UNIMAIL_POSTGRES_WORKER_INTERVAL_MS=100 node backend/dist/backend/src/postgres-worker.js & pids+=($!)
for i in $(seq 1 80); do curl -sf "http://127.0.0.1:$STAGING_PORT/api/health" >/dev/null && break; sleep 0.2; done
STAGING_PORT="$STAGING_PORT" IDP_PORT="$IDP_PORT" MAIL_CAPTURE_FILE="$CAPTURE" npx playwright test -c frontend/playwright.postgres-google.config.ts "$@"
