#!/usr/bin/env bash
# Smart recipient matching (migration 0013): exact-name candidates, Mail2Go delivery references,
# identity conflicts, unmatched intake, student ownership claims, notifications and the parcel
# lifecycle — through the workflow functions and the real HTTP API. Disposable database, synthetic
# records, recording mail transport (no real email).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_smartmatch_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),crypto=require("node:crypto"),{spawn}=require("node:child_process");
const {createPostgresConnection}=require("./backend/dist/backend/src/postgres/connection");
const wf=require("./backend/dist/backend/src/postgres/parcel-workflows");
const dl=require("./backend/dist/backend/src/postgres/delivery");
const cl=require("./backend/dist/backend/src/postgres/claims");
const {previewImport,commitImport}=require("./backend/dist/backend/src/postgres/import");
const url=`postgresql://localhost/${process.argv[2]}`;
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
const rejects=async(p,re)=>{try{await p}catch(e){if(re)assert.match(e.message,re);return e}assert.fail("expected a rejection")};
(async()=>{
 const db=createPostgresConnection(url); await db.connect();
 const q=(s,a=[])=>db.query(s,a), one=async(s,a=[])=>(await q(s,a)).rows[0], n=async(s,a=[])=>Number((await q(s,a)).rows[0].n);
 await q(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','synthetic.test');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','NTH','North campus (synthetic)'),('c2','u','STH','South campus (synthetic)');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Parcel Centre A','Block A, Synthetic Campus Road','Mon–Fri 9–5'),('cc2','c2','CB','Parcel Centre B','Block B','9–5');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','shared_shelf',200),('hold','cc','X',1,1,'M','shared_shelf',200);
  INSERT INTO users (id,email,display_name,status) VALUES ('stA','staff-a@synthetic.test','Staff A','active'),('stS','sup@synthetic.test','Supervisor S','active'),('stB','staff-b@synthetic.test','Staff B','active');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('stA','counter_staff','cc'),('stS','supervisor','cc'),('stB','supervisor','cc2');
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('stA','cc',now()),('stS','cc',now()),('stB','cc2',now());
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stA','c',now()),('stS','c',now()),('stB','c2',now());`);
 const student=async(id,name,num,email,campus="c",status="active")=>{await q("INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,$4)",[id,email,name,status]);await q("INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ($1,$2,'active',$3)",[id,num,campus]);await q("INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())",[id,campus]);await q("INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,'!x','student',$3,false)",[`acct-${id}`,email,id])};
 await student("jason1","Jason Hope","20240001","jason001@student.synthetic.test");
 await student("jason2","Jason Hope","20240002","jason002@student.synthetic.test");
 await student("daniel","Daniel Tan","20240003","daniel003@student.synthetic.test");
 await student("jasonX","Jason Hope","20249999","jasonx@student.synthetic.test","c2");
 await student("gone","Gone Student","20240005","gone@student.synthetic.test","c","disabled");
 for(let i=0;i<100;i++) await student(`amir${i}`,"Muhammad Amir",`2025${String(i).padStart(4,"0")}`,`amir${i}@student.synthetic.test`);
 const ctxA={actorId:"stA",campusId:"c",collectionCentreId:"cc",role:"staff",verified:true}, ctxS={...ctxA,actorId:"stS"}, ctxB={actorId:"stB",campusId:"c2",collectionCentreId:"cc2",role:"staff",verified:true};
 let seq=0; const T=()=>`SYNSM${String(++seq).padStart(6,"0")}`;
 const unmatched=async(label,tracking=T())=>(await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:tracking,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:label,receivedAt:new Date(),storageLocationId:"hold"})).id;
 const ready=async(id,ctx=ctxA)=>{if((await one("SELECT status FROM parcels WHERE id=$1",[id])).status==="received")await wf.transitionParcel(db,ctx,id,"processing");return wf.markReadyWithConfirmations(db,ctx,id,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true},new Date(Date.now()+3600e3))};
 const notified=async(pid)=>(await q("SELECT student_user_id,kind FROM notifications WHERE parcel_id=$1 ORDER BY created_at",[pid])).rows;
 const refs={};

 // ---------------------------------------------------------------- name candidates (a hint, never evidence)
 await check("1. one exact-name student, no reference: shown as a possible recipient only; no assignment, no email",async()=>{
  const r=await dl.resolveRecipient(db,"c",{labelName:"  daniel   TAN "}); assert.equal(r.nameMatches,1); assert.equal(r.candidate.id,"daniel");
  await rejects(wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:T(),courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Daniel Tan",receivedAt:new Date(),studentUserId:"daniel"}),/A name alone is not enough/);
  const p=await unmatched("Daniel Tan"); assert.deepEqual(await notified(p),[]); assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[p])).student_user_id,null)});
 await check("2 + 3. two and 100 identical names: only a count (no candidate list), instantly; other campuses not counted",async()=>{
  const two=await dl.resolveRecipient(db,"c",{labelName:"Jason Hope"}); assert.equal(two.nameMatches,2); assert.equal(two.candidate,undefined);
  const t0=Date.now(); const many=await dl.resolveRecipient(db,"c",{labelName:"Muhammad Amir"}); const ms=Date.now()-t0;
  assert.equal(many.nameMatches,100); assert.equal(many.candidate,undefined); assert.ok(ms<500,`resolve took ${ms}ms`);
  console.log(`    (100-name lookup: ${ms} ms)`)});
 await check("5. no name-only automatic assignment in CSV import, even for the unique Daniel Tan",async()=>{
  const csv=["tracking,courier,size,student id,name",`${T()},Pos Laju,M,,Daniel Tan`,`${T()},Pos Laju,M,,Jason Hope`].join("\n");
  const rep=await previewImport(db,ctxA,csv); assert.deepEqual(rep.rows.map(r=>r.outcome),["exception","exception"]);
  await commitImport(db,ctxA,{csv,report:rep}); assert.equal(await n(`SELECT count(*) n FROM parcels WHERE label_name IN ('Daniel Tan','Jason Hope') AND student_user_id IS NOT NULL`),0)});

 // ---------------------------------------------------------------- delivery references
 await check("11. references: random format, unique across many, one stable reference per student even under concurrency",async()=>{
  const gen=new Set(Array.from({length:20000},dl.generateReference)); assert.equal(gen.size,20000);
  for(const r of gen) assert.match(r,/^M2G-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  const ids=["jason1","jason2","daniel","gone","jasonX",...Array.from({length:100},(_,i)=>`amir${i}`)];
  const res=await Promise.all(ids.flatMap(id=>[dl.ensureDeliveryReference(db,id),dl.ensureDeliveryReference(db,id)]));
  for(let i=0;i<ids.length;i++){assert.equal(res[2*i],res[2*i+1]);refs[ids[i]]=res[2*i]}
  assert.equal(new Set(Object.values(refs)).size,ids.length);
  assert.equal(await n("SELECT count(*) n FROM delivery_references WHERE status='active'"),ids.length);
  assert.equal(await dl.ensureDeliveryReference(db,"jason1"),refs.jason1)});   // stable across "logins"
 await check("12. privacy: a reference reveals nothing about the student (no number, email or internal id)",async()=>{
  for(const [id,ref] of Object.entries(refs)){const u=await one("SELECT u.email,sp.student_number FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1",[id]);const body=ref.slice(4);
   assert.ok(!body.includes(u.student_number)&&!u.student_number.includes(body)); assert.ok(!ref.toLowerCase().includes(id.toLowerCase())); assert.ok(!u.email.toUpperCase().includes(body))}
  // Sequential students get unrelated references (not derived from order or ids).
  const a=Object.values(refs).slice(0,50).map(r=>r.slice(4)); let shared=0; for(let i=1;i<a.length;i++) if(a[i].slice(0,4)===a[i-1].slice(0,4)) shared++; assert.ok(shared<3);
  assert.equal(dl.normalizeReference("m2g q7f4-k2n9"),"M2G-Q7F4K2N9"); assert.equal(dl.normalizeReference("M2G-Q7F4K2N0"),null)});   // 0 isn't in the alphabet
 await check("6 + 8. a valid reference identifies exactly its student — same name, different references",async()=>{
  for(const id of ["jason1","jason2"]){const r=await dl.resolveRecipient(db,"c",{labelName:"Jason Hope",reference:refs[id].toLowerCase().replace("-"," ")});assert.equal(r.reference.status,"matched");assert.equal(r.reference.student.id,id);assert.equal(r.nameMatches,2)}
  const t=T(); await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:t,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Jason Hope",receivedAt:new Date(),studentUserId:"jason2",storageLocationId:"loc",recipientEvidence:{method:"delivery_reference_on_label",labelIdentifier:refs.jason2,labelName:"Jason Hope"}});
  const p=await one("SELECT id,student_user_id FROM parcels WHERE tracking_number=$1",[t]); assert.equal(p.student_user_id,"jason2");
  const ev=await one("SELECT metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.registered'",[p.id]); assert.equal(ev.metadata.recipientEvidence,"delivery_reference_on_label"); assert.ok(!JSON.stringify(ev.metadata).includes(refs.jason2))});
 await check("7. invalid references: not-a-reference, unknown and retired are refused",async()=>{
  assert.equal((await dl.resolveRecipient(db,"c",{reference:"XYZ"})).reference.status,"not_a_reference");
  assert.equal((await dl.resolveRecipient(db,"c",{reference:"M2G-AAAAAAAA"})).reference.status,"unknown");
  const u=await unmatched("Jason Hope");
  await rejects(wf.assignRecipient(db,ctxA,u,"jason1",{evidence:{method:"delivery_reference_on_label",labelIdentifier:"M2G-AAAAAAAA"}}),/isn't an active Mail2Go reference/);
  await rejects(wf.assignRecipient(db,ctxA,u,"jason1",{evidence:{method:"delivery_reference_on_label",labelIdentifier:"hello"}}),/exactly as printed/)});
 await check("9. scenario D: a reference printed next to another student's name is an identity conflict — never assigned",async()=>{
  assert.equal((await dl.resolveRecipient(db,"c",{labelName:"Jason Hope",reference:refs.daniel})).reference.status,"name_conflict");
  const u=await unmatched("Jason Hope");
  await rejects(wf.assignRecipient(db,ctxA,u,"daniel",{evidence:{method:"delivery_reference_on_label",labelIdentifier:refs.daniel,labelName:"Jason Hope"}}),/Identity conflict/);
  await rejects(wf.assignRecipient(db,ctxA,u,"jason1",{evidence:{method:"delivery_reference_on_label",labelIdentifier:refs.daniel,labelName:"Jason Hope"}}),/belongs to a different student/);
  // The same conflict check applies to a printed student ID next to a different name.
  await rejects(wf.assignRecipient(db,ctxA,u,"daniel",{evidence:{method:"student_id_on_label",labelIdentifier:"20240003",labelName:"Jason Hope"}}),/Identity conflict/);
  assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[u])).student_user_id,null)});
 await check("10. inactive student or other-campus student: reference not usable; other campus looks unknown",async()=>{
  assert.equal((await dl.resolveRecipient(db,"c",{reference:refs.gone})).reference.status,"ineligible");
  assert.equal((await dl.resolveRecipient(db,"c",{reference:refs.jasonX})).reference.status,"unknown");
  const u=await unmatched("Jason Hope");
  await rejects(wf.assignRecipient(db,ctxA,u,"jasonX",{evidence:{method:"delivery_reference_on_label",labelIdentifier:refs.jasonX}}),/not an active, eligible student/);
  await rejects(wf.assignRecipient(db,ctxA,u,"gone",{evidence:{method:"delivery_reference_on_label",labelIdentifier:refs.gone}}),/not an active, eligible student/)});
 await check("rotation: the old reference is retired (never reused); the new one works",async()=>{
  const old=refs.jason1; const fresh=await dl.rotateDeliveryReference(db,"jason1"); assert.notEqual(fresh,old);
  assert.equal((await dl.resolveRecipient(db,"c",{reference:old})).reference.status,"retired");
  assert.equal((await dl.resolveRecipient(db,"c",{reference:fresh})).reference.student.id,"jason1");
  await assert.rejects(q("INSERT INTO delivery_references (reference,user_id,status) VALUES ($1,'daniel','active')",[old]));   // can't be re-issued
  refs.jason1=fresh});
 await check("4. the verified student's own university email is used — resolved from the account, not the label",async()=>{
  const t=T(); await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:t,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Daniel Tan",receivedAt:new Date(),studentUserId:"daniel",storageLocationId:"loc",recipientEvidence:{method:"university_email_on_label",labelIdentifier:"DANIEL003@student.synthetic.test",labelName:"Daniel Tan"}});
  const o=await one(`SELECT e.recipient FROM email_outbox e JOIN notifications x ON x.id=e.notification_id JOIN parcels p ON p.id=x.parcel_id WHERE p.tracking_number=$1`,[t]); assert.equal(o.recipient,"daniel003@student.synthetic.test")});
 await check("14 + 22. no-reference intake is saved unmatched on a holding shelf with no student email or QR",async()=>{
  const t=T(); const before=await n("SELECT count(*) n FROM email_outbox");
  const id=await unmatched("Muhammad Amir",t); const p=await one("SELECT student_user_id,storage_location_id,label_name FROM parcels WHERE id=$1",[id]);
  assert.deepEqual(p,{student_user_id:null,storage_location_id:"hold",label_name:"Muhammad Amir"}); assert.equal(await n("SELECT count(*) n FROM email_outbox"),before);
  await rejects(wf.markReadyWithConfirmations(db,ctxA,id,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true},new Date(Date.now()+3600e3)),/not eligible/)});

 // ---------------------------------------------------------------- claims (real API: sessions, rate limits, enumeration)
 const port=7600+(process.pid%300), B=`http://127.0.0.1:${port}/api`, tokens={};
 for(const s of ["daniel","jason1","jason2","jasonX","stA","stS","stB"]){tokens[s]=crypto.randomBytes(24).toString("hex");await q(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) SELECT 'acct-'||id,email,'!x',$2,id,false FROM users WHERE id=$1 ON CONFLICT DO NOTHING`,[s,s.startsWith("st")?"staff":"student"]);await q(`INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at) VALUES ($1,$2,now(),now()+interval '2 hours')`,[crypto.createHash("sha256").update(tokens[s]).digest("hex"),`acct-${s}`])}
 const api=spawn(process.execPath,["backend/dist/backend/src/main.js"],{env:{...process.env,UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,API_PORT:String(port),UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_MAIL_TRANSPORT:"disabled"},stdio:"ignore"});
 try{
 for(let i=0;i<100;i++){try{if((await fetch(`${B}/health`)).ok)break}catch{} await new Promise(r=>setTimeout(r,100))}
 const call=async(who,path,body)=>{const r=await fetch(B+path,{method:body===undefined?"GET":"POST",headers:{authorization:`Bearer ${tokens[who]}`,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});let j;try{j=await r.json()}catch{j=null}return{status:r.status,j}};
 const claim=(who,trackingNumber,ref="ORDER-SYN-001")=>call(who,"/student/claims",{trackingNumber,courier:"Shopee Express",evidenceType:"online_store_order",evidenceReference:ref,note:"Order page shows this tracking number and my name and the campus address."});

 await check("student delivery details: own reference, real centre address from the database; other students' references never returned",async()=>{
  const d=await call("daniel","/student/delivery-details"); assert.equal(d.status,200); assert.equal(d.j.value.reference,refs.daniel); assert.equal(d.j.value.name,"Daniel Tan");
  assert.deepEqual(d.j.value.centres.map(c=>c.address),["Block A, Synthetic Campus Road"]);
  assert.ok(!JSON.stringify(d.j).includes(refs.jason2)); assert.equal((await call("stA","/student/delivery-details")).status,401)});

 let P,claimDaniel;
 await check("16 + 20 + 21. claim with evidence → staff approve after verifying the record → assigned; Received, then Ready only after readiness",async()=>{
  const t=T(); P=await unmatched("D Tan",t);
  const r=await claim("daniel",t); assert.equal(r.status,202); assert.match(r.j.value.message,/claim has been received/); claimDaniel=r.j.value.claimId;
  assert.deepEqual(await notified(P),[]);   // nothing before verification
  const list=(await call("stA","/staff/claims")).j.value; const row=list.find(x=>x.id===claimDaniel); assert.equal(row.parcelId,P); assert.equal(row.studentNumber,"20240003"); assert.ok(!("evidenceReference" in row));
  assert.equal((await call("stA",`/staff/claims/${claimDaniel}/decision`,{decision:"approve",recordVerified:false})).status,409);   // record not verified
  const ok=await call("stA",`/staff/claims/${claimDaniel}/decision`,{decision:"approve",recordVerified:true}); assert.equal(ok.status,200,JSON.stringify(ok.j)); assert.equal(ok.j.value.parcelStatus,"received");
  assert.equal((await one("SELECT student_user_id,status FROM parcels WHERE id=$1",[P])).student_user_id,"daniel");
  assert.deepEqual((await notified(P)).map(x=>[x.student_user_id,x.kind]),[["daniel","received"]]);
  assert.equal(await n("SELECT count(*) n FROM email_outbox WHERE idempotency_key=$1",[`claim:${claimDaniel}:approved`]),1);
  const m=(await call("daniel","/student/claims")).j.value.find(c=>c.id===claimDaniel); assert.equal(m.status,"approved"); assert.equal(m.trackingLast4,t.slice(-4));
  const r2=await ready(P); assert.equal((await one("SELECT student_user_id FROM pickup_credentials WHERE id=$1",[r2.credential.credentialId])).student_user_id,"daniel");
  assert.deepEqual((await notified(P)).map(x=>[x.student_user_id,x.kind]),[["daniel","received"],["daniel","ready"]])});

 await check("30. full lifecycle through collection after an approved claim",async()=>{
  const cred=(await call("daniel",`/student/parcels/${P}/credential`,{})).j.credential.code;
  await wf.confirmHandover(db,ctxA,{token:cred,identityConfirmed:true,identityMethod:"student_id_card"});
  assert.equal((await one("SELECT status FROM parcels WHERE id=$1",[P])).status,"collected")});

 await check("enumeration: a claim for a tracking number that doesn't exist gets the same reply; it links when the parcel arrives",async()=>{
  const t=T(); const a=await claim("jason1",t,"ORDER-LATER-1"); assert.equal(a.status,202);
  const known=await claim("jason1",T()); assert.equal(known.j.value.message,a.j.value.message);
  assert.equal((await one("SELECT parcel_id FROM parcel_claims WHERE id=$1",[a.j.value.claimId])).parcel_id,null);
  const p=await unmatched("Jason Hope",t); assert.equal((await one("SELECT parcel_id FROM parcel_claims WHERE id=$1",[a.j.value.claimId])).parcel_id,p)});

 await check("17 + 24. duplicates are idempotent; competing claims need a supervisor; simultaneous approvals give one owner",async()=>{
  const t=T(); const Q=await unmatched("Jason Hope",t);
  const c1=await claim("jason1",t,"ORDER-J1"), again=await claim("jason1",t,"ORDER-J1-B"); assert.equal(again.j.value.claimId,c1.j.value.claimId);
  const c2=await claim("jason2",t,"ORDER-J2");
  assert.equal((await call("stA",`/staff/claims/${c2.j.value.claimId}/decision`,{decision:"approve",recordVerified:true})).status,403);   // counter staff, competing
  const [x,y]=await Promise.all([call("stS",`/staff/claims/${c1.j.value.claimId}/decision`,{decision:"approve",recordVerified:true}),call("stS",`/staff/claims/${c2.j.value.claimId}/decision`,{decision:"approve",recordVerified:true})]);
  assert.equal([x.status,y.status].filter(s=>s===200).length,1);
  const owner=(await one("SELECT student_user_id FROM parcels WHERE id=$1",[Q])).student_user_id; assert.ok(["jason1","jason2"].includes(owner));
  assert.deepEqual((await q("SELECT status FROM parcel_claims WHERE parcel_id=$1 ORDER BY status",[Q])).rows.map(r=>r.status),["approved","rejected"]);
  assert.equal(await n("SELECT count(*) n FROM notifications WHERE parcel_id=$1",[Q]),1)});   // only the verified owner

 await check("18. incorrect claim: rejected (or more info requested) with a note; parcel stays unmatched; student sees the decision",async()=>{
  const t=T(); const R=await unmatched("Someone Else",t); const c=await claim("jason2",t,"ORDER-WRONG");
  assert.equal((await call("stA",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"more_info",note:"Please add the order page showing the recipient name."})).j.value.status,"more_info");
  await claim("jason2",t,"ORDER-WRONG-2");   // resubmission reopens it
  assert.equal((await one("SELECT status FROM parcel_claims WHERE id=$1",[c.j.value.claimId])).status,"pending");
  assert.equal((await call("stA",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"reject",note:"The order is for a different address."})).j.value.status,"rejected");
  assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[R])).student_user_id,null); assert.equal(await n("SELECT count(*) n FROM notifications WHERE parcel_id=$1",[R]),0);
  assert.equal((await call("jason2","/student/claims")).j.value.find(x=>x.id===c.j.value.claimId).decisionNote,"The order is for a different address.");
  assert.equal((await call("stA",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"approve",recordVerified:true})).status,409)});   // already decided

 await check("19. cross-campus: another campus's student can't claim it; another centre's staff can't decide it",async()=>{
  const t=T(); const X=await unmatched("Jason Hope",t);
  const cx=await claim("jasonX",t,"ORDER-X"); assert.equal(cx.status,202); assert.equal((await one("SELECT parcel_id FROM parcel_claims WHERE id=$1",[cx.j.value.claimId])).parcel_id,null);
  const c=await claim("jason1",t,"ORDER-X1"); assert.equal((await call("stB",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"approve",recordVerified:true})).status,403);
  assert.ok(!(await call("stB","/staff/claims")).j.value.some(r=>r.parcelId===X))});

 await check("23 + 24. claim on an already-assigned Ready parcel: supervisor-only correction; old QR revoked; back to Processing",async()=>{
  const t=T(); await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:t,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Jason Hope",receivedAt:new Date(),studentUserId:"jason1",storageLocationId:"loc",recipientEvidence:{method:"delivery_reference_on_label",labelIdentifier:refs.jason1}});
  const S=(await one("SELECT id FROM parcels WHERE tracking_number=$1",[t])).id; const qr=(await ready(S)).credential.token;
  const c=await claim("daniel",t,"ORDER-D-REAL");
  assert.equal((await call("stA",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"approve",recordVerified:true,reason:"Order record shows Daniel; label misprinted"})).status,403);
  assert.equal((await call("stS",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"approve",recordVerified:true})).status,409);   // correction needs a reason
  const ok=await call("stS",`/staff/claims/${c.j.value.claimId}/decision`,{decision:"approve",recordVerified:true,reason:"Order record shows Daniel; label misprinted"}); assert.equal(ok.status,200,JSON.stringify(ok.j)); assert.equal(ok.j.value.parcelStatus,"processing");
  await rejects(wf.verifyPickup(db,ctxA,qr),/invalid/);
  assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[S])).student_user_id,"daniel")});

 await check("direct API calls can't use claim evidence; claims are rate-limited per student",async()=>{
  const u=await unmatched("Jason Hope");
  const r=await call("stA",`/staff/parcels/${u}/recipient`,{studentId:"jason1",recipientEvidence:{method:"verified_claim",claimId:"x",recordVerified:true}}); assert.equal(r.status,400);
  const statuses=[]; for(let i=0;i<6;i++) statuses.push((await claim("jason2",T(),`ORDER-RL-${i}`)).status);
  assert.ok(statuses.includes(429),String(statuses))});

 await check("retention: decided claim evidence is purged after the retention period",async()=>{
  await q("UPDATE parcel_claims SET evidence_purge_after=now()-interval '1 minute' WHERE status IN ('approved','rejected')");
  const purged=await cl.purgeClaimEvidence(db); assert.ok(purged>0);
  assert.equal(await n("SELECT count(*) n FROM parcel_claims WHERE status IN ('approved','rejected') AND (evidence_note IS NOT NULL OR evidence_reference_hash<>'purged')"),0)});

 await check("resolver API is staff-only and scoped to the staff member's campus",async()=>{
  assert.ok([401,403].includes((await call("daniel","/staff/recipients/resolve",{labelName:"Jason Hope"})).status));
  assert.equal((await call("stA","/staff/recipients/resolve",{labelName:"Jason Hope"})).j.value.nameMatches,2);
  assert.equal((await call("stB","/staff/recipients/resolve",{labelName:"Jason Hope"})).j.value.nameMatches,1);
  assert.equal((await call("stB","/staff/recipients/resolve",{reference:refs.daniel})).j.value.reference.status,"unknown")});
 } finally { api.kill("SIGTERM"); }

 console.log(`smart recipient matching: ${passed} checks passed`);
 await db.close();
})().catch(e=>{console.error(e);process.exit(1)});
NODE
