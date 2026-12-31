#!/usr/bin/env bash
# Local Mail2Go accounts on PostgreSQL: administrator activation, self-service
# reset, worker delivery and link scrubbing, through the real API process and
# the independent outbox worker. Synthetic identities and a local capture relay only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_account_test_${$}_$(date +%s)"
cleanup() { local status=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$status"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for m in $(ls backend/prisma/migrations-postgres); do psql "$DB" -v ON_ERROR_STOP=1 -f "backend/prisma/migrations-postgres/$m/migration.sql" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"); const {createServer}=require("node:http"); const {spawn}=require("node:child_process"); const {scryptSync,createHash}=require("node:crypto"); const {Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`, port=4800+(process.pid%500), children=[];
const hash=p=>`scrypt:synthetic-salt:${scryptSync(p,"synthetic-salt",64).toString("hex")}`, sha=t=>createHash("sha256").update(t).digest("hex");
const waitFor=async(fn,ms=10000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error("integration timeout")};
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(resolve=>{if(!c||c.exitCode!==null)return resolve();c.once("exit",resolve);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const call=async(path,{method="POST",body,token,headers={}}={})=>{const r=await fetch(`http://127.0.0.1:${port}/api${path}`,{method,headers:{...(body===undefined?{}:{"content-type":"application/json"}),...(token?{authorization:`Bearer ${token}`}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});const text=await r.text();let j;try{j=JSON.parse(text)}catch{j=text}return {status:r.status,j,r}};
const tokenFrom=text=>decodeURIComponent(/token=([^\s]+)/.exec(text)[1]);
let passed=0; const check=async(name,fn)=>{await fn();passed++;console.log(`  ✓ ${name}`)};
(async()=>{
 const pg=new Pool({connectionString:url});
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','SYN','Synthetic','synthetic.invalid');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','SYN','Synthetic'),('cb','u','SYN-B','Synthetic B');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CC','Centre A','none','configured'),('ccb','cb','CCB','Centre B','none','configured');
  INSERT INTO users (id,email,display_name,status) VALUES ('stu','new.student@synthetic.invalid','New Student','active'),('stu2','other.student@synthetic.invalid','Other Student','active'),('newstf','new.staff@synthetic.invalid','New Staff','active'),('adm','admin.a@synthetic.invalid','Admin A','active'),('admb','admin.b@synthetic.invalid','Admin B','active'),('plain','plain.staff@synthetic.invalid','Plain Staff','active'),('gone','gone.student@synthetic.invalid','Gone Student','active');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('stu','SYN-1001','active','c'),('stu2','SYN-1002','active','c'),('gone','SYN-1003','active','c');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('newstf','counter_staff','cc'),('adm','centre_admin','cc'),('admb','centre_admin','ccb'),('plain','counter_staff','cc');
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stu','c',now()),('stu2','c',now()),('gone','c',now()),('newstf','c',now()),('adm','c',now()),('admb','cb',now()),('plain','c',now());
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('newstf','cc',now()),('adm','cc',now()),('admb','ccb',now()),('plain','cc',now());
  INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g1','adm','admin.identity.manage','campus','c','synthetic','test'),('g2','admb','admin.identity.manage','campus','cb','synthetic','test');`);
 await pg.query(`INSERT INTO legacy_auth_accounts VALUES ('a-stu','new.student@synthetic.invalid','!unactivated','student','stu',false),('a-stu2','other.student@synthetic.invalid',$1,'student','stu2',false),('a-newstf','new.staff@synthetic.invalid','!unactivated','staff','newstf',false),('a-adm','admin.a@synthetic.invalid',$1,'staff','adm',false),('a-admb','admin.b@synthetic.invalid',$1,'staff','admb',false),('a-plain','plain.staff@synthetic.invalid',$1,'staff','plain',false),('a-gone','gone.student@synthetic.invalid',$1,'student','gone',true)`,[hash("Synthetic-Pass-1")]);
 await pg.query(`INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','individual_slot',1);
  INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,ready_at,updated_at,storage_location_id) VALUES ('p-other','OTHER-1','Synthetic','M','stu2','cc','Other','ready',now(),now(),now(),'loc')`);
 const captures=[]; let failNext=0; const relay=createServer((req,res)=>{let b="";req.on("data",c=>b+=c);req.on("end",()=>{if(failNext>0){failNext--;res.writeHead(503);return res.end()}captures.push(JSON.parse(b));res.writeHead(202);res.end()})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 const common={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:"http://mail2go.test",UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:`http://127.0.0.1:${relay.address().port}`};
 const api=start("backend/dist/backend/src/main.js",{...common,API_PORT:String(port)});
 await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${port}/api/health`)).ok}catch{return false}});
 const login=async(email,password,expected=200)=>{const x=await call("/auth/login",{body:{email,password}});assert.equal(x.status,expected,JSON.stringify(x.j));return x};
 const outboxFor=async(recipient)=>(await pg.query("SELECT id,notification_id,status,body,idempotency_key FROM email_outbox WHERE recipient=$1 ORDER BY created_at",[recipient])).rows;
 const admin=(await login("admin.a@synthetic.invalid","Synthetic-Pass-1")).j.token, adminB=(await login("admin.b@synthetic.invalid","Synthetic-Pass-1")).j.token, plain=(await login("plain.staff@synthetic.invalid","Synthetic-Pass-1")).j.token, other=(await login("other.student@synthetic.invalid","Synthetic-Pass-1")).j.token;
 let firstLink;
 await check("provisioned account has no usable password",async()=>{await login("new.student@synthetic.invalid","!unactivated",401);await login("new.student@synthetic.invalid","",400)});
 await check("activation requires admin.identity.manage in scope (no grant, other campus, student all refused)",async()=>{
  assert.equal((await call("/admin/accounts/a-stu/activation",{token:plain})).status,404);
  assert.equal((await call("/admin/accounts/a-stu/activation",{token:adminB})).status,404);
  assert.equal((await call("/admin/accounts/a-stu/activation",{token:other})).status,403);
  assert.equal((await call("/admin/accounts/a-stu/activation")).status,401);
  assert.equal((await call("/admin/accounts/missing/activation",{token:admin})).status,404);
  assert.equal((await outboxFor("new.student@synthetic.invalid")).length,0)});
 await check("already-active and disabled accounts are not re-activated",async()=>{assert.equal((await call("/admin/accounts/a-stu2/activation",{token:admin})).status,409);assert.equal((await call("/admin/accounts/a-gone/activation",{token:admin})).status,409)});
 await check("cookie session without CSRF header is rejected",async()=>{const x=await login("admin.a@synthetic.invalid","Synthetic-Pass-1");const cookie=x.r.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");assert.equal((await call("/admin/accounts/a-stu/activation",{headers:{cookie}})).status,403);assert.equal((await outboxFor("new.student@synthetic.invalid")).length,0)});
 await check("re-issuing supersedes the earlier link and scrubs its queued email",async()=>{
  assert.equal((await call("/admin/accounts/a-stu/activation",{token:admin})).status,202);
  const [row]=await outboxFor("new.student@synthetic.invalid"); firstLink=tokenFrom(row.body);
  assert.equal(row.notification_id,null); assert.match(row.idempotency_key,/^account-link:a-stu:/); assert.match(row.body,/http:\/\/mail2go\.test\/activate\?token=/); assert.match(row.body,/separate from your university or Outlook password/);
  const stored=(await pg.query("SELECT token_hash FROM postgres_password_reset_tokens WHERE account_id='a-stu'")).rows; assert.equal(stored[0].token_hash,sha(firstLink)); assert.ok(!JSON.stringify(stored).includes(firstLink));
  assert.equal((await call("/admin/accounts/a-stu/activation",{token:admin})).status,202);
  const rows=await outboxFor("new.student@synthetic.invalid"); assert.equal(rows.length,2); assert.equal(rows[0].status,"cancelled"); assert.ok(!rows[0].body.includes(firstLink));
  assert.equal((await call("/auth/password-reset/confirm",{body:{token:firstLink,password:"Fresh-Mail2Go-1"}})).status,401)});
 await check("parcel outbox view never lists account-link mail",async()=>{const x=await call("/staff/notifications/outbox",{method:"GET",token:admin});assert.equal(x.status,200);assert.ok(!JSON.stringify(x.j).includes("new.student@synthetic.invalid"))});
 const worker=start("backend/dist/backend/src/postgres-worker.js",{...common,UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50"});
 let link;
 await check("independent worker delivers the activation email, then scrubs the stored link",async()=>{
  await waitFor(async()=>captures.some(c=>c.to==="new.student@synthetic.invalid"));
  const mail=captures.find(c=>c.to==="new.student@synthetic.invalid"); assert.equal(mail.subject,"Mail2Go — Activate your account"); link=tokenFrom(mail.text); assert.notEqual(link,firstLink);
  await waitFor(async()=>(await outboxFor("new.student@synthetic.invalid"))[1].status==="sent"); const sent=(await outboxFor("new.student@synthetic.invalid"))[1]; assert.ok(!sent.body.includes(link)); assert.match(sent.body,/removed/);
  assert.equal(captures.filter(c=>c.to==="new.student@synthetic.invalid").length,1)});
 await check("password equal to the student ID is refused without consuming the link",async()=>{const x=await call("/auth/password-reset/confirm",{body:{token:link,password:"syn-1001"}});assert.equal(x.status,400);assert.match(x.j.error.message,/student ID/)});
 await check("short passwords are refused",async()=>{assert.equal((await call("/auth/password-reset/confirm",{body:{token:link,password:"short"}})).status,400)});
 let student;
 await check("activation sets the Mail2Go password once; replay is rejected",async()=>{
  const x=await call("/auth/password-reset/confirm",{body:{token:link,password:"Fresh-Mail2Go-1"}}); assert.equal(x.status,200); assert.equal(x.j.purpose,"activation");
  assert.equal((await call("/auth/password-reset/confirm",{body:{token:link,password:"Another-Pass-2"}})).status,401);
  const h=(await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE id='a-stu'")).rows[0].password_hash; assert.match(h,/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/); assert.ok(!h.includes("Fresh"));
  assert.equal((await pg.query("SELECT count(*) FROM audit_events WHERE action='auth.account_activated'")).rows[0].count,"1")});
 await check("first login maps to the approved student record only",async()=>{
  const x=await login("new.student@synthetic.invalid","Fresh-Mail2Go-1"); student=x.j.token; assert.equal(x.j.identity.role,"student"); assert.equal(x.j.identity.userId,"stu");
  const s=await call("/auth/session",{method:"GET",token:student}); assert.equal(s.status,200); assert.equal(s.j.authorization.campusId,"c");
  const parcels=await call("/student/parcels",{method:"GET",token:student}); assert.equal(parcels.status,200); assert.equal(parcels.j.length,0);
  assert.equal((await call("/student/parcels/p-other/credential",{token:student})).status,404);
  assert.equal((await call("/admin/accounts/a-newstf/activation",{token:student})).status,403)});
 await check("staff activation grants no extra permissions and keeps centre scope",async()=>{
  const before=(await pg.query("SELECT count(*) FROM permission_grants")).rows[0].count;
  assert.equal((await call("/admin/accounts/a-newstf/activation",{token:adminB})).status,404);
  assert.equal((await call("/admin/accounts/a-newstf/activation",{token:admin})).status,202);
  await waitFor(async()=>captures.some(c=>c.to==="new.staff@synthetic.invalid"));
  const t=tokenFrom(captures.find(c=>c.to==="new.staff@synthetic.invalid").text);
  assert.equal((await call("/auth/password-reset/confirm",{body:{token:t,password:"Staff-Mail2Go-1"}})).j.purpose,"activation");
  const staff=(await login("new.staff@synthetic.invalid","Staff-Mail2Go-1")).j.token; const s=await call("/auth/session",{method:"GET",token:staff}); assert.equal(s.j.authorization.collectionCentreId,"cc");
  assert.equal((await call("/admin/accounts/a-stu2/activation",{token:staff})).status,404); assert.equal((await call("/admin/storage?centreId=ccb",{method:"GET",token:staff})).status,403);
  assert.equal((await pg.query("SELECT count(*) FROM permission_grants")).rows[0].count,before)});
 await check("activation link expiry is enforced",async()=>{
  await pg.query("UPDATE legacy_auth_accounts SET password_hash='!unactivated' WHERE id='a-stu2'"); await pg.query("DELETE FROM legacy_auth_sessions WHERE account_id='a-stu2'");
  assert.equal((await call("/admin/accounts/a-stu2/activation",{token:admin})).status,202);
  await waitFor(async()=>captures.some(c=>c.to==="other.student@synthetic.invalid")); const t=tokenFrom(captures.find(c=>c.to==="other.student@synthetic.invalid").text);
  await pg.query("UPDATE postgres_password_reset_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[sha(t)]);
  assert.equal((await call("/auth/password-reset/confirm",{body:{token:t,password:"Late-Mail2Go-1"}})).status,401);
  await pg.query("UPDATE legacy_auth_accounts SET password_hash=$1 WHERE id='a-stu2'",[hash("Synthetic-Pass-1")])});
 await check("forgot-password reply is identical for known, unknown and disabled accounts",async()=>{
  const n=captures.length; const known=await call("/auth/password-reset/request",{body:{email:"NEW.student@synthetic.invalid"}}); const unknown=await call("/auth/password-reset/request",{body:{email:"nobody@synthetic.invalid"}}); const disabled=await call("/auth/password-reset/request",{body:{email:"gone.student@synthetic.invalid"}});
  for(const x of [known,unknown,disabled]){assert.equal(x.status,200);assert.deepEqual(x.j,known.j)}
  assert.equal((await outboxFor("nobody@synthetic.invalid")).length,0); assert.equal((await outboxFor("gone.student@synthetic.invalid")).length,0);
  await waitFor(async()=>captures.length===n+1); assert.equal(captures.at(-1).subject,"Mail2Go — Reset your password"); assert.match(captures.at(-1).text,/\/reset-password\?token=/)});
 await check("reset revokes existing sessions and replaces the password",async()=>{
  const t=tokenFrom(captures.at(-1).text); const x=await call("/auth/password-reset/confirm",{body:{token:t,password:"Reset-Mail2Go-2"}}); assert.equal(x.status,200); assert.equal(x.j.purpose,"reset");
  assert.equal((await call("/auth/session",{method:"GET",token:student})).status,401);
  await login("new.student@synthetic.invalid","Fresh-Mail2Go-1",401); student=(await login("new.student@synthetic.invalid","Reset-Mail2Go-2")).j.token;
  assert.equal((await call("/auth/logout",{token:student})).status,200); assert.equal((await call("/auth/session",{method:"GET",token:student})).status,401)});
 await check("reset links are throttled per account without changing the public reply",async()=>{
  const before=(await outboxFor("other.student@synthetic.invalid")).length;
  for(let i=0;i<4;i++){const x=await call("/auth/password-reset/request",{body:{email:"other.student@synthetic.invalid"}});assert.equal(x.status,200)}
  assert.equal((await outboxFor("other.student@synthetic.invalid")).length-before,3)});
 await check("terminal delivery failure also scrubs the link",async()=>{
  await stop(worker); failNext=100; const w=start("backend/dist/backend/src/postgres-worker.js",{...common,UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"20"});
  await pg.query("UPDATE email_outbox SET attempts=4 WHERE recipient='other.student@synthetic.invalid' AND status='pending'");
  await waitFor(async()=>(await outboxFor("other.student@synthetic.invalid")).every(r=>r.status!=="pending"&&r.status!=="leased"),15000);
  for(const r of await outboxFor("other.student@synthetic.invalid")) assert.ok(!/token=/.test(r.body),`${r.status} still holds a link`);
  await stop(w); failNext=0});
 await check("repeated failed sign-ins lock the account even for the right password",async()=>{
  for(let i=0;i<5;i++) await login("plain.staff@synthetic.invalid","wrong-password",401);
  const x=await login("plain.staff@synthetic.invalid","Synthetic-Pass-1",401); assert.match(x.j.error.message,/Too many failed/)});
 await stop(api); await new Promise(r=>relay.close(r)); await pg.end();
 console.log(`PostgreSQL local-account activation/reset HTTP integration passed (${passed} checks): real API, independent worker, capture relay, synthetic identities.`);
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)});
NODE
