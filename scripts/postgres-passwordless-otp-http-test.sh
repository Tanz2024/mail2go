#!/usr/bin/env bash
# Passwordless sign-in (migration 0012) on PostgreSQL through the real API process and outbox worker:
# eligibility registry import, six-digit email codes, abuse limits, automatic student/staff provisioning,
# staff operations without approval, QR handover, passkeys and revocation. A local stub stands in for the
# Resend API (UNIMAIL_RESEND_URL) so every provider call is observed. Disposable database, synthetic data.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_otp_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{createServer}=require("node:http"),{spawn,execFileSync}=require("node:child_process"),crypto=require("node:crypto"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{Pool}=require("pg");
const {SoftAuthenticator}=require("./scripts/lib/soft-authenticator.cjs");
const url=`postgresql://localhost/${process.argv[2]}`, port=7100+(process.pid%300), children=[], WEB="http://web.test", logs=[];
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stdout.on("data",b=>logs.push(String(b)));c.stderr.on("data",b=>{logs.push(String(b));process.stderr.write(b)});children.push(c);return c};
const stop=c=>new Promise(r=>{if(!c||c.exitCode!==null||c.signalCode!==null)return r();c.once("exit",r);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout")};
const health=async p=>{try{return(await fetch(`http://127.0.0.1:${p}/api/health`)).ok}catch{return false}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
(async()=>{
 const pg=new Pool({connectionString:url});
 const n=async(sql,args=[])=>Number((await pg.query(sql,args)).rows[0].n);
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu'),('u2','OTHER','Other University','other.edu.my');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A'),('cb','u','B','Campus B'),('cx','u2','X','Other Campus');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','9–5'),('ccb','cb','CB','Centre B','Block B','9–5'),('ccx','cx','CX','Other Centre','Block X','9–5');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc-a','cc','A',1,1,'M','shared_shelf',10),('loc-b','ccb','B',1,1,'M','shared_shelf',10);
  INSERT INTO users (id,email,display_name,status) VALUES ('adm','admin@example.edu','Admin One','active'),('legacy','2024000099@student.example.edu','Legacy Student','active'),('carol','carol@example.edu','Carol (legacy student profile)','active');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('adm','supervisor','cc');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id,onboarded_at) VALUES ('legacy','2024000099','active','c',now()),('carol','2023555555','active','c',now());
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('adm','c',now()),('legacy','c',now()),('carol','c',now());
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('adm','cc',now());
  INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g1','adm','admin.staff.manage','campus','c','synthetic','t'),('g2','adm','admin.storage.manage','campus','c','synthetic','t');
  INSERT INTO legacy_auth_accounts VALUES ('a-adm','admin@example.edu','!passkey-only','staff','adm',false);`);
 const legacyHash=`scrypt:s4lt:${crypto.scryptSync("Legacy-Pass-1","s4lt",64).toString("hex")}`;
 await pg.query(`INSERT INTO legacy_auth_accounts VALUES ('a-legacy','2024000099@student.example.edu',$1,'student','legacy',false),('a-carol','carol@example.edu','!sso-only','student','carol',false)`,[legacyHash]);

 // Stub Resend API: every provider call lands here.
 const resend=[]; const relay=createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{resend.push({auth:q.headers.authorization,...JSON.parse(b)});s.writeHead(200,{"content-type":"application/json"});s.end(JSON.stringify({id:`re_${resend.length}`}))})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 const SECRET="synthetic-otp-secret-for-integration-tests-0123456789"; // gitleaks:allow
 const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:WEB,UNIMAIL_MAIL_TRANSPORT:"resend",RESEND_API_KEY:"re_test_key",UNIMAIL_RESEND_URL:`http://127.0.0.1:${relay.address().port}/emails`,UNIMAIL_MAIL_FROM:"Mail2Go <no-reply@mail2go.test>",UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50",UNIMAIL_REGISTRATION_UNIVERSITY_ID:"u",UNIMAIL_OTP_SECRET:SECRET,UNIMAIL_OTP_ENABLED:"true",UNIMAIL_ID_ENABLED:"true",UNIMAIL_RATE_LIMITS:JSON.stringify({"id.passkey.source":{limit:2000},"otp.verify.source":{limit:2000}})};
 const B=`http://127.0.0.1:${port}/api`;
 let api=start("backend/dist/backend/src/main.js",{...env,API_PORT:String(port)}); start("backend/dist/backend/src/postgres-worker.js",env); await waitFor(()=>health(port));

 const agent=(base=B,ip)=>{const jar=new Map();const cookie=()=>[...jar].map(([k,v])=>`${k}=${v}`).join("; ");
  const go=async(p,{method="GET",body,headers={}}={})=>{const csrf=jar.get("unimail_csrf");const r=await fetch(base+p,{method,headers:{...(ip?{"x-forwarded-for":ip}:{}),...headers,...(body!==undefined?{"content-type":"application/json"}:{}),...(jar.size?{cookie:cookie()}:{}),...(csrf&&method!=="GET"?{"x-csrf-token":decodeURIComponent(csrf)}:{})},body:body!==undefined?JSON.stringify(body):undefined});
   for(const c of r.headers.getSetCookie()){const [kv]=c.split(";");const i=kv.indexOf("=");const k=kv.slice(0,i),v=kv.slice(i+1);if(/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)||v==="")jar.delete(k);else jar.set(k,v)}
   const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,j,headers:r.headers}};
  return{go,jar,token:()=>jar.get("unimail_session")}};
 const counts=async()=>({challenges:await n("SELECT count(*) n FROM otp_challenges"),outbox:await n("SELECT count(*) n FROM email_outbox WHERE kind='otp'"),resend:resend.length});
 const isCode=(m,to)=>m.to[0]===to&&/code is \d{6}/.test(m.text);
 const codeFor=async(to,after=0)=>{await waitFor(()=>resend.slice(after).some(m=>isCode(m,to)));const m=[...resend].reverse().find(m=>isCode(m,to));return /code is (\d{6})/.exec(m.text)[1]};
 const ask=(a,email,identityNumber)=>a.go("/auth/otp/request",{method:"POST",body:{email,...(identityNumber?{identityNumber}:{})}});
 // Lets the next request through the 60-second resend interval without waiting.
 const age=async(seconds=61)=>pg.query(`UPDATE otp_request_events SET at=at-($1 * interval '1 second')`,[seconds]);
 const signIn=async(email,identityNumber,a=agent())=>{await age();const before=resend.length;const r=await ask(a,email,identityNumber);assert.equal(r.status,200,JSON.stringify(r.j));const code=await codeFor(email,before);const v=await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code}});assert.equal(v.status,200,JSON.stringify(v.j));return{a,v:v.j,code,challengeId:r.j.challengeId}};
 const csv=(rows)=>{const f=path.join(os.tmpdir(),`roster-${process.pid}-${Math.random().toString(36).slice(2)}.csv`);fs.writeFileSync(f,["identity_type,identity_number,email,status,campus_code",...rows].join("\n"));return f};
 const importer=(file,...extra)=>execFileSync(process.execPath,["backend/dist/backend/src/postgres/eligibility-import.js","--file",file,"--university","u","--source","Synthetic roster 2026-10","--operator","integration-test",...extra],{env:{...process.env,...env},encoding:"utf8"});

 const S1="2024000001@student.example.edu", S_INACTIVE="2024000002@student.example.edu", S_REVOKED="2024000003@student.example.edu", S_UNKNOWN="2024999999@student.example.edu";
 const ALICE="alice@example.edu", BOB="bob@example.edu";

 await check("fails closed with an empty registry: no email sign-in offered, no code, no outbox row, no provider call",async()=>{
  assert.equal((await agent().go("/auth/methods")).j.otp,false);
  const r=await ask(agent(),S1); assert.equal(r.status,503);
  assert.deepEqual(await counts(),{challenges:0,outbox:0,resend:0})});

 await check("roster import: dry run changes nothing; invalid rows block --apply; apply is idempotent and audited",async()=>{
  const bad=csv(["student,2024000010,2024000011@student.example.edu,active,A","staff,ST-X,someone@gmail.com,active,","student,2024000012,2024000012@student.example.edu,active,ZZ"]);
  const dry=importer(bad); assert.match(dry,/Dry run/); assert.match(dry,/3 rejected/);
  assert.throws(()=>importer(bad,"--apply"),/invalid; nothing was changed/);
  assert.equal(await n("SELECT count(*) n FROM eligible_identities"),0);
  const good=csv([`student,2024000001,${S1},active,A`,`student,2024000002,${S_INACTIVE},inactive,A`,`student,2024000003,${S_REVOKED},revoked,A`,"student,2024000099,2024000099@student.example.edu,active,A","student,2024000050,2024000050@student.example.edu,active,",`staff,STF001,${ALICE},active,`,`staff,STF002,${BOB},inactive,`,"staff,STF900,admin@example.edu,active,","staff,STF777,carol@example.edu,active,"]);
  assert.match(importer(good),/9 new/); assert.equal(await n("SELECT count(*) n FROM eligible_identities"),0);
  assert.match(importer(good,"--apply"),/Applied .*9 new, 0 updated, 0 unchanged/);
  assert.match(importer(good,"--apply"),/0 new, 0 updated, 9 unchanged/);
  // Collision: another id claiming an address that already belongs to someone.
  assert.match(importer(csv([`staff,STF003,${ALICE},active,`])),/email already belongs to a different identity/);
  assert.equal(await n("SELECT count(*) n FROM eligibility_imports"),5); assert.ok(await n("SELECT count(*) n FROM audit_events WHERE action='eligibility.import_applied'")>=2);
  assert.equal((await agent().go("/auth/methods")).j.otp,true)});

 const ineligible=[["unknown student id",S_UNKNOWN],["known student id typed with another student's email",S1,"2024000050"],["inactive student",S_INACTIVE],["revoked student",S_REVOKED],["unknown staff id",ALICE,"STF404"],["known staff id with the wrong email",BOB,"STF001"],["inactive staff",BOB,"STF002"],["valid student format but no authoritative record","2025123456@student.example.edu"]];
 await check("ineligible identities get the generic reply and NO challenge, NO outbox row, NO Resend call",async()=>{
  const before=await counts(); const replies=[];
  for(const [,email,idn] of ineligible){await age();const r=await ask(agent(),email,idn);assert.equal(r.status,200,email);replies.push(r.j.message);assert.match(r.j.challengeId,/^otp_[0-9a-f]{32}$/)}
  await sleep(400); assert.deepEqual(await counts(),before);
  assert.equal(new Set(replies).size,1); assert.equal(replies[0],"If your details are eligible, a verification code will be sent to your university email.");
  assert.ok(await n("SELECT count(*) n FROM otp_request_events WHERE outcome='refused'")>=ineligible.length);
  for(const reason of ["unknown_identity","id_mismatch","inactive","revoked","email_mismatch"]) assert.ok(await n("SELECT count(*) n FROM otp_request_events WHERE reason=$1",[reason])>=1,reason)});

 await check("public address rules: address outside the approved domains and missing staff id are told so (format only, no registry lookup)",async()=>{
  assert.equal((await ask(agent(),"someone@gmail.com")).status,400); const r=await ask(agent(),ALICE); assert.equal(r.status,400); assert.equal(r.j.error.field,"identityNumber")});

 let stuSession;
 await check("eligible student: one code, delivered through Resend; the code is never stored or logged in clear",async()=>{
  await age(); const before=await counts(); const a=agent(); const r=await ask(a,S1); assert.equal(r.status,200);
  const code=await codeFor(S1,before.resend); const after=await counts();
  assert.deepEqual([after.challenges-before.challenges,after.outbox-before.outbox,after.resend-before.resend],[1,1,1]);
  const sent=resend.at(-1); assert.equal(sent.auth,"Bearer re_test_key"); assert.match(sent.html,new RegExp(code)); assert.match(sent.text,/expires in 5 minutes/);
  // The provider sees the email a moment before the worker records it as sent.
  await waitFor(async()=>(await pg.query("SELECT status FROM email_outbox WHERE otp_challenge_id=$1",[r.j.challengeId])).rows[0].status==="sent");
  const row=(await pg.query("SELECT body,html_body,secret_ciphertext,status FROM email_outbox WHERE otp_challenge_id=$1",[r.j.challengeId])).rows[0];
  assert.equal(row.status,"sent"); assert.equal(row.secret_ciphertext,null); assert.ok(!row.body.includes(code)&&!row.html_body.includes(code));
  const ch=(await pg.query("SELECT code_hash,expires_at,created_at FROM otp_challenges WHERE id=$1",[r.j.challengeId])).rows[0];
  assert.notEqual(ch.code_hash,code); assert.notEqual(ch.code_hash,crypto.createHash("sha256").update(code).digest("hex"));
  assert.equal(Math.round((new Date(ch.expires_at)-new Date(ch.created_at))/60000),5);
  const dump=JSON.stringify((await pg.query("SELECT * FROM otp_challenges")).rows)+JSON.stringify((await pg.query("SELECT * FROM email_outbox")).rows)+JSON.stringify((await pg.query("SELECT * FROM otp_request_events")).rows)+JSON.stringify((await pg.query("SELECT * FROM audit_events")).rows);
  assert.ok(!dump.includes(`"${code}"`)&&!new RegExp(`\\b${code}\\b`).test(dump),"code in database"); assert.ok(!logs.join("").includes(code),"code in logs");
  assert.ok(!JSON.stringify(r.j).includes(code),"code in API response");
  stuSession={a,challengeId:r.j.challengeId,code}});

 await check("resend cooldown: a second request within 60 s is refused — identically for an unknown identity",async()=>{
  const r=await ask(agent(),S1); assert.equal(r.status,429); assert.ok(r.j.error.retryAfterSeconds<=60); assert.match(r.j.error.message,/seconds before requesting another code/);
  await ask(agent(),S_UNKNOWN); const u=await ask(agent(),S_UNKNOWN); assert.equal(u.status,429);
  assert.equal(await n("SELECT count(*) n FROM otp_challenges WHERE email=$1",[S1]),1)});

 await check("changing IP address does not bypass the per-identity limit",async()=>{
  const r1=await ask(agent(B,"10.20.0.1"),S1), r2=await ask(agent(B,"10.20.0.2"),S1); assert.equal(r1.status,429); assert.equal(r2.status,429)});

 await check("wrong code → attempts left; the right code signs in once; replay is refused",async()=>{
  const {a,challengeId,code}=stuSession; const wrong=code==="000000"?"111111":"000000";
  const w=await a.go("/auth/otp/verify",{method:"POST",body:{challengeId,code:wrong}}); assert.equal(w.status,401); assert.equal(w.j.error.attemptsLeft,4);
  const ok=await a.go("/auth/otp/verify",{method:"POST",body:{challengeId,code}}); assert.equal(ok.status,200,JSON.stringify(ok.j)); assert.equal(ok.j.role,"student"); assert.equal(ok.j.next,"/student"); assert.equal(ok.j.firstSignIn,true); assert.equal(ok.j.offerPasskey,true);
  const sc=ok.headers.getSetCookie().find(c=>c.startsWith("unimail_session=")); assert.match(sc,/HttpOnly/i); assert.match(sc,/SameSite=(Lax|Strict)/i);
  assert.equal((await agent().go("/auth/otp/verify",{method:"POST",body:{challengeId,code}})).status,410)});

 await check("student is provisioned automatically from the registry and sees only their own data",async()=>{
  const a=stuSession.a; const me=await a.go("/auth/me"); assert.equal(me.status,200); assert.equal(me.j.role,"student"); assert.equal(me.j.onboarding,false);
  const prof=(await pg.query("SELECT sp.student_number,sp.campus_id,sp.identity_source,la.password_hash,ei.user_id=u.id AS linked FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN legacy_auth_accounts la ON la.subject_id=u.id JOIN eligible_identities ei ON ei.email=u.email WHERE u.email=$1",[S1])).rows[0];
  assert.deepEqual(prof,{student_number:"2024000001",campus_id:"c",identity_source:"eligibility_registry",password_hash:"!passwordless",linked:true});
  assert.equal((await a.go("/student/parcels")).status,200);
  for(const p of ["/staff/queue/summary","/staff/parcels/search?q=x","/staff/centres"]) assert.ok([401,403].includes((await a.go(p)).status),p);
  assert.ok([401,403].includes((await a.go("/staff/pickup/confirm",{method:"POST",body:{code:"x",identityConfirmed:true,identityMethod:"student_id_card"}})).status))});

 await check("expired code is refused",async()=>{
  await age(); const a=agent(); const r=await ask(a,"2024000050@student.example.edu"); const code=await codeFor("2024000050@student.example.edu");
  await pg.query("UPDATE otp_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[r.j.challengeId]);
  assert.equal((await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code}})).status,410)});

 await check("a newer code supersedes the older one",async()=>{
  const E="2024000050@student.example.edu"; await age(); const a=agent(); const b1=resend.length; const r1=await ask(a,E); const c1=await codeFor(E,b1);
  // Wait for each code's own email so a late first email is never mistaken for the second.
  await age(); const b2=resend.length; const r2=await ask(a,E); const c2=await codeFor(E,b2);
  assert.equal((await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r1.j.challengeId,code:c1}})).status,410);
  const ok=await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r2.j.challengeId,code:c2}}); assert.equal(ok.status,200);
  assert.equal(ok.j.next,"/student/onboarding")});   // registry record without a campus → existing onboarding picks one

 await check("five wrong codes start a temporary cooldown that also blocks new codes (passkey stays available)",async()=>{
  const E="2024000099@student.example.edu"; await age(); const a=agent(); const r=await ask(a,E); const code=await codeFor(E,resend.length-1); const wrong=code==="999999"?"888888":"999999";
  for(let i=0;i<4;i++) assert.equal((await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code:wrong}})).status,401);
  const fifth=await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code:wrong}}); assert.equal(fifth.status,429); assert.match(fifth.j.error.message,/15 minutes/);
  assert.equal((await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code}})).status,429);
  await age(); const blocked=await ask(agent(),E); assert.equal(blocked.status,429);
  assert.equal((await agent().go("/id/passkeys/login/options",{method:"POST",body:{}})).status,200);
  await pg.query("DELETE FROM otp_lockouts")});

 await check("repeated requests: at most 3 codes per identity in 15 minutes and 5 in 24 hours",async()=>{
  const E="2024000099@student.example.edu"; await pg.query("DELETE FROM otp_request_events");
  for(let i=0;i<3;i++){await age();assert.equal((await ask(agent(),E)).status,200)}
  await age(); const r=await ask(agent(),E); assert.equal(r.status,429); assert.match(r.j.error.message,/15 minutes/);
  await age(16*60); for(let i=0;i<2;i++){await age();assert.equal((await ask(agent(),E)).status,200)}
  await age(16*60); const day=await ask(agent(),E); assert.equal(day.status,429); assert.ok(day.j.error.retryAfterSeconds>3600);
  await pg.query("DELETE FROM otp_request_events")});

 await check("concurrent sends for one identity: exactly one code and one email",async()=>{
  const E="2024000099@student.example.edu"; const ch=await n("SELECT count(*) n FROM otp_challenges WHERE email=$1",[E]);
  const rs=await Promise.all(Array.from({length:8},()=>ask(agent(),E)));
  assert.equal(rs.filter(r=>r.status===200).length,1); assert.equal(rs.filter(r=>r.status===429).length,7);
  assert.equal(await n("SELECT count(*) n FROM otp_challenges WHERE email=$1",[E]),ch+1)});

 await check("concurrent verification of one code: exactly one session",async()=>{
  const E="2024000050@student.example.edu"; await age(); const before=resend.length; const r=await ask(agent(),E); const code=await codeFor(E,before);
  const ss=await n("SELECT count(*) n FROM legacy_auth_sessions");
  const vs=await Promise.all(Array.from({length:6},()=>agent().go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code}})));
  assert.equal(vs.filter(v=>v.status===200).length,1); assert.equal(await n("SELECT count(*) n FROM legacy_auth_sessions"),ss+1)});

 await check("shared campus Wi-Fi: many different students behind one address are not blocked by each other",async()=>{
  const statuses=[]; for(let i=0;i<40;i++) statuses.push((await ask(agent(B,"10.99.0.1"),`20249${String(i).padStart(5,"0")}@student.example.edu`)).status);
  assert.ok(statuses.every(s=>s===200),String(statuses))});

 let alice, aliceId;
 await check("eligible staff: code signs in at once with no approval; a centre must be chosen explicitly",async()=>{
  const {a,v}=await signIn(ALICE,"stf001"); alice=a; assert.equal(v.role,"staff"); assert.equal(v.needsCentre,true); assert.equal(v.next,"/staff/centre");
  aliceId=(await pg.query("SELECT id FROM users WHERE email=$1",[ALICE])).rows[0].id;
  assert.equal(await n("SELECT count(*) n FROM staff_access_requests WHERE user_id=$1",[aliceId]),0);
  assert.equal((await a.go("/staff/queue/summary")).status,403);
  const list=await a.go("/staff/centres"); assert.equal(list.status,200); assert.deepEqual(list.j.value.centres.map(c=>c.id).sort(),["cc","ccb"]);
  assert.equal((await a.go("/staff/centre",{method:"POST",body:{centreId:"ccx"}})).status,403);   // another university's centre
  assert.equal((await a.go("/staff/centre",{method:"POST",body:{centreId:"cc"}})).status,200);
  assert.equal((await a.go("/staff/queue/summary")).j.centreId,"cc");
  assert.deepEqual((await pg.query("SELECT role,collection_centre_id FROM staff_profiles WHERE user_id=$1",[aliceId])).rows[0],{role:"counter_staff",collection_centre_id:"cc"});
  assert.equal(await n("SELECT count(*) n FROM permission_grants WHERE user_id=$1",[aliceId]),0)});

 await check("no automatic administrator access for ordinary staff",async()=>{
  for(const p of ["/admin/storage?centreId=cc","/admin/audit?centreId=cc","/admin/staff-requests"]) { const r=await alice.go(p); assert.ok(r.status===403||(r.status===200&&Array.isArray(r.j.value)&&r.j.value.length===0),`${p} ${r.status}`); }
  assert.equal((await alice.go("/admin/storage",{method:"POST",body:{centreId:"cc",rack:"Z",level:1,slot:1,sizeClass:"M"}})).status,403)});

 await check("staff operations without approval: register, store, process, ready, QR verify and handover — audited with actor and centre",async()=>{
  const stuId=(await pg.query("SELECT id FROM users WHERE email=$1",[S1])).rows[0].id;
  const reg=await alice.go("/staff/parcels",{method:"POST",body:{trackingNumber:"OTP-TRK-1",courier:"PosLaju",size:"M",labelName:"Student One",studentId:stuId,recipientEvidence:{method:"student_id_on_label",labelIdentifier:"2024000001"},storageLocationId:"loc-a"}}); assert.equal(reg.status,201,JSON.stringify(reg.j));
  const pid=reg.j.value.parcel.id;
  assert.equal((await alice.go(`/staff/parcels/${pid}/processing`,{method:"POST",body:{}})).status,200);
  const ready=await alice.go(`/staff/parcels/${pid}/ready`,{method:"POST",body:{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true}}); assert.equal(ready.status,200,JSON.stringify(ready.j));
  const qr=await stuSession.a.go(`/student/parcels/${pid}/credential`,{method:"POST",body:{}}); assert.equal(qr.status,200); const code=qr.j.credential.code;
  assert.equal((await agent().go("/staff/pickup/confirm",{method:"POST",body:{code,identityConfirmed:true,identityMethod:"student_id_card"}})).status,401);   // not signed in
  assert.equal((await alice.go("/staff/pickup/confirm",{method:"POST",body:{code,identityConfirmed:false,identityMethod:"student_id_card"}})).status,400);  // identity check required
  assert.equal((await alice.go("/staff/pickup/verify",{method:"POST",body:{code}})).status,200);
  assert.equal((await alice.go("/staff/pickup/confirm",{method:"POST",body:{code,identityConfirmed:true,identityMethod:"student_id_card"}})).status,200);
  assert.equal((await alice.go("/staff/pickup/confirm",{method:"POST",body:{code,identityConfirmed:true,identityMethod:"student_id_card"}})).status,409);
  assert.deepEqual((await pg.query("SELECT status,storage_location_id FROM parcels WHERE id=$1",[pid])).rows[0],{status:"collected",storage_location_id:null});
  assert.deepEqual((await pg.query("SELECT staff_user_id,collection_centre_id FROM handover_records WHERE parcel_id=$1",[pid])).rows[0],{staff_user_id:aliceId,collection_centre_id:"cc"});
  assert.ok(await n("SELECT count(*) n FROM audit_events WHERE actor_id=$1 AND collection_centre_id='cc' AND entity_type='parcel'",[aliceId])>=3)});

 await check("staff may switch to another centre; scope follows the explicit choice",async()=>{
  assert.equal((await alice.go("/staff/centre",{method:"POST",body:{centreId:"ccb"}})).status,200);
  assert.equal((await alice.go("/staff/queue/summary")).j.centreId,"ccb");
  assert.equal((await alice.go("/staff/parcels/search?q=OTP-TRK-1")).j.length,0);   // centre A's parcels are out of scope now
  assert.ok(await n("SELECT count(*) n FROM audit_events WHERE action='staff.centre_selected' AND actor_id=$1",[aliceId])>=2)});

 await check("existing accounts migrate: same user, linked to the registry; password hash untouched; legacy staff keep their role",async()=>{
  const {v}=await signIn("2024000099@student.example.edu"); assert.equal(v.firstSignIn,false); assert.equal(v.role,"student");
  assert.equal((await pg.query("SELECT user_id FROM eligible_identities WHERE identity_number='2024000099'")).rows[0].user_id,"legacy");
  assert.equal((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE id='a-legacy'")).rows[0].password_hash,legacyHash);
  assert.equal(await n("SELECT count(*) n FROM users WHERE email='2024000099@student.example.edu'"),1);
  const adm=await signIn("admin@example.edu","STF900"); assert.equal(adm.v.role,"staff"); assert.equal(adm.v.needsCentre,false);
  assert.equal((await pg.query("SELECT role FROM staff_profiles WHERE user_id='adm'")).rows[0].role,"supervisor");
  assert.equal((await adm.a.go("/admin/storage?centreId=cc")).status,200)});

 await check("incompatible existing account is refused, not merged (staff record vs. an existing student profile)",async()=>{
  await age(); const a=agent(); const r=await ask(a,"carol@example.edu","STF777"); const code=await codeFor("carol@example.edu",resend.length-1);
  const v=await a.go("/auth/otp/verify",{method:"POST",body:{challengeId:r.j.challengeId,code}}); assert.equal(v.status,403);
  assert.equal(await n("SELECT count(*) n FROM staff_profiles WHERE user_id='carol'"),0);
  assert.ok(await n("SELECT count(*) n FROM audit_events WHERE action='auth.provisioning_refused' AND metadata->>'reason'='student_account_for_staff_identity'")>=1)});

 await check("self-registration, staff applications and email-link recovery are closed while the registry is on",async()=>{
  assert.equal((await agent().go("/auth/register/student",{method:"POST",body:{email:S_UNKNOWN}})).status,410);
  assert.equal((await agent().go("/id/enroll/student",{method:"POST",body:{email:S_UNKNOWN}})).status,410);
  assert.equal((await agent().go("/id/enroll/staff",{method:"POST",body:{email:"zed@example.edu",staffNumber:"Z1"}})).status,410);
  assert.equal((await agent().go("/id/recover",{method:"POST",body:{email:S1}})).status,410)});

 const phone=new SoftAuthenticator(WEB); let credId;
 await check("after a code sign-in a passkey can be added without a prior passkey; passkey sign-in then works, also during an OTP cooldown",async()=>{
  const a=stuSession.a; const o=await a.go("/id/passkeys/register/options",{method:"POST",body:{}}); assert.equal(o.status,200,JSON.stringify(o.j));
  const resp=phone.create(o.j.value); credId=resp.id; assert.equal((await a.go("/id/passkeys/register/verify",{method:"POST",body:{response:resp,name:"iPhone"}})).status,201);
  // Lost-device recovery: a fresh code session may add another passkey without the first one.
  const fresh=(await signIn(S1)).a; const o2=await fresh.go("/id/passkeys/register/options",{method:"POST",body:{}}); assert.equal(o2.status,200,JSON.stringify(o2.j));
  await pg.query("UPDATE legacy_auth_sessions SET created_at=now()-interval '1 hour' WHERE token_hash=$1",[crypto.createHash("sha256").update(fresh.token()).digest("hex")]);
  assert.equal((await fresh.go("/id/passkeys/register/options",{method:"POST",body:{}})).j.error.code,"REAUTH_REQUIRED");
  assert.equal((await ask(agent(),S1)).status,429);   // code requests cooling down…
  const p=agent(); const lo=await p.go("/id/passkeys/login/options",{method:"POST",body:{}}); const lv=await p.go("/id/passkeys/login/verify",{method:"POST",body:{response:phone.get(lo.j.value,credId)}});
  assert.equal(lv.status,200); assert.equal(lv.j.role,"student")});   // …passkey still works

 await check("admin step-up still needs a real passkey check (a code session is not enough)",async()=>{
  const adm=(await signIn("admin@example.edu","STF900")).a; const r=await adm.go("/admin/staff/x/revoke",{method:"POST",body:{reason:"testing step-up"}}); assert.equal(r.status,403); assert.equal(r.j.error.code,"REAUTH_REQUIRED")});

 await check("legacy password sign-in still works by default, and is retired with UNIMAIL_LEGACY_PASSWORD_LOGIN=false",async()=>{
  assert.equal((await agent().go("/auth/login",{method:"POST",body:{email:"2024000099@student.example.edu",password:"Legacy-Pass-1"}})).status,200);
  const off=start("backend/dist/backend/src/main.js",{...env,UNIMAIL_LEGACY_PASSWORD_LOGIN:"false",API_PORT:String(port+1)}); await waitFor(()=>health(port+1));
  const O=`http://127.0.0.1:${port+1}/api`;
  assert.equal((await agent(O).go("/auth/login",{method:"POST",body:{email:"2024000099@student.example.edu",password:"Legacy-Pass-1"}})).status,410);
  assert.equal((await agent(O).go("/auth/password-reset/request",{method:"POST",body:{email:S1}})).status,410);
  assert.equal((await agent(O).go("/auth/methods")).j.legacyPassword,false);
  await stop(off)});

 await check("daily email budget: requests beyond it send nothing and raise one alert; passkeys unaffected",async()=>{
  const sent=await n("SELECT count(*) n FROM otp_request_events WHERE outcome='sent'");
  const capped=start("backend/dist/backend/src/main.js",{...env,UNIMAIL_OTP_DAILY_EMAIL_BUDGET:String(Math.max(1,sent)),API_PORT:String(port+2)}); await waitFor(()=>health(port+2));
  const C=`http://127.0.0.1:${port+2}/api`; await age(); const before=await counts();
  const r=await ask(agent(C),"2024000050@student.example.edu"); assert.equal(r.status,503); await sleep(300);
  assert.deepEqual(await counts(),before);
  assert.equal(await n("SELECT count(*) n FROM security_events WHERE action='otp.email_budget_exhausted'"),1);
  await age(); await ask(agent(C),"2024000050@student.example.edu"); assert.equal(await n("SELECT count(*) n FROM security_events WHERE action='otp.email_budget_exhausted'"),1);
  assert.equal((await agent(C).go("/id/passkeys/login/options",{method:"POST",body:{}})).status,200);
  await stop(capped)});

 await check("withdrawing eligibility revokes access at once: sessions end, passkey refused, no new codes; re-activation restores sign-in",async()=>{
  const live=stuSession.a; assert.equal((await live.go("/auth/me")).status,200);
  const f=csv([`student,2024000001,${S1},revoked,A`]); assert.match(importer(f,"--apply"),/1 updated/);
  assert.equal((await live.go("/auth/me")).status,401);
  const p=agent(); const lo=await p.go("/id/passkeys/login/options",{method:"POST",body:{}}); assert.equal((await p.go("/id/passkeys/login/verify",{method:"POST",body:{response:phone.get(lo.j.value,credId)}})).status,401);
  await age(); const before=await counts(); assert.equal((await ask(agent(),S1)).status,200); await sleep(300); assert.deepEqual(await counts(),before);
  // A staff member deactivated by --deactivate-missing loses access too.
  const sync=csv([`student,2024000001,${S1},active,A`,"student,2024000099,2024000099@student.example.edu,active,A","student,2024000050,2024000050@student.example.edu,active,","staff,STF900,admin@example.edu,active,","staff,STF777,carol@example.edu,active,",`student,2024000002,${S_INACTIVE},inactive,A`,`student,2024000003,${S_REVOKED},revoked,A`,`staff,STF002,${BOB},inactive,`]);
  assert.match(importer(sync,"--apply","--deactivate-missing"),/1 deactivated/);
  assert.equal((await alice.go("/staff/queue/summary")).status,401);
  const back=await signIn(S1); assert.equal(back.v.role,"student")});

 await check("sign-out ends the session",async()=>{
  const {a}=await signIn("2024000099@student.example.edu"); assert.equal((await a.go("/auth/logout",{method:"POST",body:{}})).status,200); assert.equal((await a.go("/auth/me")).status,401)});

 await check("no code ever appeared in API or worker logs",async()=>{
  const all=logs.join(""); for(const m of resend){const code=/code is (\d{6})/.exec(m.text)?.[1]; if(code) assert.ok(!all.includes(code),"code leaked to logs")}});

 console.log(`passwordless OTP integration: ${passed} checks passed`);
 for(const c of children) await stop(c); relay.close(); await pg.end();
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)});
NODE
