#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_staging_test_admin_${$}_$(date +%s)"; PORT="${UNIMAIL_ADMIN_TEST_PORT:-$((4400 + ($$ % 300)))}"; URL="postgresql://127.0.0.1/${DB}"; API_PID=""
cleanup(){ local s=$?; [[ -n "$API_PID" ]] && kill -9 "$API_PID" 2>/dev/null || true; [[ -n "$API_PID" ]] && wait "$API_PID" 2>/dev/null || true; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }; trap cleanup EXIT INT TERM
createdb "$DB"; for m in $(ls backend/prisma/migrations-postgres); do psql "$DB" -v ON_ERROR_STOP=1 -f "backend/prisma/migrations-postgres/$m/migration.sql" >/dev/null; done
HASH=$(node -e 'const{randomBytes,scryptSync}=require("node:crypto");const s=randomBytes(16).toString("hex");console.log(`scrypt:${s}:${scryptSync("UniMail-Test-2026!",s,64).toString("hex")}`)')
psql "$DB" -v ON_ERROR_STOP=1 --set=hash="$HASH" <<'SQL' >/dev/null
INSERT INTO universities VALUES ('u','SYN','Synthetic','synthetic.example'); INSERT INTO campuses VALUES ('c','u','SYN','Synthetic');
INSERT INTO collection_centres(id,campus_id,code,name,address,hours,active,closed_dates,accepts_oversized,accepts_perishable) VALUES ('cc','c','CC','Centre A','none','always',true,'[]',true,true),('cc2','c','CC2','Centre B','none','always',true,'[]',true,true);
INSERT INTO users(id,email,display_name,identity_subject,status) VALUES ('admin','admin@synthetic.example','Admin','admin','active'),('staff','staff@synthetic.example','Staff','staff','active'),('other','other@synthetic.example','Other','other','active');
INSERT INTO staff_profiles VALUES ('admin','campus_admin','cc'),('staff','counter_staff','cc'),('other','counter_staff','cc2'); INSERT INTO centre_memberships(user_id,collection_centre_id,valid_from) VALUES ('admin','cc',now()),('staff','cc',now()),('other','cc2',now());
INSERT INTO legacy_auth_accounts(id,email,password_hash,role,subject_id,disabled) VALUES ('aa','admin@synthetic.example',:'hash','staff','admin',false),('as','staff@synthetic.example',:'hash','staff','staff',false),('ao','other@synthetic.example',:'hash','staff','other',false);
INSERT INTO permission_grants(id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g','admin','admin.storage.manage','centre','cc','test','admin'),('ga','admin','audit.view','centre','cc','test','admin');
INSERT INTO storage_locations(id,collection_centre_id,rack,level,slot,size_class,active,storage_kind,capacity,label) VALUES ('occupied','cc','A',1,1,'M',true,'individual_slot',1,'Occupied'),('shelf','cc','A',1,2,'M',true,'shared_shelf',3,'Shared');
INSERT INTO parcels(id,tracking_number,courier,size_class,collection_centre_id,label_name,status,received_at,updated_at,storage_location_id) VALUES ('p','ADMIN-1','Synthetic','M','cc','Parcel','ready',now(),now(),'occupied');
SQL
UNIMAIL_RUNTIME_PROVIDER=postgres UNIMAIL_POSTGRES_STAGING=true POSTGRES_RUNTIME_URL="$URL" API_PORT="$PORT" UNIMAIL_COOKIE_SECURE=false node backend/dist/backend/src/main.js >/tmp/unimail-admin-api.log 2>&1 & API_PID=$!
for i in {1..80}; do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep .1; done
export ADMIN_BASE="http://127.0.0.1:$PORT/api" ADMIN_DB="$DB"
node <<'NODE'
const assert=require('node:assert/strict');const{Pool}=require('pg');const base=process.env.ADMIN_BASE,pool=new Pool({connectionString:`postgresql://127.0.0.1/${process.env.ADMIN_DB}`});
async function call(path,token,body,expected=200,method=body===undefined?'GET':'POST'){const r=await fetch(base+path,{method,headers:{authorization:`Bearer ${token}`,...(body!==undefined?{'content-type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});const text=await r.text();let j;try{j=JSON.parse(text)}catch{j=text}assert.equal(r.status,expected,`${path}: ${text}`);return j}
(async()=>{const login=async email=>(await call('/auth/login',undefined,{email,password:'UniMail-Test-2026!'})).token;const admin=await login('admin@synthetic.example'),staff=await login('staff@synthetic.example'),other=await login('other@synthetic.example');
let page=await call('/admin/storage?centreId=cc',admin);assert.equal(page.value.items.length,2);await call('/admin/storage?centreId=cc2',admin,undefined,403);
const created=await call('/admin/storage',admin,{centreId:'cc',kind:'individual_slot',rack:'B',level:1,slot:1,size:'M',label:'New slot'},201);const id=created.value.location.id;await call(`/admin/storage/${id}`,admin,{label:'Renamed',disabled:true});await call(`/admin/storage/${id}`,admin,{disabled:false});
await call('/admin/storage',staff,{centreId:'cc',kind:'individual_slot',rack:'C',level:1,slot:1,size:'M'},403);await call('/admin/storage',other,{centreId:'cc',kind:'individual_slot',rack:'C',level:1,slot:1,size:'M'},403);await call('/admin/storage/occupied',admin,{capacity:2},409);
const badType=await pool.query("UPDATE storage_locations SET storage_kind='shared_shelf' WHERE id='occupied'").catch(e=>e);assert.ok(badType instanceof Error);const audit=await call('/admin/audit?centreId=cc',admin);assert.ok(audit.value.items.some(x=>x.action==='storage.created'));const rows=await pool.query("SELECT action,metadata FROM audit_events WHERE entity_type='storage_location' ORDER BY created_at");assert.ok(rows.rows.length>=3);assert.ok(rows.rows.every(x=>!JSON.stringify(x.metadata).match(/token|password|secret/i)));const parcel=await pool.query("SELECT status,storage_location_id FROM parcels WHERE id='p'");assert.deepEqual(parcel.rows[0],{status:'ready',storage_location_id:'occupied'});console.log('Live PostgreSQL admin HTTP integration passed: scoped storage CRUD, guards, authorization, audit persistence and parcel occupancy.');await pool.end()})().catch(async e=>{await pool.end();console.error(e);process.exitCode=1})
NODE
