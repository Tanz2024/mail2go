#!/usr/bin/env bash
# Parcel email notifications on PostgreSQL through the real API and two independent workers:
# received / ready / hold / released / collected / reminder, HTML + text rendering and escaping,
# no internal ids or pickup codes, rollback safety, duplicate suppression, scheduled reminders
# (stages, hold suppression, concurrency), retries and student isolation. Synthetic data only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_notifications_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{createServer}=require("node:http"),{spawn}=require("node:child_process"),{scryptSync}=require("node:crypto"),{Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`, port=5600+(process.pid%300), children=[];
const hash=p=>`scrypt:s4lt:${scryptSync(p,"s4lt",64).toString("hex")}`;
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","pipe","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(r=>{if(!c||c.exitCode!==null)return r();c.once("exit",r);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout")};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
(async()=>{
 const pg=new Pool({connectionString:url});
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','SYN','Synthetic University','example.edu');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus Alpha');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Mail Room Alpha','Block A, Ground Floor','Mon–Fri 09:00–17:00');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','shared_shelf',50);
  INSERT INTO users (id,email,display_name,status) VALUES ('stu','aina@student.example.edu','Aina <script>alert(1)</script>','active'),('stu2','bala@student.example.edu','Bala','active'),('stf','staff@staff.example.edu','Staff','active');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('stu','S1','active','c'),('stu2','S2','active','c');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('stf','counter_staff','cc');
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stu','c',now()),('stu2','c',now()),('stf','c',now());
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('stf','cc',now());`);
 await pg.query(`INSERT INTO legacy_auth_accounts VALUES ('a1','aina@student.example.edu',$1,'student','stu',false),('a2','bala@student.example.edu',$1,'student','stu2',false),('a3','staff@staff.example.edu',$1,'staff','stf',false)`,[hash("Synthetic-Pass-1")]);
 const mail=[]; let failFor=null, failsLeft=0;
 const relay=createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{const m=JSON.parse(b);if(failFor&&m.subject.includes(failFor)&&failsLeft>0){failsLeft--;s.writeHead(503);return s.end()}mail.push(m);s.writeHead(202);s.end()})});
 await new Promise(r=>relay.listen(0,"127.0.0.1",r));
 const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_WEB_URL:"https://web.example.test",UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:`http://127.0.0.1:${relay.address().port}`,
  UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50",UNIMAIL_REMINDERS_ENABLED:"true",UNIMAIL_REMINDER_HOURS:"24,72",UNIMAIL_REMINDER_SCAN_MS:"150"};
 start("backend/dist/backend/src/main.js",{...env,API_PORT:String(port)});
 const w1=start("backend/dist/backend/src/postgres-worker.js",env), w2=start("backend/dist/backend/src/postgres-worker.js",env);   // two workers on purpose
 const B=`http://127.0.0.1:${port}/api`;
 await waitFor(async()=>{try{return(await fetch(`${B}/health`)).ok}catch{return false}});
 const call=async(p,{method="GET",body,token}={})=>{const r=await fetch(B+p,{method,headers:{...(body!==undefined?{"content-type":"application/json"}:{}),...(token?{authorization:`Bearer ${token}`}:{})},body:body!==undefined?JSON.stringify(body):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,j}};
 const login=async e=>(await call("/auth/login",{method:"POST",body:{email:e,password:"Synthetic-Pass-1"}})).j.token; // gitleaks:allow
 const staff=await login("staff@staff.example.edu"), aina=await login("aina@student.example.edu"), bala=await login("bala@student.example.edu");
 const to=(addr,re)=>mail.filter(m=>m.to===addr&&re.test(m.subject));
 const register=async(tn,studentId="stu")=>{const r=await call("/staff/parcels",{method:"POST",token:staff,body:{trackingNumber:tn,courier:"J&T Express",sizeClass:"M",labelName:"Aina",studentId,recipientEvidence:{method:"university_email_on_label",labelIdentifier:{stu:"aina@student.example.edu",stu2:"bala@student.example.edu"}[studentId]}}});assert.ok(r.status<300,JSON.stringify(r.j));return r.j.value.parcel.id};
 const ok=async(p,body)=>{const r=await call(p,{method:"POST",token:staff,body});assert.ok(r.status<300,`${p}: ${JSON.stringify(r.j)}`);return r.j};
 const ready=id=>ok(`/staff/parcels/${id}/ready`,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true});
 const internal=/parcel_[0-9a-f]{8}|ntf_|outbox_|cred_/;

 let id;
 const {createHash}=require("node:crypto");
 // Staff mark the parcel ready but never receive a usable pickup code.
 const readyMasked=async(parcel)=>{const r=await ready(parcel); assert.match(r.value.credential.code,/^••••-.{4}$/); assert.equal((await call("/staff/pickup/verify",{method:"POST",token:staff,body:{code:r.value.credential.code}})).status,401); assert.ok(!(await carriesCode(JSON.stringify(r))),"a usable code reached staff")};
 // Does this text contain any issued pickup code? (Only hashes are stored, so hash every candidate.)
 const carriesCode=async(text)=>{const found=[...text.matchAll(/(?=([A-Za-z0-9_-]{43}))/g)].map(m=>createHash("sha256").update(m[1]).digest("hex")); return found.length>0&&(await pg.query("SELECT 1 FROM pickup_credentials WHERE token_hash=ANY($1)",[found])).rowCount>0};
 await check("Received: sent at registration, says it is NOT ready, shows the real tracking number",async()=>{
  id=await register("MY1234567890");
  await waitFor(async()=>to("aina@student.example.edu",/received/i).length===1);
  const m=to("aina@student.example.edu",/received/i)[0];
  assert.match(m.subject,/MY1234567890/); assert.match(m.text,/not ready for collection yet/); assert.match(m.text,/Tracking number: MY1234567890/); assert.match(m.text,/Courier: J&T Express/);
  assert.match(m.text,/Campus: Campus Alpha/); assert.ok(!internal.test(m.text+m.html),"internal id leaked")});
 await check("HTML alternative is present, escapes dynamic values and links only to the signed-in dashboard",async()=>{
  const m=to("aina@student.example.edu",/received/i)[0];
  assert.match(m.html,/^<!doctype html>/); assert.ok(m.html.includes("Aina &lt;script&gt;alert(1)&lt;/script&gt;")); assert.ok(!m.html.includes("<script>"));
  assert.ok(m.html.includes("J&amp;T Express")); assert.match(m.html,/href="https:\/\/web\.example\.test\/student"/); assert.ok(!/token=/.test(m.html+m.text))});
 await check("processing sends nothing; Ready sends one email with collection details and no pickup code",async()=>{
  await ok(`/staff/parcels/${id}/storage`,{locationId:"loc"}); await ok(`/staff/parcels/${id}/processing`); await sleep(400);
  assert.equal(mail.filter(m=>m.to==="aina@student.example.edu").length,1);
  await readyMasked(id);
  await waitFor(async()=>to("aina@student.example.edu",/ready for collection/i).length===1);
  const m=to("aina@student.example.edu",/ready for collection/i)[0];
  for(const s of ["MY1234567890","Mail Room Alpha","Block A, Ground Floor","Mon–Fri 09:00–17:00","Campus Alpha","student ID"]) assert.ok(m.text.includes(s),s);
  assert.ok(!(await carriesCode(m.text+m.html))); assert.ok(!internal.test(m.text+m.html))});
 await check("a refused or rolled-back action queues nothing (duplicate Ready, Ready without confirmations)",async()=>{
  const before=(await pg.query("SELECT count(*)::int n FROM email_outbox")).rows[0].n;
  assert.equal((await call(`/staff/parcels/${id}/ready`,{method:"POST",token:staff,body:{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true}})).status,422);
  assert.ok((await call(`/staff/parcels/${id}/ready`,{method:"POST",token:staff,body:{studentConfirmed:false,locationConfirmed:true,physicallyPresent:true}})).status>=400);
  assert.equal((await pg.query("SELECT count(*)::int n FROM email_outbox")).rows[0].n,before)});
 await check("Hold explains the hold without staff notes; Released says not ready yet; a second Ready cycle sends again",async()=>{
  await ok(`/staff/parcels/${id}/hold`,{reason:"missing_on_shelf",note:"Secret internal note: shelf A-01 checked by TS"});
  await waitFor(async()=>to("aina@student.example.edu",/on hold/i).length===1);
  const h=to("aina@student.example.edu",/on hold/i)[0]; assert.match(h.text,/locating your parcel/); assert.ok(!(h.text+h.html).includes("Secret internal note"));
  await ok(`/staff/parcels/${id}/release`); await waitFor(async()=>to("aina@student.example.edu",/hold released/i).length===1);
  assert.match(to("aina@student.example.edu",/hold released/i)[0].text,/isn't ready for collection yet/);
  await readyMasked(id); await waitFor(async()=>to("aina@student.example.edu",/ready for collection/i).length===2);
  const stale=await register("MY-SUPPRESS-1");
  // Let the Received email go out first, so the counts below don't depend on worker timing.
  await waitFor(async()=>to("aina@student.example.edu",/received \(MY-SUPPRESS-1\)/i).length===1);
  await ok(`/staff/parcels/${stale}/storage`,{locationId:"loc"}); await ok(`/staff/parcels/${stale}/processing`); await ready(stale);
  // The Ready email is the one that must not go out once the parcel is on hold. It waits for a later
  // retry, so the running worker cannot send it before the hold arrives.
  const staleOutbox=(await pg.query("SELECT id FROM email_outbox WHERE subject LIKE '%ready for collection (MY-SUPPRESS-1)%' LIMIT 1")).rows[0].id;
  await pg.query("UPDATE email_outbox SET status='pending',next_attempt_at=now()+interval '1 hour' WHERE id=$1",[staleOutbox]);
  await ok(`/staff/parcels/${stale}/hold`,{reason:"missing_on_shelf",note:"Synthetic suppression check for a stale ready email."});
  assert.equal((await pg.query("SELECT status FROM email_outbox WHERE id=$1",[staleOutbox])).rows[0].status,"cancelled")});
 await check("manual reminder: at most one per parcel per day",async()=>{
  assert.equal((await call(`/staff/parcels/${id}/reminder`,{method:"POST",token:staff})).j.value.queued,true);
  assert.equal((await call(`/staff/parcels/${id}/reminder`,{method:"POST",token:staff})).j.value.queued,false);
  await waitFor(async()=>to("aina@student.example.edu",/reminder/i).length===1)});

 // ---- scheduled reminders (stages 24 h and 72 h), two workers running
 let overdue, held;
 await check("scheduled reminders: one stage per run, in order, never duplicated across two workers",async()=>{
  overdue=await register("MY-OVERDUE-1","stu2"); await ok(`/staff/parcels/${overdue}/storage`,{locationId:"loc"}); await ok(`/staff/parcels/${overdue}/processing`); await ready(overdue);
  await pg.query("UPDATE parcels SET ready_at=now()-interval '100 hours' WHERE id=$1",[overdue]);   // both stages are due
  await waitFor(async()=>to("bala@student.example.edu",/reminder/i).length>=2);   // the first may be joined by the second before we look
  await sleep(1200); assert.equal(to("bala@student.example.edu",/reminder/i).length,2);
  const stages=(await pg.query("SELECT stage,created_at FROM parcel_reminders WHERE parcel_id=$1 ORDER BY created_at",[overdue])).rows; assert.deepEqual(stages.map(r=>r.stage),[1,2]); assert.ok(stages[0].created_at<stages[1].created_at,"two separate runs")});
 await check("no reminders while on hold, before the first stage, or after collection",async()=>{
  held=await register("MY-HELD-1","stu2"); await ok(`/staff/parcels/${held}/storage`,{locationId:"loc"}); await ok(`/staff/parcels/${held}/processing`); await ready(held);
  await ok(`/staff/parcels/${held}/hold`,{reason:"damaged",note:"Box crushed on arrival, photographed."});
  await pg.query("UPDATE parcels SET ready_at=now()-interval '100 hours' WHERE id=$1",[held]);
  const fresh=await register("MY-FRESH-1","stu2"); await ok(`/staff/parcels/${fresh}/storage`,{locationId:"loc"}); await ok(`/staff/parcels/${fresh}/processing`); await ready(fresh);
  await sleep(1200);
  assert.equal((await pg.query("SELECT count(*)::int n FROM parcel_reminders WHERE parcel_id IN ($1,$2)",[held,fresh])).rows[0].n,0)});
 await check("Collected: one confirmation; failed replay sends nothing more; collected parcels get no reminders",async()=>{
  assert.equal((await call(`/student/parcels/${id}/credential`,{method:"POST",token:aina,body:{}})).status,200);
  const code=(await call(`/student/parcels/${id}/credential`,{method:"POST",token:aina,body:{}})).j.credential.code;
  await ok("/staff/pickup/confirm",{code,identityConfirmed:true,identityMethod:"student_id_card"});
  assert.equal((await call("/staff/pickup/confirm",{method:"POST",token:staff,body:{code,identityConfirmed:true,identityMethod:"student_id_card"}})).status,409);
  await waitFor(async()=>to("aina@student.example.edu",/collected/i).length===1); await sleep(400); assert.equal(to("aina@student.example.edu",/collected/i).length,1);
  await pg.query("UPDATE parcels SET ready_at=now()-interval '100 hours' WHERE id=$1",[id]); await sleep(800);
  assert.equal((await pg.query("SELECT count(*)::int n FROM parcel_reminders WHERE parcel_id=$1",[id])).rows[0].n,0)});
 await check("delivery failure is retried; the email is not marked sent until the provider accepts it",async()=>{
  failFor="MY-RETRY-1"; failsLeft=1; const r=await register("MY-RETRY-1","stu2");
  await waitFor(async()=>(await pg.query("SELECT status,attempts FROM email_outbox WHERE subject LIKE '%MY-RETRY-1%'")).rows[0]?.attempts===1);
  assert.notEqual((await pg.query("SELECT status FROM email_outbox WHERE subject LIKE '%MY-RETRY-1%'")).rows[0].status,"sent");
  await pg.query("UPDATE email_outbox SET next_attempt_at=now() WHERE subject LIKE '%MY-RETRY-1%'");
  await waitFor(async()=>(await pg.query("SELECT status FROM email_outbox WHERE subject LIKE '%MY-RETRY-1%'")).rows[0].status==="sent");
  assert.equal((await pg.query("SELECT attempts FROM email_outbox WHERE subject LIKE '%MY-RETRY-1%'")).rows[0].attempts,2); assert.ok(r)});
 await check("every event is also an in-app notification, visible only to its own student",async()=>{
  const mine=await call("/student/notifications",{token:aina}); const kinds=new Set(mine.j.map(n=>n.kind));
  for(const k of ["received","ready","hold","released","reminder","collected"]) assert.ok(kinds.has(k),k);
  assert.ok(mine.j.every(n=>n.studentId===undefined||n.studentId==="stu"));
  const theirs=await call("/student/notifications",{token:bala}); assert.ok(theirs.j.length>0); assert.ok(!JSON.stringify(theirs.j).includes("MY1234567890"))});
 await check("each email is sent exactly once (idempotency keys unique, nothing left pending)",async()=>{
  await waitFor(async()=>(await pg.query("SELECT count(*)::int n FROM email_outbox WHERE status IN ('pending','leased')")).rows[0].n===0);
  const dup=(await pg.query("SELECT idempotency_key,count(*) FROM email_outbox GROUP BY 1 HAVING count(*)>1")).rows; assert.deepEqual(dup,[]);
  // Exactly once per event for the main parcel (other parcels in this run have their own checks).
  const counts=Object.fromEntries([["received",/received/i],["ready",/ready for collection/i],["hold",/on hold/i],["released",/hold released/i],["reminder",/reminder/i],["collected",/collected/i]].map(([k,re])=>[k,to("aina@student.example.edu",re).filter(m=>m.subject.includes("(MY1234567890)")).length]));
  assert.deepEqual(counts,{received:1,ready:2,hold:1,released:1,reminder:1,collected:1}); });
 for(const c of children)await stop(c); await new Promise(r=>relay.close(r)); await pg.end();
 console.log(`PostgreSQL parcel notification integration passed (${passed} checks): API + 2 workers, capture relay, synthetic data.`);
})().catch(async e=>{console.error(e);try{const d=new Pool({connectionString:url});console.error("DIAG reminders",JSON.stringify((await d.query("SELECT * FROM parcel_reminders")).rows),"outbox",JSON.stringify((await d.query("SELECT recipient,subject,status,attempts,last_error FROM email_outbox ORDER BY created_at")).rows),"parcels",JSON.stringify((await d.query("SELECT tracking_number,status,ready_at,student_user_id FROM parcels")).rows));await d.end()}catch(x){console.error("diag failed",x)}for(const c of children)await stop(c);process.exit(1)});
NODE
