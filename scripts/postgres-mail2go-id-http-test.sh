#!/usr/bin/env bash
# Mail2Go ID (passkeys) on PostgreSQL through the real API process and outbox worker, with a software
# WebAuthn authenticator (scripts/lib/soft-authenticator.cjs). Verification is done by the server
# (SimpleWebAuthn). Disposable database, synthetic identities, local mail capture only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_id_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{createServer}=require("node:http"),{spawn}=require("node:child_process"),crypto=require("node:crypto"),{Pool}=require("pg");
const {SoftAuthenticator}=require("./scripts/lib/soft-authenticator.cjs");
const url=`postgresql://localhost/${process.argv[2]}`, port=6800+(process.pid%300), children=[], WEB="http://web.test";
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(r=>{if(!c||c.exitCode!==null||c.signalCode!==null)return r();c.once("exit",r);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout")};
const health=async p=>{try{return(await fetch(`http://127.0.0.1:${p}/api/health`)).ok}catch{return false}};
const sha=v=>crypto.createHash("sha256").update(v).digest("hex");
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
(async()=>{
 const pg=new Pool({connectionString:url});
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A'),('cb','u','B','Campus B');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','9–5'),('ccb','cb','CB','Centre B','Block B','9–5');
  INSERT INTO users (id,email,display_name,status) VALUES ('adm','admin@example.edu','Admin One','active'),('adm2','admin2@example.edu','Admin Two (lesser)','active'),('legacy','2024000099@student.example.edu','Legacy Student','active');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('adm','supervisor','cc'),('adm2','supervisor','cc');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id,onboarded_at) VALUES ('legacy','2024000099','active','c',now());
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('adm','c',now()),('adm2','c',now()),('legacy','c',now());
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('adm','cc',now()),('adm2','cc',now());
  INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g1','adm','admin.staff.manage','campus','c','synthetic','t'),('g2','adm','admin.storage.manage','campus','c','synthetic','t'),('g3','adm2','admin.staff.manage','centre','cc','synthetic','t');
  INSERT INTO legacy_auth_accounts VALUES ('a-adm','admin@example.edu','!passkey-only','staff','adm',false),('a-adm2','admin2@example.edu','!passkey-only','staff','adm2',false);`);
 await pg.query(`INSERT INTO legacy_auth_accounts VALUES ('a-legacy','2024000099@student.example.edu',$1,'student','legacy',false)`,[`scrypt:s4lt:${crypto.scryptSync("Legacy-Pass-1","s4lt",64).toString("hex")}`]);
 const mail=[]; const relay=createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{mail.push(JSON.parse(b));s.writeHead(202);s.end()})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 // Student enrolment is closed unless the address is on the pilot list.
 const PILOT="2024123456@student.example.edu,2024555555@student.example.edu,2024000099@student.example.edu";
 const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:WEB,UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:`http://127.0.0.1:${relay.address().port}`,UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50",UNIMAIL_REGISTRATION_UNIVERSITY_ID:"u",UNIMAIL_ID_PILOT_ALLOWED_EMAILS:PILOT,UNIMAIL_RATE_LIMITS:JSON.stringify({"id.passkey.source":{limit:2000},"id.link.source":{limit:2000},"id.enroll.source":{limit:2000}})};
 const B=`http://127.0.0.1:${port}/api`;

 await check("Mail2Go ID is off unless UNIMAIL_ID_ENABLED=true: every route answers 404",async()=>{
  const off=start("backend/dist/backend/src/main.js",{...env,API_PORT:String(port+1)}); await waitFor(()=>health(port+1));
  assert.equal((await (await fetch(`http://127.0.0.1:${port+1}/api/id/config`)).json()).enabled,false);
  for(const p of ["/id/enroll/student","/id/passkeys/login/options","/id/recover"]) assert.equal((await fetch(`http://127.0.0.1:${port+1}/api${p}`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,404);
  await stop(off)});
 start("backend/dist/backend/src/main.js",{...env,UNIMAIL_ID_ENABLED:"true",API_PORT:String(port)}); start("backend/dist/backend/src/postgres-worker.js",env); await waitFor(()=>health(port));

 // A tiny browser: cookie jar + CSRF header, like the web app.
 const agent=()=>{const jar=new Map();const cookie=()=>[...jar].map(([k,v])=>`${k}=${v}`).join("; ");
  const go=async(p,{method="GET",body}={})=>{const csrf=jar.get("unimail_csrf");const r=await fetch(B+p,{method,headers:{...(body!==undefined?{"content-type":"application/json"}:{}),...(jar.size?{cookie:cookie()}:{}),...(csrf&&method!=="GET"?{"x-csrf-token":decodeURIComponent(csrf)}:{})},body:body!==undefined?JSON.stringify(body):undefined});
   for(const c of r.headers.getSetCookie()){const [kv]=c.split(";");const i=kv.indexOf("=");const k=kv.slice(0,i),v=kv.slice(i+1);if(/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)||v==="")jar.delete(k);else jar.set(k,v)}
   const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,j}};
  return{go,jar,token:()=>jar.get("unimail_session")}};
 const linkFor=(to,re)=>{const m=[...mail].reverse().find(m=>m.to===to&&re.test(m.subject));return m&&decodeURIComponent(/token=([^\s]+)/.exec(m.text)[1])};
 const enrolPasskey=async(a,auth,name="Phone")=>{const o=await a.go("/id/passkeys/register/options",{method:"POST",body:{}});assert.equal(o.status,200,JSON.stringify(o.j));const resp=auth.create(o.j.value);const v=await a.go("/id/passkeys/register/verify",{method:"POST",body:{response:resp,name}});assert.equal(v.status,201,JSON.stringify(v.j));return resp.id};
 const passkeySignIn=async(a,auth,credId,knobs)=>{const o=await a.go("/id/passkeys/login/options",{method:"POST",body:{}});const resp=auth.get(o.j.value,credId,knobs);return {r:await a.go("/id/passkeys/login/verify",{method:"POST",body:{response:resp}}),resp,options:o.j.value}};
 const reauth=async(a,auth,credId)=>{const o=await a.go("/id/reauth/options",{method:"POST",body:{}});return a.go("/id/reauth/verify",{method:"POST",body:{response:auth.get(o.j.value,credId)}})};
 const STU="2024123456@student.example.edu";
 const phone=new SoftAuthenticator(WEB), laptop=new SoftAuthenticator(WEB);
 let stu=agent(), cred1, cred2;

 // ---------------------------------------------------------------- student
 await check("student enrolment: address format checked; verification link single-use; no password created",async()=>{
  assert.equal((await stu.go("/id/enroll/student",{method:"POST",body:{email:"someone@gmail.com"}})).status,400);
  const ok=await stu.go("/id/enroll/student",{method:"POST",body:{email:STU}}); assert.equal(ok.status,200);
  await waitFor(async()=>!!linkFor(STU,/confirm your student email/i)); const t=linkFor(STU,/confirm your student email/i);
  const pv=await stu.go(`/id/verify/preview?token=${encodeURIComponent(t)}`); assert.equal(pv.j.value.studentNumber,"2024123456");
  const done=await stu.go("/id/verify/student",{method:"POST",body:{token:t,displayName:"Aina Passkey",campusId:"c"}}); assert.equal(done.status,201);
  assert.equal((await stu.go("/id/verify/student",{method:"POST",body:{token:t,displayName:"Again",campusId:"c"}})).status,401);
  assert.equal((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE email=$1",[STU])).rows[0].password_hash,"!passkey-only")});
 await check("first passkey registered (UV required, attestation none), owner notified",async()=>{
  cred1=await enrolPasskey(stu,phone,"iPhone");
  await waitFor(async()=>mail.some(m=>m.to===STU&&/new passkey added/i.test(m.subject)));
  assert.equal((await stu.go("/id/passkeys")).j.value.length,1)});
 await check("returning student signs in with the passkey alone; a new session replaces the presented one",async()=>{
  const before=stu.token(); const {r}=await passkeySignIn(stu,phone,cred1); assert.equal(r.status,200); assert.equal(r.j.role,"student");
  assert.notEqual(stu.token(),before);
  assert.equal((await fetch(`${B}/auth/me`,{headers:{authorization:`Bearer ${before}`}})).status,401);   // fixation: old session ended
  assert.equal((await stu.go("/student/parcels")).status,200);
  assert.equal((await stu.go("/auth/login",{method:"POST",body:{email:STU,password:"!passkey-only"}})).status,401)});
 await check("replayed, expired and wrong-purpose challenges are refused",async()=>{
  const {resp}=await passkeySignIn(agent(),phone,cred1);
  assert.equal((await agent().go("/id/passkeys/login/verify",{method:"POST",body:{response:resp}})).status,401);                 // replay
  const o=await agent().go("/id/passkeys/login/options",{method:"POST",body:{}}); await pg.query("UPDATE webauthn_challenges SET expires_at=now()-interval '1 second' WHERE challenge=$1",[o.j.value.challenge]);
  assert.equal((await agent().go("/id/passkeys/login/verify",{method:"POST",body:{response:phone.get(o.j.value,cred1)}})).status,401);  // expired
  const reg=await stu.go("/id/reauth/options",{method:"POST",body:{}});
  assert.equal((await agent().go("/id/passkeys/login/verify",{method:"POST",body:{response:phone.get(reg.j.value,cred1)}})).status,401)});  // purpose mismatch
 await check("wrong origin, wrong RP ID, missing user verification and a forged signature are refused",async()=>{
  for(const knobs of [{origin:"https://evil.example"},{rpId:"evil.example"},{uv:false},{type:"webauthn.create"}]) assert.equal((await passkeySignIn(agent(),phone,cred1,knobs)).r.status,401,JSON.stringify(knobs));
  const o=await agent().go("/id/passkeys/login/options",{method:"POST",body:{}}); const resp=phone.get(o.j.value,cred1); resp.response.signature=Buffer.from("forged").toString("base64url");
  assert.equal((await agent().go("/id/passkeys/login/verify",{method:"POST",body:{response:resp}})).status,401)});
 await check("a cloned authenticator (signature counter does not increase) is refused and audited",async()=>{
  const cur=Number((await pg.query("SELECT sign_count FROM webauthn_credentials WHERE id=$1",[cred1])).rows[0].sign_count);
  assert.equal((await passkeySignIn(agent(),phone,cred1,{counter:cur})).r.status,401);
  assert.ok((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='id.passkey_sign_in_refused' AND metadata->>'reason'='sign_count_regression'")).rows[0].n>=1);
  phone.creds.get(cred1).counter=cur});
 await check("multiple passkeys: adding one needs a recent passkey check; duplicates refused; rename and remove",async()=>{
  await pg.query("UPDATE legacy_auth_sessions SET reauth_at=now()-interval '1 hour' WHERE token_hash=$1",[sha(stu.token())]);
  assert.equal((await stu.go("/id/passkeys/register/options",{method:"POST",body:{}})).j.error.code,"REAUTH_REQUIRED");
  assert.equal((await reauth(stu,phone,cred1)).status,200);
  cred2=await enrolPasskey(stu,laptop,"Laptop");
  const o=await stu.go("/id/passkeys/register/options",{method:"POST",body:{}}); assert.ok(o.j.value.excludeCredentials.length===2);
  const dup=phone.create(o.j.value,{credentialId:cred1}); assert.equal((await stu.go("/id/passkeys/register/verify",{method:"POST",body:{response:dup,name:"dup"}})).status,409);
  assert.equal((await stu.go(`/id/passkeys/${cred2}/rename`,{method:"POST",body:{name:"Work laptop"}})).status,200);
  assert.equal((await stu.go(`/id/passkeys/${cred2}/remove`,{method:"POST"})).status,200);
  assert.equal((await stu.go(`/id/passkeys/${cred1}/remove`,{method:"POST"})).status,409);   // the only passkey stays
  assert.equal((await passkeySignIn(agent(),laptop,cred2)).r.status,401)});                   // removed passkey no longer signs in
 await check("sessions: listed with the current one marked; sign out other devices",async()=>{
  const other=agent(); assert.equal((await passkeySignIn(other,phone,cred1)).r.status,200);
  const list=(await stu.go("/id/sessions")).j.value; assert.ok(list.length>=2); assert.equal(list.filter(s=>s.current).length,1);
  assert.ok((await stu.go("/id/sessions/revoke-others",{method:"POST"})).j.value.revoked>=1);
  assert.equal((await other.go("/auth/me")).status,401); assert.equal((await stu.go("/auth/me")).status,200)});
 await check("account enumeration: enrolment and recovery replies don't reveal whether an account exists",async()=>{
  const a=await agent().go("/id/enroll/student",{method:"POST",body:{email:STU}}), b=await agent().go("/id/enroll/student",{method:"POST",body:{email:"2024999990@student.example.edu"}});
  assert.deepEqual([a.status,a.j],[b.status,b.j]); await new Promise(r=>setTimeout(r,300)); assert.equal(mail.filter(m=>m.to==="2024999990@student.example.edu").length,0); const c=await agent().go("/id/recover",{method:"POST",body:{email:STU}}), d=await agent().go("/id/recover",{method:"POST",body:{email:"nobody@student.example.edu"}}); assert.deepEqual(c.j,d.j)});
 await check("student recovery: mailbox link signs in, ends every other session, keeps passkeys for review, notifies",async()=>{
  const other=agent(); await passkeySignIn(other,phone,cred1);
  await waitFor(async()=>!!linkFor(STU,/recover your account/i)); const t=linkFor(STU,/recover your account/i);
  const r=agent(); const done=await r.go("/id/verify/link",{method:"POST",body:{token:t}}); assert.equal(done.status,200); assert.equal(done.j.recovered,true);
  assert.equal((await other.go("/auth/me")).status,401); assert.equal((await r.go("/id/passkeys")).j.value.length,1);
  assert.equal((await r.go("/id/verify/link",{method:"POST",body:{token:t}})).status,401);   // single use
  // Lost device: the recovered session can enrol a replacement passkey and remove the lost one right away.
  const replacement=new SoftAuthenticator(WEB); const newCred=await enrolPasskey(r,replacement,"Replacement phone");
  assert.equal((await r.go(`/id/passkeys/${cred1}/remove`,{method:"POST"})).status,200);
  assert.equal((await passkeySignIn(agent(),phone,cred1)).r.status,401); assert.equal((await passkeySignIn(agent(),replacement,newCred)).r.status,200);
  phone.creds.delete(cred1); cred1=newCred; phone.creds.set(newCred,replacement.creds.get(newCred));
  await waitFor(async()=>mail.some(m=>m.to===STU&&/was recovered/i.test(m.subject)))});
 await check("existing password accounts keep working and can add a passkey (no forced migration)",async()=>{
  const l=agent(); assert.equal((await l.go("/auth/login",{method:"POST",body:{email:"2024000099@student.example.edu",password:"Legacy-Pass-1"}})).status,200);
  const c=await enrolPasskey(l,new SoftAuthenticator(WEB),"Old phone"); assert.ok(c);
  assert.ok((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE id='a-legacy'")).rows[0].password_hash.startsWith("scrypt:"))});

 // ---------------------------------------------------------------- staff and administrators
 const admKey=new SoftAuthenticator(WEB), adm2Key=new SoftAuthenticator(WEB);
 const setup=async(userId,email)=>{const t=crypto.randomBytes(32).toString("base64url");await pg.query(`INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at,user_id) VALUES ($1,$2,'id_passkey_setup',$3,now()+interval '30 minutes',$4)`,[`ev-${userId}`,email,sha(t),userId]);return t};
 const admin=agent(), admin2=agent(); let admCred, adm2Cred;
 await check("administrators are provisioned (no public route) and enrol a passkey from a single-use setup link",async()=>{
  assert.equal((await admin.go("/id/verify/link",{method:"POST",body:{token:await setup("adm","admin@example.edu")}})).status,200); admCred=await enrolPasskey(admin,admKey,"Admin key");
  assert.equal((await admin2.go("/id/verify/link",{method:"POST",body:{token:await setup("adm2","admin2@example.edu")}})).status,200); adm2Cred=await enrolPasskey(admin2,adm2Key,"Admin2 key")});
 // Staff can't apply by themselves while Mail2Go ID is in its student pilot (249d8fd). The later steps
 // (mailbox proof, approval, setup) still apply, so they start from a verification link issued directly.
 const count=async(sql,args=[])=>(await pg.query(sql,args)).rows[0].n;
 const staffLink=async(email,number)=>{const t=crypto.randomBytes(32).toString("base64url");await pg.query("INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at,staff_number) VALUES ($1,$2,'id_staff_application',$3,now()+interval '30 minutes',$4)",[crypto.randomUUID(),email,sha(t),number]);return t};
 const OFFICER="officer@example.edu"; let officerId, officer=agent(), offKey=new SoftAuthenticator(WEB), offCred;
 await check("staff application: work email + staff ID → pending only (no account, session or permission)",async()=>{
  assert.equal((await officer.go("/id/enroll/staff",{method:"POST",body:{email:"officer@gmail.com",staffNumber:"S1234"}})).status,400);
  assert.equal((await officer.go("/id/enroll/staff",{method:"POST",body:{email:"2024555555@student.example.edu",staffNumber:"S1234"}})).status,400);
  assert.equal((await officer.go("/id/enroll/staff",{method:"POST",body:{email:OFFICER,staffNumber:"S1234"}})).status,400);
  assert.equal(await count("SELECT count(*)::int n FROM email_verifications WHERE purpose='id_staff_application'"),0);
  assert.equal(await count("SELECT count(*)::int n FROM email_outbox WHERE recipient=$1",[OFFICER]),0);
  const r=await officer.go("/id/verify/staff",{method:"POST",body:{token:await staffLink(OFFICER,"S1234"),displayName:"Officer Om"}}); assert.equal(r.j.pending,true);
  officerId=(await pg.query("SELECT id FROM users WHERE email=$1",[OFFICER])).rows[0].id;
  assert.equal((await pg.query("SELECT (SELECT count(*) FROM legacy_auth_accounts WHERE subject_id=$1)+(SELECT count(*) FROM staff_profiles WHERE user_id=$1)+(SELECT count(*) FROM permission_grants WHERE user_id=$1) AS n",[officerId])).rows[0].n,"0");
  assert.equal(officer.token(),undefined);
  assert.equal((await pg.query("SELECT staff_number FROM staff_access_requests WHERE user_id=$1",[officerId])).rows[0].staff_number,"S1234")});
 await check("approval needs a recent passkey check; then a passkey-setup link goes to the applicant",async()=>{
  const req=(await admin.go("/admin/staff-requests")).j.value.find(x=>x.email===OFFICER);
  await pg.query("UPDATE legacy_auth_sessions SET reauth_at=now()-interval '1 hour' WHERE token_hash=$1",[sha(admin.token())]);
  const denied=await admin.go(`/admin/staff-requests/${req.id}/decision`,{method:"POST",body:{approve:true,centreId:"cc",role:"counter_staff",permissions:[]}}); assert.equal(denied.status,403); assert.equal(denied.j.error.code,"REAUTH_REQUIRED");
  assert.equal((await reauth(admin,admKey,admCred)).status,200);
  assert.equal((await admin.go(`/admin/staff-requests/${req.id}/decision`,{method:"POST",body:{approve:true,centreId:"cc",role:"counter_staff",permissions:[]}})).status,200);
  await waitFor(async()=>!!linkFor(OFFICER,/set up your passkey/i));
  assert.equal((await officer.go("/id/verify/link",{method:"POST",body:{token:linkFor(OFFICER,/set up your passkey/i)}})).status,200); offCred=await enrolPasskey(officer,offKey,"Officer phone");
  const fresh=agent(); assert.equal((await passkeySignIn(fresh,offKey,offCred)).r.j.role,"staff"); officer=fresh;
  assert.equal((await officer.go("/auth/session")).j.authorization.collectionCentreId,"cc")});
 await check("no privilege escalation: staff can't approve staff, decide recovery, or reach another centre",async()=>{
  assert.equal((await officer.go("/admin/staff-requests")).j.value.length,0);
  assert.equal((await officer.go("/id/admin/recovery-requests")).j.value.length,0);
  assert.equal((await officer.go("/admin/storage?centreId=ccb")).status,403)});
 await check("a rejected staff application gets no account",async()=>{
  const a=agent();
  await a.go("/id/verify/staff",{method:"POST",body:{token:await staffLink("rejectme@example.edu","S9999"),displayName:"Reject Me"}});
  const req=(await admin.go("/admin/staff-requests")).j.value.find(x=>x.email==="rejectme@example.edu");
  assert.equal((await admin.go(`/admin/staff-requests/${req.id}/decision`,{method:"POST",body:{approve:false}})).status,200);
  assert.equal((await pg.query("SELECT count(*)::int n FROM legacy_auth_accounts WHERE email='rejectme@example.edu'")).rows[0].n,0)});
 await check("staff recovery: email alone is never enough; self- and lesser-privileged approval refused",async()=>{
  assert.equal((await agent().go("/id/recover",{method:"POST",body:{email:"admin@example.edu"}})).status,200);
  await waitFor(async()=>mail.some(m=>m.to==="admin@example.edu"&&/recovery requested/i.test(m.subject)));
  assert.equal(linkFor("admin@example.edu",/recover your account/i),undefined);
  const req=(await admin2.go("/id/admin/recovery-requests")).j.value.find(x=>x.email==="admin@example.edu");
  await reauth(admin2,adm2Key,adm2Cred);
  const lesser=await admin2.go(`/id/admin/recovery-requests/${req.id}/decision`,{method:"POST",body:{approve:true}}); assert.equal(lesser.status,403);   // lacks admin.storage.manage
  assert.equal((await admin.go("/id/admin/recovery-requests")).j.value.length,0);                                                                     // can't even see own
  assert.ok((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='id.recovery_decision_refused'")).rows[0].n>=1)});
 await check("approved staff recovery: mailbox link required, all old passkeys and sessions revoked, fresh enrolment",async()=>{
  await agent().go("/id/recover",{method:"POST",body:{email:OFFICER}});
  const req=(await admin.go("/id/admin/recovery-requests")).j.value.find(x=>x.email===OFFICER);
  await reauth(admin,admKey,admCred); assert.equal((await admin.go(`/id/admin/recovery-requests/${req.id}/decision`,{method:"POST",body:{approve:true}})).status,200);
  await waitFor(async()=>!!linkFor(OFFICER,/recover your account/i));
  const r=agent(); assert.equal((await r.go("/id/verify/link",{method:"POST",body:{token:linkFor(OFFICER,/recover your account/i)}})).j.recovered,true);
  assert.equal((await officer.go("/auth/me")).status,401);
  assert.equal((await r.go("/id/passkeys")).j.value.length,0); assert.equal((await passkeySignIn(agent(),offKey,offCred)).r.status,401);
  const newCred=await enrolPasskey(r,new SoftAuthenticator(WEB),"New phone"); assert.ok(newCred)});
 await check("credential of another account can't be used for re-authentication",async()=>{
  const o=await admin2.go("/id/reauth/options",{method:"POST",body:{}});
  assert.equal((await admin2.go("/id/reauth/verify",{method:"POST",body:{response:admKey.get(o.j.value,admCred)}})).status,401)});
 await check("password sign-in sessions also record activity and end after the inactivity limit",async()=>{
  const l=agent(); assert.equal((await l.go("/auth/login",{method:"POST",body:{email:"2024000099@student.example.edu",password:"Legacy-Pass-1"}})).status,200);
  assert.ok((await pg.query("SELECT last_seen_at FROM legacy_auth_sessions WHERE token_hash=$1",[sha(l.token())])).rows[0].last_seen_at);
  assert.equal((await l.go("/auth/me")).status,200);
  await pg.query("UPDATE legacy_auth_sessions SET last_seen_at=now()-interval '25 hours' WHERE token_hash=$1",[sha(l.token())]);
  assert.equal((await l.go("/auth/me")).status,401)});
 await check("staff sessions end after the inactivity limit; disabled accounts can't sign in with a passkey",async()=>{
  await pg.query("UPDATE legacy_auth_sessions SET last_seen_at=now()-interval '2 hours' WHERE token_hash=$1",[sha(admin2.token())]);
  assert.equal((await admin2.go("/auth/me")).status,401);
  await pg.query("UPDATE legacy_auth_accounts SET disabled=true WHERE subject_id='adm2'");
  assert.equal((await passkeySignIn(agent(),adm2Key,adm2Cred)).r.status,401)});
 await check("no raw secrets in the database: tokens and challenges are hashed or single-use",async()=>{
  assert.equal((await pg.query("SELECT count(*)::int n FROM email_verifications WHERE length(token_hash)<>64")).rows[0].n,0);
  assert.equal((await pg.query("SELECT count(*)::int n FROM email_outbox WHERE status='sent' AND body LIKE '%token=%'")).rows[0].n,0)});
 for(const c of children)await stop(c); relay.closeAllConnections(); await new Promise(r=>relay.close(r)); await pg.end();
 console.log(`PostgreSQL Mail2Go ID integration passed (${passed} checks).`); process.exit(0);
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)});
NODE
