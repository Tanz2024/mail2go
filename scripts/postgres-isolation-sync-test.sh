#!/usr/bin/env bash
# Data isolation and change-marker sync on PostgreSQL through two real API processes:
# multi-university / multi-campus student and staff snapshots, per-student change markers,
# session revocation, concurrent Mark ready across processes, and query plans at volume.
# Disposable database, synthetic data only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_isolation_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{scryptSync,createHash}=require("node:crypto"),{Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`, portA=5200+(process.pid%200), portB=portA+300, children=[];
const hash=p=>`scrypt:s4lt:${scryptSync(p,"s4lt",64).toString("hex")}`;
const start=(port)=>{const c=spawn(process.execPath,["backend/dist/backend/src/main.js"],{env:{...process.env,UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_COOKIE_SECURE:"false",API_PORT:String(port),UNIMAIL_MAIL_TRANSPORT:"disabled"},stdio:["ignore","ignore","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
const stop=c=>new Promise(r=>{if(c.exitCode!==null)return r();c.once("exit",r);c.kill("SIGTERM");setTimeout(()=>c.kill("SIGKILL"),3000).unref()});
const waitHealth=async port=>{for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error("api did not start")};
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
(async()=>{
 const pg=new Pool({connectionString:url});
 // Two universities; u has campuses c1/c2 with centres cc1/cc2; v has campus d1 with centre dd1.
 await pg.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','U','University U','u.edu'),('v','V','University V','v.edu');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c1','u','C1','U Campus 1'),('c2','u','C2','U Campus 2'),('d1','v','D1','V Campus 1');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc1','c1','CC1','U Centre 1','a','h'),('cc2','c2','CC2','U Centre 2','a','h'),('dd1','d1','DD1','V Centre 1','a','h');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('l1','cc1','A',1,1,'M','shared_shelf',99),('l1b','cc1','B',1,1,'M','individual_slot',1),('l2','cc2','A',1,1,'M','shared_shelf',99),('ld','dd1','A',1,1,'M','shared_shelf',99);
  INSERT INTO users (id,email,display_name,status) VALUES ('sa','a@u.edu','Student A','active'),('sb','b@u.edu','Student B','active'),('sc','c@u.edu','Student C','active'),('sd','d@v.edu','Student D','active'),('t1','t1@u.edu','Staff 1','active'),('t2','t2@u.edu','Staff 2','active'),('td','td@v.edu','Staff D','active');
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('sa','A1','active','c1'),('sb','B1','active','c1'),('sc','C1','active','c2'),('sd','D1','active','d1');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('t1','counter_staff','cc1'),('t2','counter_staff','cc2'),('td','counter_staff','dd1');
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('sa','c1',now()),('sb','c1',now()),('sc','c2',now()),('sd','d1',now()),('t1','c1',now()),('t2','c2',now()),('td','d1',now());
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('t1','cc1',now()),('t2','cc2',now()),('td','dd1',now());`);
 await pg.query(`INSERT INTO legacy_auth_accounts SELECT 'acct-'||id,email,$1,CASE WHEN id LIKE 's%' THEN 'student' ELSE 'staff' END,id,false FROM users`,[hash("Pass-12345")]);
 // Each student: one ready parcel (B's on an individual slot), one collected with a handover, a notification, a proxy request.
 for(const [s,cc,loc] of [["sa","cc1","l1"],["sb","cc1","l1b"],["sc","cc2","l2"],["sd","dd1","ld"]]){
  await pg.query(`INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,ready_at,updated_at,storage_location_id) VALUES ($1,$2,'X','M',$3,$4,'L','ready',now(),now(),now(),$5),($6,$7,'X','M',$3,$4,'L','collected',now(),now(),now(),NULL)`,[`pr-${s}`,`TRK-READY-${s}`,s,cc,loc,`pc-${s}`,`TRK-DONE-${s}`]);
  await pg.query(`INSERT INTO pickup_credentials (id,parcel_id,student_user_id,token_hash,issued_at,expires_at,redeemed_at) VALUES ($1,$2,$3,$4,now(),now()+interval '1 day',now())`,[`cred-${s}`,`pc-${s}`,s,createHash("sha256").update(`tok-${s}`).digest("hex")]);
  const staffOf={cc1:"t1",cc2:"t2",dd1:"td"}[cc];
  await pg.query(`INSERT INTO handover_records (id,parcel_id,credential_id,student_user_id,staff_user_id,collection_centre_id,identity_method,collected_at) VALUES ($1,$2,$3,$4,$5,$6,'student_id_card',now())`,[`h-${s}`,`pc-${s}`,`cred-${s}`,s,staffOf,cc]);
  await pg.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message) VALUES ($1,$2,$3,'ready','Ready',$4)`,[`n-${s}`,s,`pr-${s}`,`secret-for-${s}`]);
  await pg.query(`INSERT INTO proxy_requests (id,parcel_id,student_user_id,proxy_name,expires_at,status,created_at) VALUES ($1,$2,$3,$4,now()+interval '1 day','pending',now())`,[`q-${s}`,`pr-${s}`,s,`Proxy for ${s}`]);
 }
 start(portA); start(portB); await waitHealth(portA); await waitHealth(portB);
 const call=async(p,{method="GET",body,token,port=portA}={})=>{const r=await fetch(`http://127.0.0.1:${port}/api${p}`,{method,headers:{...(body?{"content-type":"application/json"}:{}),...(token?{authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,j}};
 const login=async e=>(await call("/auth/login",{method:"POST",body:{email:e,password:"Pass-12345"}})).j.token;
 const tok={}; for(const s of ["sa","sb","sc","sd"]) tok[s]=await login(`${s[1]}@${s==="sd"?"v":"u"}.edu`); for(const t of [["t1","t1@u.edu"],["t2","t2@u.edu"],["td","td@v.edu"]]) tok[t[0]]=await login(t[1]);

 await check("each student's snapshot holds only their own parcels, notifications, collections, proxies and profile",async()=>{
  for(const s of ["sa","sb","sc","sd"]){
   const snap=(await call("/snapshot",{token:tok[s]})).j.snapshot; const json=JSON.stringify(snap);
   assert.deepEqual(snap.parcels.map(p=>p.studentId).filter(x=>x!==s),[],`${s} parcels`);
   assert.deepEqual(snap.notifications.map(n=>n.studentId).filter(x=>x!==s),[]); assert.equal(snap.notifications.length,1);
   assert.deepEqual(snap.collections.map(c=>c.studentId),[s]); assert.deepEqual(snap.proxyRequests.map(q=>q.studentId),[s]);
   assert.deepEqual(snap.students.map(x=>x.id),[s]); assert.deepEqual(snap.staff,[]); assert.deepEqual(snap.audit,[]);
   for(const o of ["sa","sb","sc","sd"].filter(o=>o!==s)) for(const leak of [`TRK-READY-${o}`,`TRK-DONE-${o}`,`secret-for-${o}`,`Proxy for ${o}`,`${o[1]}@`]) assert.ok(!json.includes(leak),`${s} sees ${leak}`);
  }});
 await check("students see only their campus's centres and the shelves holding their own parcels",async()=>{
  const a=(await call("/snapshot",{token:tok.sa})).j.snapshot; assert.deepEqual(a.centres.map(c=>c.id),["cc1"]); assert.deepEqual(a.locations.map(l=>l.id),["l1"]); assert.equal(a.university.id,"u");
  const b=(await call("/snapshot",{token:tok.sb})).j.snapshot; assert.deepEqual(b.locations.map(l=>l.id),["l1b"]); assert.equal(b.locations[0].parcelId,"pr-sb");
  const d=(await call("/snapshot",{token:tok.sd})).j.snapshot; assert.equal(d.university.id,"v"); assert.deepEqual(d.centres.map(c=>c.id),["dd1"])});
 await check("staff snapshots stay inside their own centre and university",async()=>{
  for(const [t,cc,students] of [["t1","cc1",["sa","sb"]],["t2","cc2",["sc"]],["td","dd1",["sd"]]]){
   const snap=(await call("/snapshot",{token:tok[t]})).j.snapshot;
   assert.ok(snap.parcels.every(p=>p.collectionCentreId===cc)); assert.deepEqual([...new Set(snap.parcels.map(p=>p.studentId))].sort(),students);
   assert.ok(snap.locations.every(l=>l.collectionCentreId===cc)); const ids=new Set(snap.parcels.map(p=>p.id)); assert.ok(snap.collections.length>0&&snap.collections.every(c=>ids.has(c.parcelId)));
  }
  assert.equal((await call("/staff/parcels/pr-sd",{token:tok.t1})).status>=400,true); assert.equal((await call("/staff/parcels/pr-sc",{token:tok.t1})).status>=400,true)});
 await check("change markers move only for the affected student and centre",async()=>{
  const v=async t=>(await call("/sync/version",{token:tok[t]})).j.version;
  const before={sa:await v("sa"),sb:await v("sb"),sc:await v("sc"),t1:await v("t1"),t2:await v("t2")};
  assert.equal((await call("/staff/parcels",{method:"POST",token:tok.t1,body:{trackingNumber:"NEW-FOR-A",courier:"X",sizeClass:"M",labelName:"A",studentId:"sa",recipientEvidence:{method:"university_email_on_label",labelIdentifier:"a@u.edu"}}})).status,201);
  assert.notEqual(await v("sa"),before.sa); assert.equal(await v("sb"),before.sb); assert.equal(await v("sc"),before.sc);
  assert.notEqual(await v("t1"),before.t1); assert.equal(await v("t2"),before.t2);
  const mid=await v("sa"); await call("/student/notifications/read",{method:"POST",token:tok.sa}); assert.notEqual(await v("sa"),mid,"reading notifications changes the marker");
  const snap=(await call("/snapshot",{token:tok.sa})).j.snapshot; assert.ok(snap.parcels.some(p=>p.trackingNumber==="NEW-FOR-A"))});
 await check("sign-out and revocation end access to snapshot and change marker immediately (both API processes)",async()=>{
  const t=await login("b@u.edu"); assert.equal((await call("/sync/version",{token:t,port:portB})).status,200);
  await call("/auth/logout",{method:"POST",token:t}); for(const port of [portA,portB]){ assert.equal((await call("/sync/version",{token:t,port})).status,401); assert.equal((await call("/snapshot",{token:t,port})).status,401); }
  const t2=await login("b@u.edu"); await pg.query("UPDATE legacy_auth_accounts SET disabled=true WHERE subject_id='sb'");
  assert.equal((await call("/snapshot",{token:t2,port:portB})).status,401); await pg.query("UPDATE legacy_auth_accounts SET disabled=false WHERE subject_id='sb'")});
 await check("concurrent Mark ready on two API processes: exactly one succeeds, one notification",async()=>{
  const reg=await call("/staff/parcels",{method:"POST",token:tok.t1,body:{trackingNumber:"RACE-1",courier:"X",sizeClass:"M",labelName:"A",studentId:"sa",recipientEvidence:{method:"university_email_on_label",labelIdentifier:"a@u.edu"}}}); const id=reg.j.value.parcel.id;
  await call(`/staff/parcels/${id}/storage`,{method:"POST",token:tok.t1,body:{locationId:"l1"}}); await call(`/staff/parcels/${id}/processing`,{method:"POST",token:tok.t1});
  const body={studentConfirmed:true,locationConfirmed:true,physicallyPresent:true};
  const rs=await Promise.all([portA,portB,portA,portB].map(port=>call(`/staff/parcels/${id}/ready`,{method:"POST",token:tok.t1,body,port})));
  assert.equal(rs.filter(r=>r.status===200).length,1); assert.equal((await pg.query("SELECT count(*)::int n FROM notifications WHERE parcel_id=$1 AND kind='ready'",[id])).rows[0].n,1);
  assert.equal((await pg.query("SELECT count(*)::int n FROM pickup_credentials WHERE parcel_id=$1 AND revoked_at IS NULL",[id])).rows[0].n,1)});
 await check("at volume (20,000 parcels, 2,000 students) the change-marker queries use indexes",async()=>{
  await pg.query(`INSERT INTO users (id,email,display_name,status) SELECT 'bulk'||g,'bulk'||g||'@u.edu','Bulk','active' FROM generate_series(1,2000) g`);
  await pg.query(`INSERT INTO parcels (id,tracking_number,courier,size_class,student_user_id,collection_centre_id,label_name,status,received_at,updated_at) SELECT 'bp'||g,'BULK-'||g,'X','M','bulk'||(g%2000+1),CASE WHEN g%2=0 THEN 'cc1' ELSE 'cc2' END,'L','received',now(),now() FROM generate_series(1,20000) g`);
  await pg.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message) SELECT 'bn'||g,'bulk'||(g%2000+1),'bp'||g,'received','t','m' FROM generate_series(1,20000) g`);
  await pg.query("ANALYZE");
  const plan=async(sql,p)=>(await pg.query("EXPLAIN "+sql,p)).rows.map(r=>r["QUERY PLAN"]).join("\n");
  const stu=await plan(`SELECT concat_ws('|',(SELECT concat(count(*),':',max(updated_at)) FROM parcels WHERE student_user_id=$1),(SELECT concat(count(*),':',count(read_at),':',max(created_at)) FROM notifications WHERE student_user_id=$1))`,["bulk7"]);
  assert.ok(!/Seq Scan on parcels/.test(stu)&&!/Seq Scan on notifications/.test(stu),stu);
  const staff=await plan(`SELECT concat(count(*),':',max(updated_at)) FROM parcels WHERE collection_centre_id=$1`,["cc1"]);
  console.log("      staff marker plan:",staff.split("\n")[0].trim());
  const snap=await plan(`SELECT p.id FROM parcels p JOIN collection_centres c ON c.id=p.collection_centre_id WHERE true AND p.student_user_id = $1`,["bulk7"]); assert.ok(!/Seq Scan on parcels/.test(snap),snap);
  const t0=Date.now(); for(let i=0;i<20;i++) await call("/sync/version",{token:tok.sa}); console.log(`      student change marker: ${((Date.now()-t0)/20).toFixed(1)} ms/request over HTTP`)});
 for(const c of children)await stop(c); await pg.end();
 console.log(`PostgreSQL isolation and sync integration passed (${passed} checks).`);
})().catch(async e=>{console.error(e);for(const c of children)await stop(c);process.exit(1)});
NODE
