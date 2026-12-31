#!/usr/bin/env bash
# Verified open registration on PostgreSQL through the real API process and outbox worker:
# synthetic OIDC provider (Entra-style tid / preferred_username claims), mailbox-link registration,
# onboarding, staff access requests, approval, revocation and the admin bootstrap CLI.
# Disposable database, synthetic identities, local mail capture only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_registration_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{createServer}=require("node:http"),{spawn,execFileSync}=require("node:child_process"),crypto=require("node:crypto"),{Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`, port=5100+(process.pid%400), idpPort=port+1000, children=[];
const TENANT="11111111-2222-3333-4444-555555555555", CONSUMER="9188040d-6c67-4c5b-b112-36a304b66dad";
const start=(file,env,args=[])=>{const c=spawn(process.execPath,[file,...args],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(r=>{if(!c||c.exitCode!==null)return r();c.once("exit",r);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout")};
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};

// ---- synthetic OIDC provider (RS256, PKCE-checking); claims are chosen per sign-in
const issuer=`http://127.0.0.1:${idpPort}`, kp=crypto.generateKeyPairSync("rsa",{modulusLength:2048}), jwk={...kp.publicKey.export({format:"jwk"}),kid:"k1",alg:"RS256",use:"sig"};
let who={}; const codes=new Map(); let n=0;
const jwt=c=>{const e=o=>Buffer.from(JSON.stringify(o)).toString("base64url");const i=`${e({alg:"RS256",kid:"k1"})}.${e(c)}`;return `${i}.${crypto.sign("sha256",Buffer.from(i),kp.privateKey).toString("base64url")}`};
const idp=createServer((q,s)=>{const u=new URL(q.url,issuer);let raw="";q.on("data",c=>raw+=c);q.on("end",()=>{const j=(st,b)=>{s.writeHead(st,{"content-type":"application/json"});s.end(JSON.stringify(b))};
 if(u.pathname==="/.well-known/openid-configuration")return j(200,{issuer,authorization_endpoint:`${issuer}/authorize`,token_endpoint:`${issuer}/token`,jwks_uri:`${issuer}/jwks`});
 if(u.pathname==="/jwks")return j(200,{keys:[jwk]});
 if(u.pathname==="/authorize"){const code=`c${++n}`;codes.set(code,{ch:u.searchParams.get("code_challenge"),nonce:u.searchParams.get("nonce"),who:{...who}});s.writeHead(302,{location:`${u.searchParams.get("redirect_uri")}?code=${code}&state=${u.searchParams.get("state")}`});return s.end()}
 if(u.pathname==="/token"){const f=new URLSearchParams(raw),e=codes.get(f.get("code"));codes.delete(f.get("code"));if(!e||crypto.createHash("sha256").update(f.get("code_verifier")||"").digest("base64url")!==e.ch)return j(400,{error:"invalid_grant"});
  const now=Math.floor(Date.now()/1000);
  const isGoogle=f.get("client_id")==="mail2go-google-client"||e.who.isGoogle;
  const claims=isGoogle?{iss:e.who.iss||issuer,aud:e.who.aud||"mail2go-google-client",azp:e.who.azp||"mail2go-google-client",sub:e.who.sub,email:e.who.email||e.who.upn,email_verified:e.who.email_verified!==undefined?e.who.email_verified:true,hd:e.who.hd!==undefined?e.who.hd:"student.example.edu",name:e.who.name,nonce:e.who.nonce||e.nonce,iat:e.who.iat||now,exp:e.who.exp||now+300}:{iss:issuer,aud:"mail2go-client",sub:e.who.sub,tid:e.who.tid,preferred_username:e.who.upn,name:e.who.name,nonce:e.nonce,iat:now,exp:now+300};
  return j(200,{id_token:jwt(claims)})}
 j(404,{})})});

(async()=>{
 await new Promise(r=>idp.listen(idpPort,"127.0.0.1",r));
 const pg=new Pool({connectionString:url});
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','SYN','Synthetic University','example.edu'),('u2','OTH','Other University','other.edu');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A'),('cb','u','B','Campus B'),('cx','u2','X','Other Campus');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','none','configured'),('ccb','cb','CB','Centre B','none','configured'),('ccx','cx','CX','Centre X','none','configured');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','shared_shelf',10);`);
 const relayHits=[]; const relay=createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{relayHits.push(JSON.parse(b));s.writeHead(202);s.end()})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_PROXY_CODE_KEY:crypto.randomBytes(32).toString("base64"),UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:"http://web.test",UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:`http://127.0.0.1:${relay.address().port}`,
  UNIMAIL_OIDC_ENABLED:"true",UNIMAIL_OIDC_ISSUER:issuer,UNIMAIL_OIDC_CLIENT_ID:"mail2go-client",UNIMAIL_OIDC_CLIENT_SECRET:"synthetic-secret",UNIMAIL_OIDC_REDIRECT_URI:`http://127.0.0.1:${port}/api/auth/sso/callback`,UNIMAIL_OIDC_TENANT_ID:TENANT,
  UNIMAIL_GOOGLE_ENABLED:"true",UNIMAIL_GOOGLE_STUDENT_DOMAIN:"student.example.edu",UNIMAIL_GOOGLE_STAFF_DOMAIN:"example.edu",UNIMAIL_GOOGLE_ISSUER:issuer,UNIMAIL_GOOGLE_CLIENT_ID:"mail2go-google-client",UNIMAIL_GOOGLE_CLIENT_SECRET:"synthetic-google-secret",UNIMAIL_GOOGLE_REDIRECT_URI:`http://127.0.0.1:${port}/api/auth/google/callback`,UNIMAIL_GOOGLE_HD:"student.example.edu",
  UNIMAIL_STUDENT_EMAIL_PATTERN:"^([0-9]{10})@(student\\.example\\.edu|members\\.example\\.edu)$",UNIMAIL_STAFF_EMAIL_PATTERN:"@staff\\.example\\.edu$",UNIMAIL_REGISTRATION_UNIVERSITY_ID:"u",UNIMAIL_STUDENT_SSO_REGISTRATION:"true",UNIMAIL_STUDENT_MAILBOX_REGISTRATION:"true",UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50",
  // Every synthetic sign-in comes from 127.0.0.1; the production default (30 / 10 min) is exercised elsewhere.
  UNIMAIL_RATE_LIMITS:JSON.stringify({"sso.source":{limit:1000}})};
 // The idp mock does not answer the token exchange's client secret check; real Entra does.
 const api=start("backend/dist/backend/src/main.js",{...env,API_PORT:String(port)}); start("backend/dist/backend/src/postgres-worker.js",env);
 await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${port}/api/health`)).ok}catch{return false}});
 const B=`http://127.0.0.1:${port}/api`;
 const call=async(p,{method="GET",body,cookie,token,csrf}={})=>{const r=await fetch(B+p,{method,redirect:"manual",headers:{...(body?{"content-type":"application/json"}:{}),...(cookie?{cookie}:{}),...(csrf?{"x-csrf-token":csrf}:{}),...(token?{authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,j,r}};
 // Full browser-equivalent round trip: start → provider → callback. Returns the final redirect and session cookie.
 const sso=async(identity)=>{who=identity;const s=await fetch(`${B}/auth/sso/start?next=/student`,{redirect:"manual"});const a=await fetch(s.headers.get("location"),{redirect:"manual"});const cb=a.headers.get("location");const c=await fetch(cb,{redirect:"manual"});
  const cookie=c.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");return{location:decodeURIComponent(c.headers.get("location")||""),cookie,callback:cb}};
 const googleSso=async(identity)=>{who={isGoogle:true,...identity};const s=await fetch(`${B}/auth/google/start?next=/student`,{redirect:"manual"});const a=await fetch(s.headers.get("location"),{redirect:"manual"});const cb=a.headers.get("location");const c=await fetch(cb,{redirect:"manual"});
  const cookie=c.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");return{location:decodeURIComponent(c.headers.get("location")||""),cookie,callback:cb}};
 const mails=to=>relayHits.filter(m=>m.to===to);
 const tokenIn=t=>decodeURIComponent(/token=([^\s]+)/.exec(t)[1]);

 let student;
 await check("new student signs in with the institutional account; account created from the verified address",async()=>{
  const r=await sso({sub:"sub-stu-1",tid:TENANT,upn:"2024000001@members.example.edu",name:"Aina Student"});
  assert.match(r.location,/\/login\/sso#next=\/student\/onboarding$/); assert.match(r.cookie,/unimail_session=/); student=r.cookie;
  const row=(await pg.query("SELECT sp.student_number,sp.identity_source,sp.onboarded_at,u.display_name FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.email='2024000001@members.example.edu'")).rows[0];
  assert.deepEqual([row.student_number,row.identity_source,row.onboarded_at,row.display_name],["2024000001","entra_oidc",null,"Aina Student"]);
  assert.equal((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE email='2024000001@members.example.edu'")).rows[0].password_hash,"!sso-only")});
 await check("onboarding is required before any parcel data, and the student number is not editable",async()=>{
  const me=await call("/auth/me",{cookie:student}); assert.equal(me.j.role,"student"); assert.equal(me.j.onboarding,true);
  assert.equal((await call("/student/parcels",{cookie:student})).status,401);
  const ob=await call("/student/onboarding",{cookie:student}); assert.equal(ob.j.value.studentNumber,"2024000001"); assert.deepEqual(ob.j.value.campuses.map(c=>c.id).sort(),["c","cb"]);
  const csrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(student)[1]);
  const save=(body,h={"x-csrf-token":csrf})=>fetch(`${B}/student/onboarding`,{method:"POST",headers:{"content-type":"application/json",cookie:student,...h},body:JSON.stringify(body)});
  assert.equal((await save({displayName:"Aina",campusId:"c"},{})).status,403);           // CSRF
  assert.equal((await save({displayName:"Aina",campusId:"cx"})).status,400);             // other university's campus
  assert.equal((await save({displayName:"Aina Binti Ali",campusId:"c",studentNumber:"9999999999"})).status,200);
  assert.equal((await pg.query("SELECT student_number FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE u.email='2024000001@members.example.edu'")).rows[0].student_number,"2024000001");
  assert.equal((await call("/auth/me",{cookie:student})).j.onboarding,false); assert.equal((await call("/student/parcels",{cookie:student})).status,200);
  assert.equal((await pg.query("SELECT status FROM eligibility_records")).rows[0].status,"identity_verified_enrolment_unverified")});
 await check("signing in again reuses the same account (no duplicates)",async()=>{
  const r=await sso({sub:"sub-stu-1",tid:TENANT,upn:"2024000001@members.example.edu"}); assert.match(r.location,/next=%2Fstudent|next=\/student$/);
  assert.equal((await pg.query("SELECT count(*)::int n FROM users WHERE email LIKE '2024000001%'")).rows[0].n,1);
  assert.equal((await pg.query("SELECT count(*)::int n FROM identity_provider_accounts")).rows[0].n,1)});
 await check("personal Microsoft accounts and other tenants are refused; nothing is created",async()=>{
  for(const t of [CONSUMER,"99999999-0000-0000-0000-000000000000",undefined]){const r=await sso({sub:`sub-x-${t}`,tid:t,upn:"2024000009@members.example.edu"});assert.match(r.location,/\/login\?error=/);assert.equal(r.cookie,"")}
  assert.equal((await pg.query("SELECT count(*)::int n FROM users WHERE email='2024000009@members.example.edu'")).rows[0].n,0)});
 await check("a different directory subject cannot take over an existing address",async()=>{
  const r=await sso({sub:"sub-attacker",tid:TENANT,upn:"2024000001@members.example.edu"}); assert.match(r.location,/error=/); assert.equal(r.cookie,"");
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='auth.identity_link_refused'")).rows[0].n,1)});
 await check("addresses outside the student and staff rules are not eligible",async()=>{
  const r=await sso({sub:"sub-gen",tid:TENANT,upn:"someone@example.edu"}); assert.match(decodeURIComponent(r.location),/isn't eligible/)});
 await check("state is single-use: replaying a callback fails",async()=>{
  const r=await sso({sub:"sub-stu-1",tid:TENANT,upn:"2024000001@members.example.edu"}); const again=await fetch(r.callback,{redirect:"manual"}); assert.match(decodeURIComponent(again.headers.get("location")),/expired or was already used/)});

 // ---- Google Workspace student authentication checks
 let googleStudent;
 await check("Google Workspace: university student signs in with official account; account created and student ID extracted",async()=>{
  const r=await googleSso({sub:"google-sub-stu-1",email:"2024123456@student.example.edu",hd:"student.example.edu",email_verified:true,name:"Aina Google"});
  assert.match(r.location,/\/login\/sso#next=\/student\/onboarding$/);
  assert.match(r.cookie,/unimail_session=/);
  googleStudent=r.cookie;
  const row=(await pg.query("SELECT sp.student_number,sp.identity_source,sp.onboarded_at,u.display_name FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.email='2024123456@student.example.edu'")).rows[0];
  assert.deepEqual([row.student_number,row.identity_source,row.onboarded_at,row.display_name],["2024123456","google_workspace",null,"Aina Google"]);
  assert.equal((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE email='2024123456@student.example.edu'")).rows[0].password_hash,"!sso-only")});

 await check("Google Workspace: onboarding assigns campus, immutable student number, enables parcel access",async()=>{
  const me=await call("/auth/me",{cookie:googleStudent});
  assert.equal(me.j.role,"student");
  assert.equal(me.j.onboarding,true);
  const ob=await call("/student/onboarding",{cookie:googleStudent});
  assert.equal(ob.j.value.studentNumber,"2024123456");
  const csrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(googleStudent)[1]);
  const save=(body)=>fetch(`${B}/student/onboarding`,{method:"POST",headers:{"content-type":"application/json",cookie:googleStudent,"x-csrf-token":csrf},body:JSON.stringify(body)});
  assert.equal((await save({displayName:"Aina Binti Ali",campusId:"c"})).status,200);
  assert.equal((await call("/auth/me",{cookie:googleStudent})).j.onboarding,false);
  assert.equal((await call("/student/parcels",{cookie:googleStudent})).status,200);
  assert.equal((await pg.query("SELECT source,status FROM eligibility_records WHERE student_user_id=(SELECT id FROM users WHERE email='2024123456@student.example.edu')")).rows[0].source,"google_workspace")});

 await check("Google Workspace: signing in again reuses same account without duplicates",async()=>{
  const r=await googleSso({sub:"google-sub-stu-1",email:"2024123456@student.example.edu",hd:"student.example.edu",email_verified:true});
  assert.match(r.location,/next=%2Fstudent|next=\/student$/);
  assert.equal((await pg.query("SELECT count(*)::int n FROM users WHERE email='2024123456@student.example.edu'")).rows[0].n,1);
  assert.equal((await pg.query("SELECT count(*)::int n FROM identity_provider_accounts WHERE subject='google-sub-stu-1'")).rows[0].n,1)});

 await check("Google Workspace security: personal Google accounts (missing hd) and non-matching hd are refused",async()=>{
  const personal=await googleSso({sub:"google-personal",email:"personal@gmail.com",hd:"",email_verified:true});
  assert.match(personal.location,/\/login\?error=/);
  assert.equal(personal.cookie,"");
  const wrongHd=await googleSso({sub:"google-other-uni",email:"student@other.edu.my",hd:"other.edu.my",email_verified:true});
  assert.match(wrongHd.location,/\/login\?error=/);
  assert.equal(wrongHd.cookie,"");
  assert.equal((await pg.query("SELECT count(*)::int n FROM users WHERE email='student@other.edu.my'")).rows[0].n,0)});

 await check("Google Workspace security: unverified email or invalid student pattern is refused",async()=>{
  const unverified=await googleSso({sub:"google-unverified",email:"2024999999@student.example.edu",hd:"student.example.edu",email_verified:false});
  assert.match(unverified.location,/\/login\?error=/);
  assert.equal(unverified.cookie,"");
  const badPattern=await googleSso({sub:"google-staff-domain",email:"staffmember@student.example.edu",hd:"student.example.edu",email_verified:true});
  assert.match(badPattern.location,/\/login\?error=/);
  assert.equal(badPattern.cookie,"");});

 await check("Cross-provider security: matching email alone NEVER merges accounts across providers",async()=>{
  const existingUid="usr_other_idp_stu";
  await pg.query(`INSERT INTO users (id,email,display_name,status) VALUES ('${existingUid}','2024777777@student.example.edu','Other IDP Student','active');
    INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ('acct_other','2024777777@student.example.edu','!sso-only','student','${existingUid}',false);
    INSERT INTO student_profiles (user_id,student_number,current_status,identity_source) VALUES ('${existingUid}','2024777777','identity_verified','entra_oidc');
    INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email,last_login_at) VALUES ('idp_other','${existingUid}','https://sts.windows.net/other','entra-sub-777','2024777777@student.example.edu',now());`);
  const takeoverAttempt=await googleSso({sub:"google-sub-takeover-attempt",email:"2024777777@student.example.edu",hd:"student.example.edu",email_verified:true});
  // Never linked automatically across providers: no session, no new identity link; the account's own
  // mailbox gets a confirmation link (exercised end to end in postgres-google-auth-http-test.sh).
  assert.match(takeoverAttempt.location,/\/login\?notice=google_link_sent/);
  assert.equal(takeoverAttempt.cookie,"");
  assert.deepEqual((await pg.query("SELECT subject FROM identity_provider_accounts WHERE user_id=$1",[existingUid])).rows.map(r=>r.subject),["entra-sub-777"]);
  assert.equal((await pg.query("SELECT count(*)::int n FROM identity_provider_accounts WHERE subject='google-sub-takeover-attempt'")).rows[0].n,0);
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='auth.google_link_requested' AND entity_id=$1",[existingUid])).rows[0].n,1)});

 await check("Secure migration/linking CLI procedure preserves existing parcels and links Google identity",async()=>{
  const existingStu="usr_parcel_preserve_stu";
  await pg.query(`INSERT INTO users (id,email,display_name,status) VALUES ('${existingStu}','2024888888@student.example.edu','Existing Student','active');
    INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ('acct_legacy_p','2024888888@student.example.edu','!unactivated','student','${existingStu}',false);
    INSERT INTO student_profiles (user_id,student_number,current_status,identity_source,campus_id,onboarded_at) VALUES ('${existingStu}','2024888888','identity_verified','provisioned','c',now());
    INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('${existingStu}','c',now());
    INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,updated_at) VALUES ('par_mig_1','TRACK-MIG-1','Pos Laju','M','${existingStu}','cc','Existing Student','received',now(),now());`);
  const runMigration=a=>execFileSync(process.execPath,["backend/dist/backend/src/postgres/link-google-identity.js",...a],{env:{...process.env,...env},encoding:"utf8"});
  const output=runMigration(["--email","2024888888@student.example.edu","--subject","google-sub-migrated-888","--issuer",issuer]);
  assert.match(output,/Successfully linked student 2024888888/);
  assert.match(output,/Preserved 1 existing parcel record/);
  const r=await googleSso({sub:"google-sub-migrated-888",email:"2024888888@student.example.edu",hd:"student.example.edu",email_verified:true});
  assert.ok(r.cookie);
  const list=await call("/student/parcels",{cookie:r.cookie});
  assert.equal(list.status,200);
  assert.equal(list.j.length,1);
  assert.equal(list.j[0].trackingNumber,"TRACK-MIG-1");
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='auth.google_identity_linked'")).rows[0].n,1)});

 await check("Google config endpoint reflects availability and hosted domain",async()=>{
  const conf=await call("/auth/google/config");
  assert.equal(conf.status,200);
  assert.equal(conf.j.enabled,true);
  // Both approved domains (students and staff) are enforced server-side; the config exposes no domain list.
  assert.deepEqual(Object.keys(conf.j).sort(),["enabled","label"])});

 // ---- bootstrap administrator (CLI), then staff onboarding
 await check("admin bootstrap CLI creates exactly one administrator and refuses a second run",async()=>{
  const run=a=>execFileSync(process.execPath,["backend/dist/backend/src/postgres/bootstrap-admin.js",...a],{env:{...process.env,...env},encoding:"utf8"});
  assert.match(run(["--email","boss@staff.example.edu","--name","Centre Admin","--centre","cc","--sso"]),/created/);
  assert.throws(()=>run(["--email","boss2@staff.example.edu","--name","Second","--centre","cc","--sso"]),/already exists/);
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='admin.bootstrap'")).rows[0].n,1)});
 let admin; await check("bootstrapped administrator signs in with the institutional account",async()=>{const r=await sso({sub:"sub-boss",tid:TENANT,upn:"boss@staff.example.edu"});assert.match(r.location,/login\/sso/);admin=r.cookie});
 const adminPost=(p,body)=>fetch(B+p,{method:"POST",headers:{"content-type":"application/json",cookie:admin,"x-csrf-token":decodeURIComponent(/unimail_csrf=([^;]+)/.exec(admin)[1])},body:JSON.stringify(body)});
 let reqId;
 await check("staff identity only requests access: no session, no profile, no grants",async()=>{
  const r=await sso({sub:"sub-officer",tid:TENANT,upn:"officer@staff.example.edu",name:"Officer Om"}); assert.match(r.location,/notice=access_requested/); assert.equal(r.cookie,"");
  const again=await sso({sub:"sub-officer",tid:TENANT,upn:"officer@staff.example.edu"}); assert.match(again.location,/notice=access_requested/);
  const u=(await pg.query("SELECT id FROM users WHERE email='officer@staff.example.edu'")).rows[0];
  assert.equal((await pg.query("SELECT count(*)::int n FROM staff_profiles WHERE user_id=$1",[u.id])).rows[0].n,0); assert.equal((await pg.query("SELECT count(*)::int n FROM permission_grants WHERE user_id=$1",[u.id])).rows[0].n,0);
  const list=await call("/admin/staff-requests",{cookie:admin}); assert.equal(list.j.value.length,1); reqId=list.j.value[0].id;
  assert.equal((await call("/admin/staff-requests",{cookie:student})).status,403)});
 await check("approval cannot escalate beyond the approver's own scope",async()=>{
  assert.equal((await adminPost(`/admin/staff-requests/${reqId}/decision`,{approve:true,centreId:"ccb",role:"counter_staff",permissions:[]})).status,403);   // other campus
  assert.equal((await adminPost(`/admin/staff-requests/${reqId}/decision`,{approve:true,centreId:"cc",role:"counter_staff",permissions:["admin.export"]})).status,400);
  assert.equal((await adminPost(`/admin/staff-requests/${reqId}/decision`,{approve:true,centreId:"cc",role:"admin",permissions:[]})).status,400)});
 let officer, officerId;
 await check("approved staff signs in with centre-scoped access only",async()=>{
  assert.equal((await adminPost(`/admin/staff-requests/${reqId}/decision`,{approve:true,centreId:"cc",role:"counter_staff",permissions:["audit.view"]})).status,200);
  const r=await sso({sub:"sub-officer",tid:TENANT,upn:"officer@staff.example.edu"}); officer=r.cookie; assert.ok(officer);
  const s=await call("/auth/session",{cookie:officer}); assert.equal(s.j.authorization.collectionCentreId,"cc"); officerId=s.j.identity.userId;
  assert.equal((await call("/admin/staff-requests",{cookie:officer})).j.value.length,0);
  assert.equal((await call("/admin/storage?centreId=cc",{cookie:officer})).status,403);
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='staff.access_approved'")).rows[0].n,1)});
 await check("staff can register a parcel for the self-registered student; the student sees only their own",async()=>{
  const csrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(officer)[1]); const stuId=(await pg.query("SELECT id FROM users WHERE email='2024000001@members.example.edu'")).rows[0].id;
  const reg=await fetch(`${B}/staff/parcels`,{method:"POST",headers:{"content-type":"application/json",cookie:officer,"x-csrf-token":csrf},body:JSON.stringify({trackingNumber:"REG-1",courier:"Synthetic",sizeClass:"M",labelName:"Aina",studentId:stuId,recipientEvidence:{method:"university_email_on_label",labelIdentifier:"2024000001@members.example.edu"}})});
  assert.ok(reg.ok,await reg.text()); const list=await call("/student/parcels",{cookie:student}); assert.equal(list.j.length,1); assert.equal(list.j[0].trackingNumber,"REG-1")});
 await check("Nest PostgreSQL import and paged history routes are centre-scoped",async()=>{
  const csrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(officer)[1]);
  const preview=await call("/staff/parcels/import/preview",{method:"POST",cookie:officer,csrf,body:{csv:"tracking_number,courier,size,student_id,name\nIMP-000001,Pos Laju,S,2024000001,Aina Student"}});
  assert.equal(preview.status,200,JSON.stringify(preview.j)); assert.equal(preview.j.value.summary.imported,1);
  const committed=await call("/staff/parcels/import",{method:"POST",cookie:officer,csrf,body:{csv:"tracking_number,courier,size,student_id,name\nIMP-000001,Pos Laju,S,2024000001,Aina Student"}});
  assert.equal(committed.status,200,JSON.stringify(committed.j)); assert.equal(committed.j.value.report.summary.imported,1);
  const activity=await call("/staff/activity?page=1&pageSize=10",{cookie:officer}); assert.equal(activity.status,200); assert.ok(Array.isArray(activity.j.items));
  const parcel=(await pg.query("SELECT id FROM parcels WHERE tracking_number='REG-1'")).rows[0].id;
  const storage=await call(`/staff/parcels/${parcel}/storage`,{method:"POST",cookie:officer,csrf,body:{locationId:"loc"}}); assert.equal(storage.status,200,JSON.stringify(storage.j));
  const processing=await call(`/staff/parcels/${parcel}/processing`,{method:"POST",cookie:officer,csrf}); assert.equal(processing.status,200,JSON.stringify(processing.j));
  const ready=await call(`/staff/parcels/${parcel}/ready`,{method:"POST",cookie:officer,csrf,body:{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true}}); assert.equal(ready.status,200,JSON.stringify(ready.j));
  const studentCsrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(student)[1]); const expiry=new Date(Date.now()+86400000).toISOString(); const request=await call("/student/proxy-requests",{method:"POST",cookie:student,csrf:studentCsrf,body:{parcelId:parcel,proxyName:"Proxy Person",identityDetails:"Synthetic ID",expiresAt:expiry}}); assert.equal(request.status,201,JSON.stringify(request.j));
  const requestId=request.j.value.request.id; const reviewed=await call(`/staff/proxy-requests/${requestId}/review`,{method:"POST",cookie:officer,csrf,body:{status:"approved"}}); assert.equal(reviewed.status,200,JSON.stringify(reviewed.j));
  const studentRequests=await call("/student/proxy-requests",{cookie:student}); assert.equal(studentRequests.status,200); assert.equal(studentRequests.j[0].status,"approved"); assert.match(studentRequests.j[0].authorizationCode,/^[A-F0-9]{16}$/);
 });
 await check("revocation is immediate: session dies and institutional sign-in is refused",async()=>{
  assert.equal((await adminPost(`/admin/staff/${officerId}/revoke`,{reason:"left the centre"})).status,200);
  assert.equal((await call("/auth/session",{cookie:officer})).status,401);
  const r=await sso({sub:"sub-officer",tid:TENANT,upn:"officer@staff.example.edu"}); assert.match(decodeURIComponent(r.location),/deactivated/); assert.equal(r.cookie,"")});

 // ---- Phase 1 security regressions
 const stuAcct=async()=>(await pg.query("SELECT id,subject_id FROM legacy_auth_accounts WHERE email='2024000001@members.example.edu'")).rows[0];
 await check("administrator cannot issue a password activation link to an SSO-only account",async()=>{
  const a=await stuAcct(); const before=(await pg.query("SELECT count(*)::int n FROM email_outbox")).rows[0].n;
  const r=await adminPost(`/admin/accounts/${a.id}/activation`,{}); assert.equal(r.status,409,await r.text());
  assert.equal((await pg.query("SELECT count(*)::int n FROM email_outbox")).rows[0].n,before);
  assert.equal((await pg.query("SELECT count(*)::int n FROM postgres_password_reset_tokens WHERE account_id=$1",[a.id])).rows[0].n,0);
  assert.equal((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE id=$1",[a.id])).rows[0].password_hash,"!sso-only");
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='auth.activation_denied'")).rows[0].n,1)});
 await check("a link issued before an account became SSO-only is refused generically and every outstanding link is burned",async()=>{
  const a=await stuAcct(); const raw=["stale-link-token-aaaaaaaaaaaaaaaaaaaa","stale-link-token-bbbbbbbbbbbbbbbbbbbb"];
  for(const t of raw) await pg.query("INSERT INTO postgres_password_reset_tokens (id,account_id,token_hash,expires_at) VALUES ($1,$2,$3,now()+interval '30 minutes')",[`t-${t.slice(-4)}`,a.id,crypto.createHash("sha256").update(t).digest("hex")]);
  const r=await call("/auth/password-reset/confirm",{method:"POST",body:{token:raw[0],password:"Takeover-Pass-1"}});
  assert.equal(r.status,401); assert.match(r.j.error.message,/invalid or has expired/);
  assert.equal((await pg.query("SELECT count(*)::int n FROM postgres_password_reset_tokens WHERE account_id=$1 AND used_at IS NULL",[a.id])).rows[0].n,0);
  assert.equal((await call("/auth/password-reset/confirm",{method:"POST",body:{token:raw[1],password:"Takeover-Pass-1"}})).status,401);
  assert.equal((await pg.query("SELECT password_hash FROM legacy_auth_accounts WHERE id=$1",[a.id])).rows[0].password_hash,"!sso-only");
  assert.equal((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='auth.password_link_denied'")).rows[0].n,1)});
 await check("a staff request cannot be approved into another university's centre, nor by its own requester",async()=>{
  // The bootstrapped admin also administers a centre of the other university.
  const boss=(await pg.query("SELECT id FROM users WHERE email='boss@staff.example.edu'")).rows[0].id;
  await pg.query("INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ('g-x','"+boss+"','admin.staff.manage','campus','cx','synthetic','test')");
  const r=await sso({sub:"sub-crossover",tid:TENANT,upn:"crossover@staff.example.edu"}); assert.match(r.location,/access_requested/);
  const req=(await call("/admin/staff-requests",{cookie:admin})).j.value.find(x=>x.email==="crossover@staff.example.edu");
  const x=await adminPost(`/admin/staff-requests/${req.id}/decision`,{approve:true,centreId:"ccx",role:"counter_staff",permissions:[]});
  assert.equal(x.status,403); assert.match((await x.json()).error.message,/different university/);
  assert.equal((await pg.query("SELECT count(*)::int n FROM staff_profiles sp JOIN users u ON u.id=sp.user_id WHERE u.email='crossover@staff.example.edu'")).rows[0].n,0);
  await pg.query("INSERT INTO staff_access_requests (id,user_id,university_id,status) VALUES ('self-req','"+boss+"','u','pending')");
  assert.equal((await adminPost("/admin/staff-requests/self-req/decision",{approve:true,centreId:"cc",role:"supervisor",permissions:[]})).status,403);
  await pg.query("DELETE FROM staff_access_requests WHERE id='self-req'")});
 await check("suspending a user ends their existing sessions",async()=>{
  const r=await sso({sub:"sub-stu-1",tid:TENANT,upn:"2024000001@members.example.edu"}); assert.equal((await call("/auth/me",{cookie:r.cookie})).status,200);
  await pg.query("UPDATE users SET status='suspended' WHERE email='2024000001@members.example.edu'");
  assert.equal((await call("/auth/me",{cookie:r.cookie})).status,401);
  await pg.query("UPDATE users SET status='active' WHERE email='2024000001@members.example.edu'")});

 // ---- mailbox-link registration
 await check("mailbox registration: format checked, generic reply, link delivered by the worker",async()=>{
  assert.equal((await call("/auth/register/student",{method:"POST",body:{email:"me@gmail.com"}})).status,400);
  const ok=await call("/auth/register/student",{method:"POST",body:{email:"2024000002@members.example.edu"}}); assert.equal(ok.status,200);
  const dup=await call("/auth/register/student",{method:"POST",body:{email:"2024000001@members.example.edu"}}); assert.deepEqual(dup.j,ok.j);   // existing address: same reply
  const hint=()=>mails("2024000001@members.example.edu").filter(m=>/How to sign in/.test(m.subject));
  await waitFor(async()=>mails("2024000002@members.example.edu").length===1&&hint().length===1);
  assert.match(mails("2024000002@members.example.edu")[0].subject,/Confirm your student email/); assert.ok(!/token=/.test(hint()[0].text))});
 await check("verification link: weak password keeps it usable; completion is single-use; then password sign-in works",async()=>{
  const t=tokenIn(mails("2024000002@members.example.edu")[0].text);
  const pre=await call(`/auth/register/verify?token=${encodeURIComponent(t)}`); assert.equal(pre.j.value.studentNumber,"2024000002");
  assert.equal((await call("/auth/register/complete",{method:"POST",body:{token:t,password:"2024000002",displayName:"Bala",campusId:"c"}})).status,400);
  assert.equal((await call("/auth/register/complete",{method:"POST",body:{token:t,password:"Bala-Mail2Go-1",displayName:"Bala",campusId:"c"}})).status,201);
  assert.equal((await call("/auth/register/complete",{method:"POST",body:{token:t,password:"Again-Pass-2",displayName:"Bala",campusId:"c"}})).status,401);
  const l=await call("/auth/login",{method:"POST",body:{email:"2024000002@members.example.edu",password:"Bala-Mail2Go-1"}}); assert.equal(l.status,200,JSON.stringify({response:l.j,account:(await pg.query("SELECT la.password_hash,la.disabled,la.role,la.subject_id,u.status,sp.user_id FROM legacy_auth_accounts la JOIN users u ON u.id=la.subject_id LEFT JOIN student_profiles sp ON sp.user_id=u.id WHERE la.email='2024000002@members.example.edu'")).rows[0]}));
  const own=await call("/student/parcels",{token:l.j.token}); assert.equal(own.status,200,JSON.stringify(own.j));
  assert.equal((await pg.query("SELECT identity_source FROM student_profiles WHERE student_number='2024000002'")).rows[0].identity_source,"mailbox_verification")});
 await check("mailbox-registered student later using SSO links to the same account",async()=>{
  const r=await sso({sub:"sub-stu-2",tid:TENANT,upn:"2024000002@members.example.edu"}); assert.ok(r.cookie);
  assert.equal((await pg.query("SELECT count(*)::int n FROM users WHERE email='2024000002@members.example.edu'")).rows[0].n,1)});
 await check("delivered verification links are scrubbed from the outbox",async()=>{
  await waitFor(async()=>(await pg.query("SELECT count(*)::int n FROM email_outbox WHERE status='pending'")).rows[0].n===0);
  assert.equal((await pg.query("SELECT count(*)::int n FROM email_outbox WHERE body LIKE '%token=%'")).rows[0].n,0)});
 await check("registration requests are throttled per address without changing the reply",async()=>{
  const replies=[];for(let i=0;i<5;i++)replies.push((await call("/auth/register/student",{method:"POST",body:{email:"2024000003@members.example.edu"}})).status);
  assert.deepEqual(replies,[200,200,200,200,200]); assert.equal((await pg.query("SELECT count(*)::int n FROM email_verifications WHERE email='2024000003@members.example.edu'")).rows[0].n,3)});

 for(const c of children)await stop(c); await new Promise(r=>idp.close(r)); await new Promise(r=>relay.close(r)); await pg.end();
 console.log(`PostgreSQL verified-registration HTTP integration passed (${passed} checks).`);
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)});
NODE
