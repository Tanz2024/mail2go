#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
: "${UNIMAIL_PG_TEST_DB:?Set a disposable database name}"
case "$UNIMAIL_PG_TEST_DB" in unimail_worker_test_*) ;; *) echo "Refusing cleanup: database must begin unimail_worker_test_" >&2; exit 1;; esac
created=0
cleanup() { local status=$?; (( created )) && dropdb "$UNIMAIL_PG_TEST_DB" >/dev/null 2>&1 || true; exit "$status"; }
trap cleanup EXIT
createdb "$UNIMAIL_PG_TEST_DB"; created=1
for m in $(ls backend/prisma/migrations-postgres); do psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f "backend/prisma/migrations-postgres/$m/migration.sql" >/dev/null; done
npm run api:build >/dev/null
node - "$UNIMAIL_PG_TEST_DB" <<'NODE'
const assert=require("node:assert/strict"); const {createServer}=require("node:http"); const {spawn}=require("node:child_process"); const {scryptSync}=require("node:crypto"); const {Pool}=require("pg");
const dbName=process.argv[2], url=`postgresql://localhost/${dbName}`, port=4777, hash=p=>`scrypt:synthetic-salt:${scryptSync(p,"synthetic-salt",32).toString("hex")}`, children=[];
const waitFor=async(fn,ms=10000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error("integration timeout")};
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stdout.on("data",b=>process.stdout.write(b));c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(resolve=>{if(!c||c.exitCode!==null)return resolve();c.once("exit",resolve);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
(async()=>{
 const pool=new Pool({connectionString:url});
 await pool.query("INSERT INTO universities VALUES ('u','SYN','Synthetic','synthetic.invalid')");
 await pool.query("INSERT INTO campuses VALUES ('c','u','SYN','Synthetic')");
 await pool.query("INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','SYN','Synthetic','none','always')");
 await pool.query("INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','shared_shelf',10)");
 await pool.query("INSERT INTO users (id,email,display_name,status) VALUES ('stu','worker@synthetic.invalid','Worker Student','active'),('stf','staff@synthetic.invalid','Worker Staff','active')");
 await pool.query("INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('stu','SYN-WORKER','active','c')");
 await pool.query("INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('stf','parcel_officer','cc')");
 await pool.query("INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stu','c',now()),('stf','c',now())");
 await pool.query("INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('stf','cc',now())");
 await pool.query("INSERT INTO legacy_auth_accounts VALUES ('ast','worker@synthetic.invalid',$1,'student','stu',false),('asf','staff@synthetic.invalid',$1,'staff','stf',false)",[hash("synthetic-pass")]); await pool.end();
 const captures=[]; const relay=createServer((req,res)=>{let body="";req.on("data",c=>body+=c);req.on("end",()=>{captures.push(JSON.parse(body));res.writeHead(202);res.end()})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 const relayUrl=`http://127.0.0.1:${relay.address().port}`, common={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false"};
 const api=start("backend/dist/backend/src/main.js",{...common,API_PORT:String(port),UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:relayUrl});
 await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${port}/api/health`)).ok}catch{return false}});
 const workerEnv={...common,UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:relayUrl,UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50"}; const worker=start("backend/dist/backend/src/postgres-worker.js",workerEnv);
 const call=async(path,o={})=>{const r=await fetch(`http://127.0.0.1:${port}/api${path}`,{...o,headers:{"content-type":"application/json",...(o.headers||{})},body:o.body===undefined?undefined:JSON.stringify(o.body)});return {r,j:await r.json()}};
 const login=await call("/auth/login",{method:"POST",body:{email:"staff@synthetic.invalid",password:"synthetic-pass"}});assert.equal(login.r.status,200);const auth={authorization:`Bearer ${login.j.token}`};
 const ok=async(path,o)=>{const x=await call(path,o);assert.ok(x.r.ok,`${path}: ${JSON.stringify(x.j)}`);return x.j};
 const reg=await ok("/staff/parcels",{method:"POST",headers:auth,body:{trackingNumber:"WORKER-HTTP-1",courier:"Synthetic",sizeClass:"M",labelName:"Worker HTTP parcel"}});const id=reg.value.parcel.id;
 await ok(`/staff/parcels/${id}/recipient`,{method:"POST",headers:auth,body:{studentId:"stu",recipientEvidence:{method:"student_id_on_label",labelIdentifier:"SYN-WORKER"}}});
 await ok(`/staff/parcels/${id}/storage`,{method:"POST",headers:auth,body:{locationId:"loc"}});
 await ok(`/staff/parcels/${id}/processing`,{method:"POST",headers:auth});
 const ready=await ok(`/staff/parcels/${id}/ready`,{method:"POST",headers:auth,body:{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true}});assert.equal(ready.value.status,"ready");
 const pg=new Pool({connectionString:url});const before=await pg.query("SELECT n.id AS notification_id,e.id AS outbox_id,e.status,e.recipient,e.body FROM notifications n JOIN email_outbox e ON e.notification_id=n.id WHERE n.parcel_id=$1 AND n.kind='ready'",[id]);assert.equal(before.rows.length,1);assert.equal(before.rows[0].status,"pending");assert.equal(before.rows[0].recipient,"worker@synthetic.invalid");assert(!before.rows[0].body.includes(ready.value.credential.code));
 await waitFor(async()=> (await pg.query("SELECT status FROM email_outbox WHERE id=$1",[before.rows[0].outbox_id])).rows[0]?.status==="sent");const readyMail=()=>captures.filter(c=>/ready for collection/i.test(c.subject));assert.equal(readyMail().length,1);assert.equal(readyMail()[0].to,"worker@synthetic.invalid");assert(!JSON.stringify(captures).includes(ready.value.credential.code));
 const duplicate=await call(`/staff/parcels/${id}/ready`,{method:"POST",headers:auth,body:{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true}});assert.equal(duplicate.r.status,422);assert.equal((await pg.query("SELECT count(*) FROM email_outbox WHERE notification_id IN (SELECT id FROM notifications WHERE parcel_id=$1 AND kind='ready')",[id])).rows[0].count,"1");
 await stop(worker);assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).ok,true);const worker2=start("backend/dist/backend/src/postgres-worker.js",workerEnv);await waitFor(async()=> (await pg.query("SELECT status FROM email_outbox WHERE id=$1",[before.rows[0].outbox_id])).rows[0]?.status==="sent");assert.equal(readyMail().length,1);await stop(worker2);await stop(api);await new Promise(r=>relay.close(r));await pg.end();console.log("PostgreSQL HTTP-to-worker integration passed: real Mark ready, independent worker, fake relay capture, restart, API independence and idempotency");
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)});
NODE
