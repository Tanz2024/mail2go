#!/usr/bin/env bash
# Sign-in security on PostgreSQL through the real API process: refused sign-ins stay in the audit log,
# guesses are limited per account even when sent in parallel, and neither answers, limits nor timing
# reveal whether an account exists. Disposable database, synthetic data.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_login_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{spawn}=require("node:child_process"),crypto=require("node:crypto"),{Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`;
const port=7500+(process.pid%300),B=`http://127.0.0.1:${port}/api`,children=[],logs=[];
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout\n"+logs.join("").slice(-2000))};
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
(async()=>{
 const pg=new Pool({connectionString:url});
 const n=async(sql,args=[])=>Number((await pg.query(sql,args)).rows[0].n);
 const PW="Synthetic-Pass-1", h=`scrypt:s4lt:${crypto.scryptSync(PW,"s4lt",64).toString("hex")}`;
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','9–5');
  INSERT INTO users (id,email,display_name,status) VALUES ('stu','2024000001@student.example.edu','Student One','active'),('sta','staff.one@example.edu','Staff One','active'),('dis','2024000002@student.example.edu','Disabled Student','active'),('nop','2024000003@student.example.edu','Passwordless Student','active');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id,onboarded_at) VALUES ('stu','2024000001','active','c',now()),('dis','2024000002','active','c',now()),('nop','2024000003','active','c',now());
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('sta','supervisor','cc');
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stu','c',now()),('sta','c',now());
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('sta','cc',now());`);
 await pg.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ('a-stu','2024000001@student.example.edu',$1,'student','stu',false),('a-sta','staff.one@example.edu',$1,'staff','sta',false),('a-dis','2024000002@student.example.edu',$1,'student','dis',true),('a-nop','2024000003@student.example.edu','!passwordless','student','nop',false)`,[h]);
 const api=spawn(process.execPath,["backend/dist/backend/src/main.js"],{env:{...process.env,UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:"http://web.test",UNIMAIL_LEGACY_PASSWORD_LOGIN:"true",API_PORT:String(port)},stdio:["ignore","pipe","pipe"]});
 children.push(api); api.stdout.on("data",b=>logs.push(String(b))); api.stderr.on("data",b=>logs.push(String(b)));
 await waitFor(async()=>{try{return(await fetch(`${B}/health`)).ok}catch{return false}});
 const post=async(p,body)=>{const r=await fetch(B+p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});return{status:r.status,j:await r.json()}};
 const login=(email,password,role)=>post("/auth/login",{email,password,...(role?{role}:{})});
 const clear=()=>pg.query("DELETE FROM rate_limit_counters");
 const STU="2024000001@student.example.edu",STA="staff.one@example.edu",DIS="2024000002@student.example.edu",NOP="2024000003@student.example.edu",UNK="2024999999@student.example.edu";

 await check("every refused sign-in stays in the audit log with its reason and without the typed address or password",async()=>{
  for(const [e,p] of [[STU,"Wrong-Guess-9"],[UNK,"Wrong-Guess-9"],[DIS,PW],[NOP,PW]]) assert.equal((await login(e,p)).status,401);
  const rows=(await pg.query("SELECT actor_id,metadata FROM audit_events WHERE action='auth.login_rejected' ORDER BY created_at")).rows;
  assert.deepEqual(rows.map(r=>r.metadata.reason),["wrong_password","unknown_account","account_disabled","no_password"]);
  assert.ok(!JSON.stringify(rows).includes("Wrong-Guess")&&!JSON.stringify(rows).includes(UNK));
  assert.equal(await n("SELECT count(*) n FROM legacy_auth_sessions"),0)});

 await check("unknown, disabled, passwordless and wrong-password sign-ins get the same answer",async()=>{
  await clear(); const answers=[]; for(const [e,p] of [[STU,"nope"],[UNK,PW],[DIS,PW],[NOP,PW]]) {const r=await login(e,p);answers.push(JSON.stringify([r.status,r.j]))}
  assert.equal(new Set(answers).size,1,answers.join("\n"))});

 await check("an unknown address takes as long as a wrong password",async()=>{
  // Taking turns, so that a busy computer slows all three alike.
  const times={[STU]:[],[UNK]:[],[NOP]:[]}; for(let i=0;i<13;i++) for(const e of Object.keys(times)){await clear();const s=performance.now();await login(e,"nope");if(i>1)times[e].push(performance.now()-s)}
  const [real,unknown,none]=Object.values(times).map(t=>t.sort((a,b)=>a-b)[5]); console.log(`    wrong ${real.toFixed(1)} ms, unknown ${unknown.toFixed(1)} ms, passwordless ${none.toFixed(1)} ms`);
  assert.ok(unknown>real*0.6&&none>real*0.6,`wrong ${real.toFixed(1)}ms, unknown ${unknown.toFixed(1)}ms, passwordless ${none.toFixed(1)}ms`)});

 await check("30 parallel guesses: only five reach the password check, for known and unknown addresses alike",async()=>{
  for(const e of [STU,UNK]){await clear();const before=await n("SELECT count(*) n FROM audit_events WHERE action='auth.login_rejected'");
   const r=await Promise.all(Array.from({length:30},(_,i)=>login(e,`guess-${i}`)));
   assert.ok(r.every(x=>x.status===401)); assert.equal(r.filter(x=>x.j.error.retryAfterSeconds>0).length,25);
   assert.equal(await n("SELECT count(*) n FROM audit_events WHERE action='auth.login_rejected'")-before,5)}
  await clear(); for(let i=0;i<5;i++) await login(STU,"nope");
  assert.equal((await login(STU,PW)).status,401,"the right password is refused too while the limit lasts")});

 await check("successful sign-ins never use up the limit",async()=>{await clear();for(let i=0;i<8;i++) assert.equal((await login(STU,PW)).status,200)});

 await check("role check: the wrong area is refused only after the right password, creates no session and is audited",async()=>{
  await clear(); const before=await n("SELECT count(*) n FROM legacy_auth_sessions");
  const r=await login(STU,PW,"staff"); assert.equal(r.status,403); assert.match(r.j.error.message,/registered as student, not staff/);
  assert.equal((await login(STA,PW,"student")).status,403);
  assert.equal(await n("SELECT count(*) n FROM legacy_auth_sessions"),before);
  assert.equal(await n("SELECT count(*) n FROM audit_events WHERE action='auth.login_role_refused'"),2);
  const wrong=await login(STU,"nope","staff"),unknown=await login(UNK,"nope","staff"); assert.deepEqual([wrong.status,wrong.j],[unknown.status,unknown.j]);
  assert.equal((await login(STU,PW,"student")).status,200); assert.equal((await login(STA,PW,"staff")).status,200)});

 await check("asking for an email code never reveals whether an account exists, whichever area is used",async()=>{
  for(const expectedRole of [undefined,"student","staff"]){const ask=email=>post("/auth/otp/request",{email,...(expectedRole?{expectedRole}:{})});
   const known=await ask(STU),unknown=await ask(UNK); assert.deepEqual([known.status,known.j],[unknown.status,unknown.j]);
   if(expectedRole==="staff") assert.equal(known.status,403)}});

 await check("public tracking shows a broad status only",async()=>{
  await pg.query(`INSERT INTO parcels (id,tracking_number,courier,size_class,status,collection_centre_id,label_name,received_at) VALUES ('p1','SYN-0001-X','Other','M','exception','cc','Private Name',now())`);
  const r=await fetch(`${B}/tracking/syn0001x`); assert.equal(r.status,200); assert.deepEqual(await r.json(),{trackingNumber:"SYN-0001-X",status:"processing",ownerVerified:false})});

 await pg.end(); console.log(`login security: ${passed} checks passed`);
})().then(()=>{children.forEach(c=>c.kill());process.exit(0)},e=>{console.error(e);console.error(logs.join("").slice(-1500));children.forEach(c=>c.kill());process.exit(1)});
NODE
