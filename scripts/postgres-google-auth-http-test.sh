#!/usr/bin/env bash
# Google Workspace sign-in on PostgreSQL through the real API and outbox worker, with a synthetic
# Google-style OIDC provider (RS256, PKCE-checking; hd / email / email_verified claims).
# Students (student.example.edu) and staff (example.edu); disposable database, synthetic identities.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_google_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{createServer}=require("node:http"),{spawn,execFileSync}=require("node:child_process"),crypto=require("node:crypto"),{Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`, port=6500+(process.pid%300), idpPort=port+1000, children=[];
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(r=>{if(!c||c.exitCode!==null||c.signalCode!==null)return r();c.once("exit",r);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout")};
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
const hash=p=>`scrypt:s4lt:${crypto.scryptSync(p,"s4lt",64).toString("hex")}`;

// ---- synthetic Google-style provider
const issuer=`http://127.0.0.1:${idpPort}`, kp=crypto.generateKeyPairSync("rsa",{modulusLength:2048}), jwk={...kp.publicKey.export({format:"jwk"}),kid:"g1",alg:"RS256",use:"sig"};
let who={}; const codes=new Map(); let n=0;
const jwt=c=>{const e=o=>Buffer.from(JSON.stringify(o)).toString("base64url");const i=`${e({alg:"RS256",kid:"g1"})}.${e(c)}`;return `${i}.${crypto.sign("sha256",Buffer.from(i),kp.privateKey).toString("base64url")}`};
const idp=createServer((q,s)=>{const u=new URL(q.url,issuer);let raw="";q.on("data",c=>raw+=c);q.on("end",()=>{const j=(st,b)=>{s.writeHead(st,{"content-type":"application/json"});s.end(JSON.stringify(b))};
 if(u.pathname==="/.well-known/openid-configuration")return j(200,{issuer,authorization_endpoint:`${issuer}/o/oauth2/v2/auth`,token_endpoint:`${issuer}/token`,jwks_uri:`${issuer}/certs`});
 if(u.pathname==="/certs")return j(200,{keys:[jwk]});
 if(u.pathname==="/o/oauth2/v2/auth"){const code=`c${++n}`;codes.set(code,{ch:u.searchParams.get("code_challenge"),nonce:u.searchParams.get("nonce"),who:{...who}});s.writeHead(302,{location:`${u.searchParams.get("redirect_uri")}?code=${code}&state=${u.searchParams.get("state")}`});return s.end()}
 if(u.pathname==="/token"){const f=new URLSearchParams(raw),e=codes.get(f.get("code"));codes.delete(f.get("code"));
  if(!e||f.get("client_secret")!=="google-secret"||crypto.createHash("sha256").update(f.get("code_verifier")||"").digest("base64url")!==e.ch)return j(400,{error:"invalid_grant"});
  const now=Math.floor(Date.now()/1000);const c={iss:issuer,aud:"google-client.apps",sub:e.who.sub,email:e.who.email,email_verified:e.who.verified??true,name:e.who.name,nonce:e.nonce,iat:now,exp:now+300};if(e.who.hd)c.hd=e.who.hd;
  return j(200,{id_token:jwt(c)})}
 j(404,{})})});

(async()=>{
 await new Promise(r=>idp.listen(idpPort,"127.0.0.1",r));
 const pg=new Pool({connectionString:url});
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','example.edu');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A'),('cb','u','B','Campus B');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','9–5'),('ccb','cb','CB','Centre B','Block B','9–5');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','shared_shelf',50);
  INSERT INTO users (id,email,display_name,status) VALUES ('old','2024000050@student.example.edu','Existing Student','active'),('ms','2024000060@student.example.edu','Microsoft Student','active');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id,onboarded_at) VALUES ('old','2024000050','active','c',now()),('ms','2024000060','active','c',now());
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('old','c',now()),('ms','c',now());
  INSERT INTO identity_provider_accounts (id,user_id,issuer,subject,email) VALUES ('ipa-ms','ms','https://login.microsoftonline.com/tenant/v2.0','entra-ms','2024000060@student.example.edu');
  INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,updated_at) VALUES ('p-old','EXISTING-PARCEL','X','M','old','cc','Old','received',now(),now());`);
 await pg.query(`INSERT INTO legacy_auth_accounts VALUES ('a-old','2024000050@student.example.edu',$1,'student','old',false),('a-ms','2024000060@student.example.edu','!sso-only','student','ms',false)`,[hash("Existing-Pass-1")]);
 const mail=[]; const relay=createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{mail.push(JSON.parse(b));s.writeHead(202);s.end()})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:"http://web.test",UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:`http://127.0.0.1:${relay.address().port}`,UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50",
  UNIMAIL_GOOGLE_CLIENT_ID:"google-client.apps",UNIMAIL_GOOGLE_CLIENT_SECRET:"google-secret",UNIMAIL_GOOGLE_REDIRECT_URI:`http://127.0.0.1:${port}/api/auth/google/callback`,UNIMAIL_GOOGLE_ISSUER:issuer,UNIMAIL_REGISTRATION_UNIVERSITY_ID:"u",
  // Microsoft stays configured but must be hidden while Google is enabled.
  UNIMAIL_OIDC_ENABLED:"true",UNIMAIL_OIDC_ISSUER:"http://127.0.0.1:1",UNIMAIL_OIDC_CLIENT_ID:"x",UNIMAIL_OIDC_CLIENT_SECRET:"x",UNIMAIL_OIDC_REDIRECT_URI:"http://127.0.0.1:1/cb",UNIMAIL_RATE_LIMITS:JSON.stringify({"sso.source":{limit:1000}})};
 const B=`http://127.0.0.1:${port}/api`, health=async p=>{try{return(await fetch(`http://127.0.0.1:${p}/api/health`)).ok}catch{return false}};

 await check("Google stays off when credentials exist but UNIMAIL_GOOGLE_ENABLED is not set",async()=>{
  const off=start("backend/dist/backend/src/main.js",{...env,API_PORT:String(port+1)}); await waitFor(()=>health(port+1));
  assert.equal((await (await fetch(`http://127.0.0.1:${port+1}/api/auth/google/config`)).json()).enabled,false);
  const r=await fetch(`http://127.0.0.1:${port+1}/api/auth/google/start`,{redirect:"manual"}); assert.match(decodeURIComponent(r.headers.get("location")),/isn't available/); await stop(off)});
 start("backend/dist/backend/src/main.js",{...env,UNIMAIL_GOOGLE_ENABLED:"true",UNIMAIL_GOOGLE_STUDENT_DOMAIN:"student.example.edu",UNIMAIL_GOOGLE_STAFF_DOMAIN:"example.edu",API_PORT:String(port)}); start("backend/dist/backend/src/postgres-worker.js",env); await waitFor(()=>health(port),30000);
 const call=async(p,{method="GET",body,cookie,token}={})=>{const r=await fetch(B+p,{method,redirect:"manual",headers:{...(body?{"content-type":"application/json"}:{}),...(cookie?{cookie}:{}),...(token?{authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,j}};
 const google=async(identity)=>{who=identity;const s=await fetch(`${B}/auth/google/start?next=/student`,{redirect:"manual"});const a=await fetch(s.headers.get("location"),{redirect:"manual"});const cb=a.headers.get("location");const c=await fetch(cb,{redirect:"manual"});return{location:decodeURIComponent(c.headers.get("location")||""),cookie:c.headers.getSetCookie().map(x=>x.split(";")[0]).join("; "),callback:cb,authorizeUrl:s.headers.get("location")}};
 const users=async e=>(await pg.query("SELECT count(*)::int n FROM users WHERE email=$1",[e])).rows[0].n;
 const tokenIn=t=>decodeURIComponent(/token=([^\s]+)/.exec(t)[1]);

 await check("Continue with Google is the only institutional sign-in shown (Microsoft hidden)",async()=>{
  assert.equal((await call("/auth/google/config")).j.enabled,true); assert.equal((await call("/auth/sso/config")).j.enabled,false)});
 let stu;
 await check("student signs in: PKCE + nonce flow, account created, student number from the verified address",async()=>{
  const r=await google({sub:"g-stu-1",hd:"student.example.edu",email:"2024000001@student.example.edu",name:"Aina Google"});
  assert.match(r.authorizeUrl,/code_challenge_method=S256/); assert.match(r.authorizeUrl,/nonce=/); assert.match(r.authorizeUrl,/state=/);
  assert.match(r.location,/\/login\/sso#next=\/student\/onboarding$/); stu=r.cookie;
  const row=(await pg.query("SELECT sp.student_number,sp.identity_source,la.password_hash FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN legacy_auth_accounts la ON la.subject_id=u.id WHERE u.email='2024000001@student.example.edu'")).rows[0];
  assert.deepEqual(row,{student_number:"2024000001",identity_source:"google_workspace",password_hash:"!sso-only"})});
 await check("onboarding, then signing in again reuses the same account",async()=>{
  const csrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(stu)[1]);
  assert.equal((await fetch(`${B}/student/onboarding`,{method:"POST",headers:{"content-type":"application/json",cookie:stu,"x-csrf-token":csrf},body:JSON.stringify({displayName:"Aina Google",campusId:"c"})})).status,200);
  const again=await google({sub:"g-stu-1",hd:"student.example.edu",email:"2024000001@student.example.edu"}); assert.match(again.location,/next=%2Fstudent|next=\/student$/); stu=again.cookie;
  assert.equal(await users("2024000001@student.example.edu"),1)});
 await check("personal, unapproved-domain, alias, unverified and malformed student accounts are refused; nothing created",async()=>{
  const cases=[[{sub:"g-p",email:"someone@gmail.com"},/personal google accounts/i],[{sub:"g-o",hd:"other.edu",email:"x@other.edu"},/approved domain/i],
   [{sub:"g-a",hd:"student.example.edu",email:"2024000009@gmail.com"},/approved domain/i],[{sub:"g-v",hd:"student.example.edu",email:"2024000008@student.example.edu",verified:false},/not verified/i],
   [{sub:"g-f",hd:"student.example.edu",email:"not.a.number@student.example.edu"},/student email format/i]];
  for(const [id,re] of cases){const r=await google(id);assert.match(r.location,re,JSON.stringify(id));assert.equal(r.cookie,"")}
  for(const e of ["someone@gmail.com","x@other.edu","2024000009@gmail.com","2024000008@student.example.edu","not.a.number@student.example.edu"]) assert.equal(await users(e),0)});
 await check("a callback cannot be replayed (state is single-use)",async()=>{
  const r=await google({sub:"g-stu-1",hd:"student.example.edu",email:"2024000001@student.example.edu"}); const again=await fetch(r.callback,{redirect:"manual"});
  assert.match(decodeURIComponent(again.headers.get("location")),/expired or was already used/)});

 // ---- existing accounts: never linked automatically
 await check("existing password student: Google does NOT link automatically; a confirmation is emailed",async()=>{
  const r=await google({sub:"g-old",hd:"student.example.edu",email:"2024000050@student.example.edu"}); assert.match(r.location,/notice=google_link_sent/); assert.equal(r.cookie,"");
  assert.equal((await pg.query("SELECT count(*)::int n FROM identity_provider_accounts WHERE user_id='old'")).rows[0].n,0);
  const row=(await pg.query("SELECT link_issuer,link_subject FROM email_verifications WHERE purpose='google_link' AND email='2024000050@student.example.edu'")).rows[0]; assert.deepEqual(row,{link_issuer:issuer,link_subject:"g-old"});
  await waitFor(async()=>mail.some(m=>m.to==="2024000050@student.example.edu"&&/Confirm Google sign-in/.test(m.subject)))});
 await check("the confirmation links exactly the verified identity; same account, parcels kept; single-use",async()=>{
  const t=tokenIn(mail.find(m=>m.to==="2024000050@student.example.edu").text);
  assert.equal((await call("/auth/google/confirm-link",{method:"POST",body:{token:t,subject:"attacker-sub"}})).status,400);   // extra fields refused
  const ok=await call("/auth/google/confirm-link",{method:"POST",body:{token:t}}); assert.equal(ok.status,200,JSON.stringify(ok.j)); assert.equal(ok.j.role,"student");
  assert.equal((await call("/auth/google/confirm-link",{method:"POST",body:{token:t}})).status,401);
  assert.deepEqual((await pg.query("SELECT subject FROM identity_provider_accounts WHERE user_id='old'")).rows.map(r=>r.subject),["g-old"]);
  const s=await google({sub:"g-old",hd:"student.example.edu",email:"2024000050@student.example.edu"}); assert.ok(s.cookie);
  const parcels=await call("/student/parcels",{cookie:s.cookie}); assert.deepEqual(parcels.j.map(p=>p.trackingNumber),["EXISTING-PARCEL"]);
  assert.equal((await call("/auth/login",{method:"POST",body:{email:"2024000050@student.example.edu",password:"Existing-Pass-1"}})).status,200)});
 await check("Microsoft-linked account: no automatic cross-provider link either (confirmation required)",async()=>{
  const r=await google({sub:"g-ms",hd:"student.example.edu",email:"2024000060@student.example.edu"}); assert.match(r.location,/notice=google_link_sent/); assert.equal(r.cookie,"");
  assert.deepEqual((await pg.query("SELECT issuer FROM identity_provider_accounts WHERE user_id='ms'")).rows.map(r=>r.issuer),["https://login.microsoftonline.com/tenant/v2.0"])});
 await check("a second Google subject claiming an already-linked address is refused and audited",async()=>{
  const r=await google({sub:"g-attacker",hd:"student.example.edu",email:"2024000050@student.example.edu"}); assert.match(r.location,/error=/); assert.equal(r.cookie,"");
  assert.ok((await pg.query("SELECT count(*)::int n FROM audit_events WHERE action='auth.identity_link_refused'")).rows[0].n>=1);
  assert.deepEqual((await pg.query("SELECT subject FROM identity_provider_accounts WHERE user_id='old'")).rows.map(r=>r.subject),["g-old"])});
 await check("routes that accepted a Google subject from the request are gone",async()=>{
  assert.equal((await call("/auth/google/link-request",{method:"POST",body:{email:"2024000050@student.example.edu",subject:"x"}})).status,404);
  assert.equal((await call("/student/account/link-google",{method:"POST",body:{subject:"x",email:"a@b.c"}})).status,404)});

 // ---- staff
 const run=a=>execFileSync(process.execPath,["backend/dist/backend/src/postgres/bootstrap-admin.js",...a],{env:{...process.env,...env},encoding:"utf8"});
 let admin;
 await check("bootstrapped administrator connects Google through the emailed confirmation",async()=>{
  assert.match(run(["--email","boss@example.edu","--name","Centre Admin","--centre","cc","--sso"]),/created/);
  const r=await google({sub:"g-boss",hd:"example.edu",email:"boss@example.edu"}); assert.match(r.location,/google_link_sent/);
  await waitFor(async()=>mail.some(m=>m.to==="boss@example.edu"));
  const ok=await call("/auth/google/confirm-link",{method:"POST",body:{token:tokenIn(mail.find(m=>m.to==="boss@example.edu").text)}}); assert.equal(ok.j.role,"staff");
  admin=(await google({sub:"g-boss",hd:"example.edu",email:"boss@example.edu"})).cookie; assert.ok(admin)});
 const adminPost=(p,body)=>fetch(B+p,{method:"POST",headers:{"content-type":"application/json",cookie:admin,"x-csrf-token":decodeURIComponent(/unimail_csrf=([^;]+)/.exec(admin)[1])},body:JSON.stringify(body)});
 let officer, officerId;
 await check("first staff Google sign-in only creates a pending request: no session, profile or grants",async()=>{
  const r=await google({sub:"g-officer",hd:"example.edu",email:"officer@example.edu",name:"Officer Om"}); assert.match(r.location,/\/staff\/login\?notice=access_requested/); assert.equal(r.cookie,"");
  officerId=(await pg.query("SELECT id FROM users WHERE email='officer@example.edu'")).rows[0].id;
  assert.equal((await pg.query("SELECT (SELECT count(*) FROM staff_profiles WHERE user_id=$1)+(SELECT count(*) FROM permission_grants WHERE user_id=$1)+(SELECT count(*) FROM legacy_auth_accounts WHERE subject_id=$1) AS n",[officerId])).rows[0].n,"0");
  assert.match((await google({sub:"g-officer",hd:"example.edu",email:"officer@example.edu"})).location,/access_requested/)});
 await check("administrator approval (own centre, own permissions only) gives centre-scoped staff access",async()=>{
  const req=(await call("/admin/staff-requests",{cookie:admin})).j.value.find(x=>x.email==="officer@example.edu");
  assert.equal((await adminPost(`/admin/staff-requests/${req.id}/decision`,{approve:true,centreId:"cc",role:"counter_staff",permissions:["admin.export"]})).status,400);
  assert.equal((await adminPost(`/admin/staff-requests/${req.id}/decision`,{approve:true,centreId:"cc",role:"counter_staff",permissions:[]})).status,200);
  officer=(await google({sub:"g-officer",hd:"example.edu",email:"officer@example.edu"})).cookie; assert.ok(officer);
  assert.equal((await call("/auth/session",{cookie:officer})).j.authorization.collectionCentreId,"cc");
  assert.equal((await call("/admin/staff-requests",{cookie:officer})).status,200); assert.equal((await call("/admin/storage?centreId=ccb",{cookie:officer})).status,403)});

 // ---- parcel updates reach the right student only
 await check("staff parcel updates appear for the correct student only (list, change marker, in-app notification)",async()=>{
  const csrf=decodeURIComponent(/unimail_csrf=([^;]+)/.exec(officer)[1]); const post=(p,b)=>fetch(B+p,{method:"POST",headers:{"content-type":"application/json",cookie:officer,"x-csrf-token":csrf},body:b?JSON.stringify(b):undefined});
  const ainaId=(await pg.query("SELECT id FROM users WHERE email='2024000001@student.example.edu'")).rows[0].id;
  const other=(await google({sub:"g-old",hd:"student.example.edu",email:"2024000050@student.example.edu"})).cookie;
  const v=async c=>(await call("/sync/version",{cookie:c})).j.version; const [a0,o0]=[await v(stu),await v(other)];
  const reg=await post("/staff/parcels",{trackingNumber:"GOOGLE-PARCEL-1",courier:"Synthetic",sizeClass:"M",labelName:"Aina",studentId:ainaId,recipientEvidence:{method:"university_email_on_label",labelIdentifier:"2024000001@student.example.edu"}}); const regBody=await reg.text(); assert.ok(reg.ok,regBody); const pid=JSON.parse(regBody).value.parcel.id;
  assert.notEqual(await v(stu),a0); assert.equal(await v(other),o0);
  assert.ok((await call("/student/parcels",{cookie:stu})).j.some(p=>p.trackingNumber==="GOOGLE-PARCEL-1")); assert.ok(!(await call("/student/parcels",{cookie:other})).j.some(p=>p.trackingNumber==="GOOGLE-PARCEL-1"));
  for(const [p,b] of [[`/staff/parcels/${pid}/storage`,{locationId:"loc"}],[`/staff/parcels/${pid}/processing`],[`/staff/parcels/${pid}/ready`,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true}]]) assert.ok((await post(p,b)).ok);
  assert.equal((await call("/student/parcels",{cookie:stu})).j.find(p=>p.trackingNumber==="GOOGLE-PARCEL-1").status,"ready");
  assert.ok((await call("/student/notifications",{cookie:stu})).j.some(n=>n.kind==="ready")); assert.ok(!(await call("/student/notifications",{cookie:other})).j.some(n=>n.parcelId===pid))});
 await check("revoking staff ends the session and blocks Google sign-in",async()=>{
  assert.equal((await adminPost(`/admin/staff/${officerId}/revoke`,{reason:"left the centre"})).status,200);
  assert.equal((await call("/auth/session",{cookie:officer})).status,401);
  const r=await google({sub:"g-officer",hd:"example.edu",email:"officer@example.edu"}); assert.match(r.location,/deactivated/); assert.equal(r.cookie,"")});
 await check("existing users, identity links and parcels are untouched by the migration and these sign-ins",async()=>{
  assert.equal((await pg.query("SELECT count(*)::int n FROM parcels WHERE id='p-old' AND student_user_id='old'")).rows[0].n,1);
  assert.equal((await pg.query("SELECT count(*)::int n FROM identity_provider_accounts WHERE id='ipa-ms' AND subject='entra-ms'")).rows[0].n,1)});
 for(const c of children)await stop(c); idp.closeAllConnections(); relay.closeAllConnections(); await new Promise(r=>idp.close(r)); await new Promise(r=>relay.close(r)); await pg.end();
 console.log(`PostgreSQL Google Workspace sign-in integration passed (${passed} checks).`);
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)}).then(()=>process.exit(process.exitCode??0));
NODE
