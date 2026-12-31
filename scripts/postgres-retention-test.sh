#!/usr/bin/env bash
# Permanent deletion and erasure: what goes, what must stay, and who may ask. Synthetic data only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_retention_test_${$}_$(date +%s)"
cleanup() { local status=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$status"; }
trap cleanup EXIT INT TERM
createdb "$DB"
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"), {spawn,spawnSync,execFileSync}=require("node:child_process"), {Pool}=require("pg");
const name=process.argv[2], url=`postgresql://localhost/${name}`, base=8300+(process.pid%400), children=[];
const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",POSTGRES_RUNTIME_URL:url,UNIMAIL_WEB_URL:"http://parcels.example",UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_MAIL_TRANSPORT:"disabled",UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"100"};
const manage=(mode,...args)=>{const r=spawnSync(process.execPath,["backend/dist/backend/src/postgres/manage.js",...args],{env:{...process.env,...env,UNIMAIL_RETENTION_DELETION:mode},encoding:"utf8"});return{code:r.status,out:r.stdout,err:r.stderr}};
const ok=(...a)=>{const r=manage("manual",...a);assert.equal(r.code,0,r.err);return r.out};
const waitFor=async(fn,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,100))}throw Error("timeout")};
let passed=0; const check=async(n,fn)=>{await fn();passed++;console.log(`  ✓ ${n}`)};
(async()=>{
 const pg=new Pool({connectionString:url}); const one=async(q,p)=>(await pg.query(q,p)).rows[0]; const count=async(t,w="true")=>(await one(`SELECT count(*)::int n FROM ${t} WHERE ${w}`)).n;
 ok("migrate"); ok("setup","--name","R","--site","Site A","--centre","Desk","--admin-name","Alex Admin","--admin-email","alex@example.org"); 
 for(const [n,e,i] of [["Samantha Leeworthy","samantha@example.org","UNIT-4711"],["Omar Other","omar@example.org","UNIT-2"],["Hana Held","hana@example.org","UNIT-3"]]) ok("add-member","--name",n,"--email",e,"--number",i,"--site","site-a");
 const id=async e=>(await one("SELECT id FROM users WHERE email=$1",[e])).id; const [alex,sam,omar,hana]=[await id("alex@example.org"),await id("samantha@example.org"),await id("omar@example.org"),await id("hana@example.org")];
 const cc="site-a-desk", old="now()-interval '400 days'", recent="now()-interval '10 days'";
 /** A parcel with something in every table that can point at one. */
 const parcel=async(p,who,status,when,person)=>{
  await pg.query(`INSERT INTO parcels(id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,collected_at,returned_at,updated_at,notes) VALUES ('${p}','TRACK-${p}','UPS','M',$1,'${cc}',$2,'${status}',${when},${status==="collected"?when:"NULL"},${status==="returned"?when:"NULL"},${when},'note about ${person}')`,[who,person]);
  await pg.query(`INSERT INTO parcel_events(id,parcel_id,event_type,metadata,created_at) VALUES ('ev-${p}','${p}','parcel.registered',jsonb_build_object('label',$1::text),${when})`,[person]);
  await pg.query(`INSERT INTO parcel_holds(id,parcel_id,reason,note,created_by,created_at) VALUES ('ho-${p}','${p}','damaged',$1,'x',${when})`,[person]);
  await pg.query(`INSERT INTO shelf_search_attempts(id,parcel_id,staff_user_id,started_at,found,note) VALUES ('se-${p}','${p}',$1,${when},true,$2)`,[alex,person]);
  await pg.query(`INSERT INTO audit_events(id,actor_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash,created_at) VALUES ('au-${p}',$1,'${cc}','parcel.registered','parcel','${p}',jsonb_build_object('label',$2::text),'h',${when})`,[alex,person]);
  await pg.query(`INSERT INTO scheduled_action_keys(key,kind,parcel_id) VALUES ('k-${p}','reminder','${p}')`);
  if(who){ await pg.query(`INSERT INTO pickup_credentials(id,parcel_id,student_user_id,token_hash,issued_at) VALUES ('cr-${p}','${p}',$1,lpad(md5('${p}'),64,'0'),${when})`,[who]);
   await pg.query(`INSERT INTO notifications(id,student_user_id,parcel_id,kind,title,message,created_at) VALUES ('no-${p}',$1,'${p}','ready','t','Hello '||$2,${when})`,[who,person]);
   await pg.query(`INSERT INTO email_outbox(id,notification_id,recipient,subject,body,status,idempotency_key,created_at) VALUES ('ou-${p}','no-${p}',(SELECT email FROM users WHERE id=$1),'s','Hello '||$2,'sent','i-${p}',${when})`,[who,person]);
   await pg.query(`INSERT INTO parcel_reminders(parcel_id,ready_at,stage,notification_id) VALUES ('${p}',${when},1,'no-${p}')`);
   await pg.query(`INSERT INTO proxy_requests(id,parcel_id,student_user_id,proxy_name,expires_at,status,created_at) VALUES ('pr-${p}','${p}',$1,'Friend Of '||$2,${when},'approved',${when})`,[who,person]);
   await pg.query(`INSERT INTO parcel_claims(id,student_user_id,campus_id,parcel_id,tracking_hash,tracking_last4,evidence_type,evidence_reference_hash,evidence_note,status) VALUES ('cl-${p}',$1,'site-a','${p}','${p}','1234','courier_app','x',$2,'approved')`,[who,person]);
   if(status==="collected") await pg.query(`INSERT INTO handover_records(id,parcel_id,credential_id,student_user_id,staff_user_id,collection_centre_id,identity_method,proxy_name,collected_at) VALUES ('ha-${p}','${p}','cr-${p}',$1,$2,'${cc}','manual_attestation','Friend Of '||$3,${when})`,[who,alex,person]); }
  await pg.query(`INSERT INTO return_cases(id,parcel_id,collection_centre_id,status,reason,requested_by,requested_at,cancelled_at) VALUES ('rc-${p}','${p}','${cc}','cancelled',$1,'x',${when},${when})`,[person]); };
 await check("no table that points at a parcel or a person has been forgotten",async()=>{
  const refs=async t=>(await pg.query(`SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint WHERE contype='f' AND confrelid=$1::regclass ORDER BY 1`,[t])).rows.map(r=>r.t); const src=require("node:fs").readFileSync("backend/src/postgres/deletion.ts","utf8");
  for(const t of await refs("parcels")) assert.match(src,new RegExp(`DELETE FROM ${t} WHERE`),t);
  const KEPT=["audit_events","handover_records","pickup_credentials","parcels","shelf_search_attempts"]; // keep the empty placeholder's id
  for(const t of await refs("users")) assert.ok(KEPT.includes(t)||src.includes(`FROM ${t} `)||src.includes(`"${t}"`),t)});
 await parcel("old1",omar,"collected",old,"Omar Other"); await parcel("old2",null,"returned",old,"Unknown Person"); await parcel("held",hana,"collected",old,"Hana Held"); await parcel("new1",omar,"collected",recent,"Omar Other"); await parcel("wait",omar,"ready",old,"Omar Other"); await parcel("disp",omar,"collected",old,"Omar Other");
 await pg.query(`UPDATE parcel_claims SET status='pending' WHERE id='cl-disp'`); await pg.query(`INSERT INTO legal_holds(id,scope_type,scope_id,reason,created_by) VALUES ('h1','student',$1,'dispute','x')`,[hana]);
 await check("nothing is past a period until one is approved",async()=>{assert.match(ok("delete-old"),/collections\s+0/);
  await pg.query("INSERT INTO retention_policies(category,retention_days,updated_by) VALUES ('collections',365,'x')"); assert.match(ok("delete-old"),/collections\s+0/,"no approval reference");
  await pg.query("UPDATE retention_policies SET approval_reference='BOARD-1'"); await pg.query("INSERT INTO retention_policies(category,retention_days,approval_reference,updated_by) VALUES ('returns',365,'BOARD-1','x')"); assert.match(ok("delete-old"),/collections\s+1\n\s+returns\s+1/); assert.equal(await count("parcels"),6)});
 await check("the server setting has the last word",()=>{const r=manage("off","delete-old","--confirm","DELETE");assert.equal(r.code,1);assert.match(r.err,/switched off/)});

 const start=async(mode,port)=>{const c=spawn(process.execPath,["backend/dist/backend/src/main.js"],{env:{...process.env,...env,API_PORT:String(port),UNIMAIL_RETENTION_DELETION:mode},stdio:["ignore","ignore","inherit"]});children.push(c);await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${port}/api/health`)).ok}catch{return false}})};
 const link=()=>/token=([\w-]+)/.exec(ok("link","--email","alex@example.org"))[1];
 await Promise.all([start("manual",base),start("off",base+1)]);
 const call=async(port,path,token,body)=>{const r=await fetch(`http://127.0.0.1:${port}/api${path}`,{method:body?"POST":"GET",headers:{"content-type":"application/json",...(token?{authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,j:await r.json()}};
 await call(base,"/auth/password-reset/confirm",null,{token:link(),password:"Alex-Retention-1"}); const token=(await call(base,"/auth/login",null,{email:"alex@example.org",password:"Alex-Retention-1"})).j.token; assert.ok(token);
 const zero={collections:0,returns:0,notifications:0,email_outbox:0,operational_audit:0};
 await check("refused: switched off, no confirmation, changed numbers, or no organisation-wide permission",async()=>{
  assert.equal((await call(base+1,"/admin/retention/purge",token,{confirm:"DELETE",expected:{...zero,collections:1,returns:1}})).status,403); assert.equal((await call(base+1,"/admin/erasure",token,{email:"omar@example.org",userId:omar,confirm:"ERASE"})).status,403);
  assert.equal((await call(base,"/admin/retention/purge",token,{expected:{...zero,collections:1,returns:1}})).status,400); assert.equal((await call(base,"/admin/retention/purge",token,{confirm:"DELETE",expected:zero})).status,409);
  await pg.query("UPDATE permission_grants SET scope_type='campus',scope_id='site-a' WHERE user_id=$1 AND permission='retention.manage'",[alex]); assert.equal((await call(base,"/admin/retention/purge",token,{confirm:"DELETE",expected:{...zero,collections:1,returns:1}})).status,403); assert.equal((await call(base,"/admin/retention",token)).j.value.plan,null);
  await pg.query("UPDATE permission_grants SET scope_type='university',scope_id='org' WHERE user_id=$1 AND permission='retention.manage'",[alex]); assert.equal((await call(base,"/admin/retention/purge",null,{})).status,401); assert.equal(await count("parcels"),6)});
 await check("a confirmed run deletes exactly the preview; waiting, recent, disputed and held parcels stay",async()=>{
  const plan=(await call(base,"/admin/retention",token)).j.value.plan; assert.deepEqual(plan,{...zero,collections:1,returns:1}); const r=await call(base,"/admin/retention/purge",token,{confirm:"DELETE",expected:plan}); assert.equal(r.status,200,JSON.stringify(r.j)); assert.deepEqual(r.j.value,plan);
  assert.deepEqual((await pg.query("SELECT id FROM parcels ORDER BY id")).rows.map(x=>x.id),["disp","held","new1","wait"]); assert.equal(await count("parcel_events","parcel_id IN ('old1','old2')"),0); assert.equal(await count("audit_events","action='retention.records_deleted'"),2); assert.equal(await count("audit_events","id='au-old1'"),1,"parcel history has its own period")});
 await check("each kind of record follows its own period; queued email and the security log stay",async()=>{
  await pg.query("INSERT INTO retention_policies(category,retention_days,approval_reference,updated_by) VALUES ('notifications',30,'B-2','x'),('email_outbox',30,'B-2','x'),('operational_audit',30,'B-2','x')");
  await pg.query(`INSERT INTO email_outbox(id,recipient,subject,body,status,idempotency_key,created_at) VALUES ('queued','omar@example.org','s','b','pending','q1',${old}),('done','omar@example.org','s','b','sent','q2',${old})`); await pg.query(`UPDATE audit_events SET created_at=${old} WHERE action='site.created'`);
  assert.match(ok("delete-old","--confirm","DELETE"),/Deleted/);
  assert.deepEqual((await pg.query("SELECT id FROM email_outbox ORDER BY id")).rows.map(x=>x.id),["ou-held","ou-new1","queued"]); assert.deepEqual((await pg.query("SELECT id FROM notifications ORDER BY id")).rows.map(x=>x.id),["no-held","no-new1","no-wait"]);
  assert.deepEqual((await pg.query("SELECT id FROM audit_events WHERE id LIKE 'au-%' AND entity_type='parcel' ORDER BY id")).rows.map(x=>x.id),["au-held","au-new1","au-wait"]); assert.equal(await count("audit_events","action='site.created'"),1)});

 await parcel("sam1",sam,"collected",recent,"Samantha Leeworthy"); await parcel("sam2",sam,"processing",recent,"Samantha Leeworthy"); await pg.query("INSERT INTO delivery_references(reference,user_id,status) VALUES ('M2G-23456789',$1,'active')",[sam]);
 await pg.query(`INSERT INTO eligible_identities(id,university_id,identity_type,identity_number,email,status,source,verified_at,user_id) VALUES ('ei','org','student','UNIT-4711','samantha@example.org','active','list',now(),$1)`,[sam]); await pg.query(`INSERT INTO otp_challenges(id,user_id,email,purpose,code_hash,expires_at,eligible_identity_id) VALUES ('ot',$1,'samantha@example.org','login','x',now(),'ei')`,[sam]); await pg.query(`INSERT INTO email_outbox(id,recipient,subject,body,status,idempotency_key,otp_challenge_id) VALUES ('oo','samantha@example.org','s','Samantha Leeworthy','sent','q3','ot')`); await pg.query("INSERT INTO email_verifications(id,email,purpose,token_hash,expires_at) VALUES ('evv','samantha@example.org','student_registration','x',now())");
 await check("erasure waits for open parcels, holds and staff access",async()=>{
  const p=(await call(base,"/admin/erasure/preview",token,{email:"Samantha@example.org"})).j.value; assert.equal(p.closedParcels,1); assert.match(p.blockedBy[0],/1 parcel\(s\) still waiting/); assert.equal((await call(base,"/admin/erasure",token,{email:"samantha@example.org",userId:sam,confirm:"ERASE"})).status,409);
  assert.match((await call(base,"/admin/erasure/preview",token,{email:"hana@example.org"})).j.value.blockedBy.join(),/legal hold/); assert.match(manage("manual","erase-person","--email","alex@example.org","--confirm","ERASE").err,/revoke it first/); assert.equal((await call(base,"/admin/erasure/preview",token,{email:"nobody@example.org"})).status,404)});
 await check("after erasure the person is nowhere in the whole database",async()=>{
  const before=execFileSync("pg_dump",["--data-only",name],{encoding:"utf8"}); assert.ok(before.split("Samantha Leeworthy").length>10); const others=await count("notifications","student_user_id<>'"+sam+"'");
  await pg.query("UPDATE parcels SET status='collected',collected_at=now() WHERE id='sam2'"); assert.equal((await call(base,"/admin/erasure",token,{email:"samantha@example.org",userId:"someone-else",confirm:"ERASE"})).status,404);
  assert.equal((await call(base,"/admin/erasure",token,{email:"samantha@example.org",userId:sam,confirm:"ERASE"})).status,200);
  const after=execFileSync("pg_dump",["--data-only",name],{encoding:"utf8"}); for(const w of [/samantha/i,/leeworthy/i,/UNIT-4711/i,/M2G-23456789/]) assert.doesNotMatch(after,w); assert.match(after,/Omar Other/);
  assert.equal(await count("parcels",`student_user_id='${sam}' AND label_name='[erased]'`),2); assert.equal(await count("handover_records",`student_user_id='${sam}'`),1); assert.equal(await count("notifications","student_user_id<>'"+sam+"'"),others); assert.equal(await count("audit_events","action='person.erased'"),1)});
 await check("staff screens still work with an erased person's parcels in them",async()=>{
  for(const p of ["/snapshot","/staff/collections","/staff/activity","/staff/parcels/search?q=TRACK","/staff/parcels/sam1","/staff/queue/summary","/admin/audit","/admin/retention","/admin/unclaimed"]){const r=await call(base,p,token);assert.equal(r.status,200,p+" "+JSON.stringify(r.j).slice(0,200));assert.doesNotMatch(JSON.stringify(r.j),/samantha|erased_[0-9a-f]+@/i,p)}
  assert.equal((await call(base,"/auth/login",null,{email:"alex@example.org",password:"Alex-Retention-1"})).status,200)});
 await check("the erased address can be used again by a new account",()=>{ok("add-member","--name","Samantha Again","--email","samantha@example.org","--number","UNIT-4711","--site","site-a")});

 await check("status names a silent worker, then the worker reports and tidies up",async()=>{
  assert.match(manage("manual","status").err,/never reported/); assert.equal(manage("manual","status","--worker").code,1);
  await pg.query("INSERT INTO legacy_auth_sessions(token_hash,account_id,created_at,expires_at) SELECT 'stale',id,now()-interval '9 days',now()-interval '8 days' FROM legacy_auth_accounts LIMIT 1"); await pg.query("UPDATE parcels SET status='collected',collected_at=now()-interval '500 days' WHERE id='wait'");
  const w=spawn(process.execPath,["backend/dist/backend/src/postgres-worker.js"],{env:{...process.env,...env,UNIMAIL_RETENTION_DELETION:"manual"},stdio:"ignore"});children.push(w); await waitFor(async()=>await count("legacy_auth_sessions","token_hash='stale'")===0); assert.equal(await count("legacy_auth_sessions"),2,"live sessions stay"); assert.equal(manage("manual","status","--worker").code,0); assert.match(manage("manual","status").out,/Worker last seen\s+\d+ s ago/);
  await new Promise(r=>setTimeout(r,500)); assert.equal(await count("parcels","id='wait'"),1,"manual mode never deletes by itself"); w.kill("SIGTERM"); await new Promise(r=>w.once("exit",r))});
 await check("automatic mode deletes what is past its approved period, and only that",async()=>{
  const w=spawn(process.execPath,["backend/dist/backend/src/postgres-worker.js"],{env:{...process.env,...env,UNIMAIL_RETENTION_DELETION:"automatic"},stdio:"ignore"});children.push(w); await waitFor(async()=>await count("parcels","id='wait'")===0); assert.equal(await count("parcels","id IN ('held','disp','new1')"),3)});
 console.log(`retention: ${passed} checks passed`); await pg.end();
})().then(()=>0,e=>{console.error(e);return 1}).then(code=>{for(const c of children)c.kill("SIGKILL");process.exit(code)});
NODE
