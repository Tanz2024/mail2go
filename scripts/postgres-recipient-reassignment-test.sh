#!/usr/bin/env bash
# Recipient reassignment security (PostgreSQL): corrections, stale pickup QR codes, wrong-recipient
# email and in-app notices, scope, idempotency and races between correction, handover and the mail
# worker. Disposable database, synthetic students and parcels only, no real mail (recording transport).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_reassign_test_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),crypto=require("node:crypto"),{spawn}=require("node:child_process");
const {createPostgresConnection}=require("./backend/dist/backend/src/postgres/connection");
const wf=require("./backend/dist/backend/src/postgres/parcel-workflows");
const {redeemPickupCredential}=require("./backend/dist/backend/src/postgres/credentials");
const {PostgresOutboxWorker}=require("./backend/dist/backend/src/postgres/outbox");
const {createReadRepositories}=require("./backend/dist/backend/src/postgres/repositories");
const url=`postgresql://localhost/${process.argv[2]}`;
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
const rejects=async(p,re)=>{try{await p}catch(e){if(re)assert.match(e.message,re);return}assert.fail("expected a rejection")};
(async()=>{
 const db=createPostgresConnection(url); await db.connect();
 const q=(s,a=[])=>db.query(s,a), one=async(s,a=[])=>(await q(s,a)).rows[0], n=async(s,a=[])=>Number((await q(s,a)).rows[0].n);
 await q(`INSERT INTO universities (id,code,name,email_domain) VALUES ('u','EXU','Synthetic University','synthetic.test');
  INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A'),('c2','u','B','Campus B');
  INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','9–5'),('cc2','c2','CB','Centre B','Block B','9–5');
  INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('loc','cc','A',1,1,'M','shared_shelf',200);
  INSERT INTO users (id,email,display_name,status) VALUES ('sA','a@student.synthetic.test','Student A','active'),('sB','b@student.synthetic.test','Student B','active'),('sX','x@student.synthetic.test','Student X (other campus)','active'),('sI','i@student.synthetic.test','Student I (inactive)','disabled'),('sR','r@student.synthetic.test','Student R (revoked)','active'),('sE','e@student.synthetic.test','Student E (expired membership)','active'),('stA','staff-a@synthetic.test','Staff A','active'),('stB','staff-b@synthetic.test','Staff B','active'),('stS','supervisor@synthetic.test','Supervisor S','active');
  INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('stA','counter_staff','cc'),('stB','supervisor','cc2'),('stS','supervisor','cc');
  INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('stA','cc',now()),('stB','cc2',now()),('stS','cc',now());
  INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('stA','c',now()),('stB','c2',now()),('stS','c',now());
  INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('sA','S0001','active','c'),('sB','S0002','active','c'),('sX','S0003','active','c2'),('sI','S0004','active','c'),('sR','S0005','active','c'),('sE','S0006','active','c');
  INSERT INTO campus_memberships (user_id,campus_id,valid_from,valid_until) VALUES ('sA','c',now()-interval '1 day',NULL),('sB','c',now()-interval '1 day',NULL),('sX','c2',now()-interval '1 day',NULL),('sI','c',now()-interval '1 day',NULL),('sR','c',now()-interval '1 day',NULL),('sE','c',now()-interval '30 days',now()-interval '1 day');
  INSERT INTO eligible_identities (id,university_id,identity_type,identity_number,email,status,source,verified_at,user_id) VALUES ('eR','u','student','S0005','r@student.synthetic.test','revoked','synthetic',now(),'sR');`);
 const ctxA={actorId:"stA",campusId:"c",collectionCentreId:"cc",role:"staff",verified:true}, ctxB={actorId:"stB",campusId:"c2",collectionCentreId:"cc2",role:"staff",verified:true}, ctxS={actorId:"stS",campusId:"c",collectionCentreId:"cc",role:"staff",verified:true};
 // Evidence = the student ID as printed on the label (checked by the server against the directory).
 const NUM={sA:"S0001",sB:"S0002",sX:"S0003",sI:"S0004",sR:"S0005",sE:"S0006",uniq:"U0001",two1:"T0001",two2:"T0002"};
 const ev=(s)=>({method:"student_id_on_label",labelIdentifier:NUM[s]??(s.startsWith("dup")?`D${s.slice(3).padStart(4,"0")}`:"?")});
 const sent=[]; let failNext=false; const worker=new PostgresOutboxWorker(db,{async send(m){if(failNext){failNext=false;throw new Error("synthetic outage")}sent.push(m)}},{baseRetryMs:1});
 const drain=async()=>{while(await worker.processOne()){}};
 let seq=0; const parcel=async(student)=>(await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:`SYN-${++seq}-${crypto.randomBytes(3).toString("hex")}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Synthetic",receivedAt:new Date(),studentUserId:student,recipientEvidence:student?ev(student):undefined,storageLocationId:"loc"})).id;
 const reReady=(id)=>wf.markReadyWithConfirmations(db,ctxA,id,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true},new Date(Date.now()+3600e3));
 const ready=async(id)=>{if((await db.query("SELECT status FROM parcels WHERE id=$1",[id])).rows[0].status==="received")await wf.transitionParcel(db,ctxA,id,"processing");return reReady(id)};
 const INPERSON={method:"in_person_shipment_record",idCardChecked:true,shipmentRecordType:"online_store_order",shipmentReference:"ORDER-2610-778899",recordShowsTrackingAndRecipient:true};
 const REASON="Label misread at intake; confirmed with student ID";
 const mailTo=(to,id)=>sent.filter(m=>m.recipient===to&&(!id||m.subject.includes(id)));

 await check("eligibility of the new student is re-validated (other campus, inactive, revoked registry, expired membership)",async()=>{
  const p=await parcel("sA");
  await rejects(wf.assignRecipient(db,ctxS,p,"sX",{reason:REASON,evidence:ev("sX")}),/not an active, eligible student/);
  await rejects(wf.assignRecipient(db,ctxS,p,"sI",{reason:REASON,evidence:ev("sI")}),/not an active, eligible student/);
  await rejects(wf.assignRecipient(db,ctxS,p,"sR",{reason:REASON,evidence:ev("sR")}),/not an active, eligible student/);
  await rejects(wf.assignRecipient(db,ctxS,p,"sE",{reason:REASON,evidence:ev("sE")}),/not an active, eligible student/);
  assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[p])).student_user_id,"sA")});

 await check("a correction needs a written reason; a first match does not",async()=>{
  const p=await parcel("sA"); await rejects(wf.assignRecipient(db,ctxS,p,"sB",{evidence:ev("sB")}),/correction reason/); await rejects(wf.assignRecipient(db,ctxS,p,"sB",{reason:"short",evidence:ev("sB")}),/correction reason/);
  const u=(await wf.registerParcel(db,ctxA,{trackingNumber:`SYN-UNMATCHED-${seq++}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"?",receivedAt:new Date()})).id;
  assert.equal((await wf.assignRecipient(db,ctxA,u,"sA",{evidence:ev("sA")})).changed,true)});

 await check("1 + 7. corrected before delivery: the former student's pending email is cancelled and never sent; the new student is told",async()=>{
  const p=await parcel("sA"); const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p])).tracking_number;
  assert.equal(await n(`SELECT count(*) n FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1 AND x.student_user_id='sA' AND e.status='pending'`,[p]),1);
  const r=await wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")}); assert.equal(r.emailsSuppressed,1);
  await drain(); assert.equal(mailTo("a@student.synthetic.test",t).length,0); assert.equal(mailTo("b@student.synthetic.test",t).length,1);
  assert.equal((await one(`SELECT e.status,e.last_error_code FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1 AND x.student_user_id='sA'`,[p])).last_error_code,"recipient_corrected")});

 await check("2. corrected after an email was sent: recorded honestly (not recalled); no further mail to the former student",async()=>{
  const p=await parcel("sA"); const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p])).tracking_number; await drain();
  assert.equal(mailTo("a@student.synthetic.test",t).length,1);
  await wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")}); await ready(p); await drain();
  assert.equal(mailTo("a@student.synthetic.test",t).length,1);   // only the one already delivered
  const evt=(await one(`SELECT metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_corrected'`,[p])).metadata;
  assert.equal(evt.emailsAlreadySent,1); assert.equal(evt.emailsSuppressed,0);
  assert.equal((await one(`SELECT e.status FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1 AND x.student_user_id='sA'`,[p])).status,"sent")});

 let oldQr, corrected;
 await check("3. a Ready parcel corrected after QR issue goes back to Processing; every QR is revoked; audit has the full record",async()=>{
  corrected=await parcel("sA"); const r=await ready(corrected); oldQr=r.credential.token; await drain();
  const res=await wf.assignRecipient(db,ctxS,corrected,"sB",{reason:REASON,evidence:ev("sB")});
  assert.deepEqual([res.status,res.previousStatus,res.credentialsRevoked],["processing","ready",1]);
  assert.deepEqual(await one("SELECT status,student_user_id,ready_at FROM parcels WHERE id=$1",[corrected]),{status:"processing",student_user_id:"sB",ready_at:null});
  assert.equal(await n("SELECT count(*) n FROM pickup_credentials WHERE parcel_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL",[corrected]),0);
  const a=await one(`SELECT actor_id,collection_centre_id,created_at,metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_corrected'`,[corrected]);
  assert.equal(a.actor_id,"stS"); assert.equal(a.collection_centre_id,"cc"); assert.ok(a.created_at);
  for(const [k,v] of Object.entries({previousStudentId:"sA",studentUserId:"sB",reason:REASON,previousStatus:"ready",status:"processing",credentialsRevoked:1,reverificationRequired:true})) assert.deepEqual(a.metadata[k],v,k);
  assert.ok(!JSON.stringify(a.metadata).includes("@"),"no email addresses in the audit record")});

 await check("4 + 5. the old QR neither verifies nor completes a handover — even if its revocation were undone",async()=>{
  await rejects(wf.verifyPickup(db,ctxA,oldQr)); await rejects(wf.confirmHandover(db,ctxA,{token:oldQr,identityConfirmed:true,identityMethod:"student_id_card"}));
  // Defence in depth: un-revoke the old code and make the parcel Ready under B; ownership still blocks it.
  const r=await ready(corrected);
  // (The schema allows one active credential per parcel, so B's is parked while A's is revived.)
  await q("UPDATE pickup_credentials SET revoked_at=now() WHERE student_user_id='sB' AND parcel_id=$1",[corrected]);
  await q("UPDATE pickup_credentials SET revoked_at=NULL WHERE student_user_id='sA' AND parcel_id=$1",[corrected]);
  await rejects(wf.verifyPickup(db,ctxA,oldQr),/invalid/); await rejects(wf.confirmHandover(db,ctxA,{token:oldQr,identityConfirmed:true,identityMethod:"student_id_card"}));
  await rejects(redeemPickupCredential(db,{token:oldQr,staffUserId:"stA",identityMethod:"student_id_card",collectionCentreId:"cc"}),/current recipient|invalid/);
  assert.equal((await one("SELECT status FROM parcels WHERE id=$1",[corrected])).status,"ready");
  await q("UPDATE pickup_credentials SET revoked_at=now() WHERE student_user_id='sA' AND parcel_id=$1",[corrected]);
  await q("UPDATE pickup_credentials SET revoked_at=NULL WHERE student_user_id='sB' AND parcel_id=$1",[corrected]);
  corrected={id:corrected,newQr:r.credential.token}});

 await check("6. the new student gets a QR (and a Ready email) only after fresh readiness confirmation, and it works",async()=>{
  const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[corrected.id])).tracking_number; await drain();
  assert.equal(mailTo("b@student.synthetic.test",t).filter(m=>/ready/i.test(m.subject)).length,1);
  assert.equal(mailTo("a@student.synthetic.test",t).filter(m=>/ready/i.test(m.subject)).length,1);   // A's Ready mail went out BEFORE the correction
  // Ready email for B was queued only by the second markReady: the outbox shows its creation after the correction.
  const order=await one(`SELECT (SELECT min(e.created_at) FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1 AND x.student_user_id='sB' AND x.kind='ready') > (SELECT created_at FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_corrected') AS ok`,[corrected.id]); assert.equal(order.ok,true);
  assert.equal((await wf.verifyPickup(db,ctxA,corrected.newQr)).studentUserId,"sB");
  await wf.confirmHandover(db,ctxA,{token:corrected.newQr,identityConfirmed:true,identityMethod:"student_id_card"});
  assert.equal((await one("SELECT student_user_id FROM handover_records WHERE parcel_id=$1",[corrected.id])).student_user_id,"sB")});

 await check("10. collected (and returned) parcels can't be reassigned",async()=>{
  await rejects(wf.assignRecipient(db,ctxS,corrected.id,"sA",{reason:REASON,evidence:ev("sA")}),/Collected or returned/);
  const p=await parcel("sA"); await q("UPDATE parcels SET status='returned' WHERE id=$1",[p]); await rejects(wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")}),/Collected or returned/)});

 await check("9. staff of another centre/campus — or a non-staff context — can't reassign",async()=>{
  const p=await parcel("sA");
  await rejects(wf.assignRecipient(db,ctxB,p,"sB",{reason:REASON,evidence:ev("sB")}),/outside the authorized scope/);
  await rejects(wf.assignRecipient(db,{...ctxA,collectionCentreId:"cc2"},p,"sB",{reason:REASON,evidence:ev("sB")}),/outside the authorized scope/);
  await rejects(wf.assignRecipient(db,{actorId:"sA",campusId:"c",role:"student",verified:true},p,"sB",{reason:REASON,evidence:ev("sB")}),/staff context/);
  await rejects(wf.assignRecipient(db,{...ctxA,verified:false},p,"sB",{reason:REASON,evidence:ev("sB")}),/Trusted authorization/);
  assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[p])).student_user_id,"sA")});

 await check("11. duplicate requests are safe: same student is a no-op; a repeated correction changes nothing more",async()=>{
  const p=await parcel("sA"); const evt=await n("SELECT count(*) n FROM parcel_events WHERE parcel_id=$1",[p]);
  assert.equal((await wf.assignRecipient(db,ctxS,p,"sA",{evidence:ev("sA")})).changed,false); assert.equal(await n("SELECT count(*) n FROM parcel_events WHERE parcel_id=$1",[p]),evt);
  const rs=await Promise.allSettled(Array.from({length:5},()=>wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")})));
  assert.equal(rs.filter(r=>r.status==="fulfilled"&&r.value.changed).length,1); assert.equal(rs.filter(r=>r.status==="fulfilled"&&!r.value.changed).length,4);
  assert.equal(await n("SELECT count(*) n FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_corrected'",[p]),1);
  assert.equal(await n(`SELECT count(*) n FROM notifications WHERE parcel_id=$1 AND student_user_id='sB' AND kind='received'`,[p]),1)});

 await check("in-flight email: a row already leased by a worker is cancelled by the correction and not sent",async()=>{
  const p=await parcel("sA"); const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p])).tracking_number;
  // Simulate the worker having claimed the row but not yet sent it.
  await q(`UPDATE email_outbox e SET status='leased',lease_token='synthetic-lease',lease_expires_at=now()+interval '1 minute' FROM notifications x WHERE x.id=e.notification_id AND x.parcel_id=$1`,[p]);
  await wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")});
  assert.equal((await one(`SELECT e.status FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1 AND x.student_user_id='sA'`,[p])).status,"cancelled");
  await drain(); assert.equal(mailTo("a@student.synthetic.test",t).length,0)});

 await check("delivery boundary: an email whose parcel changed hands (or a Ready email for a parcel no longer Ready) is dropped at send time",async()=>{
  const p=await parcel("sA"); const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p])).tracking_number;
  await q("UPDATE parcels SET student_user_id='sB' WHERE id=$1",[p]);   // a change that bypassed suppression
  await drain(); assert.equal(mailTo("a@student.synthetic.test",t).length,0);
  assert.equal((await one(`SELECT e.last_error_code FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1 AND x.student_user_id='sA'`,[p])).last_error_code,"obsolete_at_delivery");
  const p2=await parcel("sA"); await drain(); const t2=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p2])).tracking_number;
  await ready(p2); await q("UPDATE parcels SET status='processing' WHERE id=$1",[p2]); await drain();
  assert.equal(mailTo("a@student.synthetic.test",t2).filter(m=>/ready/i.test(m.subject)).length,0)});

 await check("retry after an outage still re-checks ownership before sending",async()=>{
  const p=await parcel("sA"); const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p])).tracking_number;
  failNext=true; await worker.processOne(); assert.equal((await one(`SELECT e.status FROM email_outbox e JOIN notifications x ON x.id=e.notification_id WHERE x.parcel_id=$1`,[p])).status,"pending");
  await wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")}); await new Promise(r=>setTimeout(r,20)); await drain();
  assert.equal(mailTo("a@student.synthetic.test",t).length,0)});

 // ---------------------------------------------------------------- authorization policy and ownership evidence
 await check("supervisor-only: counter staff can't change an assigned recipient (Ready or not); a supervisor can; wrong first pick is fixed by a supervisor",async()=>{
  const p=await parcel("sA");   // counter staff matched it (wrong pick)
  await rejects(wf.assignRecipient(db,ctxA,p,"sB",{reason:REASON,evidence:ev("sB")}),/Only a supervisor/);
  const r=await parcel("sA"); await ready(r);
  await rejects(wf.assignRecipient(db,ctxA,r,"sB",{reason:REASON,evidence:ev("sB")}),/Only a supervisor/);
  assert.equal((await one("SELECT status,student_user_id FROM parcels WHERE id=$1",[r])).student_user_id,"sA");
  await rejects(wf.assignRecipient(db,ctxB,p,"sB",{reason:REASON,evidence:ev("sB")}),/outside the authorized scope/);   // a supervisor elsewhere
  assert.equal((await wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")})).changed,true);
  const rr=await wf.assignRecipient(db,ctxS,r,"sB",{reason:REASON,evidence:ev("sB")}); assert.equal(rr.status,"processing");   // Ready → fresh verification
  // Counter staff may still match a previously UNMATCHED parcel, with evidence.
  const u=(await wf.registerParcel(db,ctxA,{trackingNumber:`SYN-UM-${seq++}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"A Name",receivedAt:new Date()})).id;
  assert.equal((await wf.assignRecipient(db,ctxA,u,"sA",{evidence:INPERSON})).changed,true);
  const im=(await one(`SELECT metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_changed'`,[u])).metadata;
  assert.deepEqual([im.recipientEvidence,im.idCardChecked,im.shipmentRecordType],["in_person_shipment_record",true,"online_store_order"]); assert.match(im.shipmentReferenceHash,/^[0-9a-f]{16}$/); assert.ok(!JSON.stringify(im).includes("778899"),"reference not stored in clear")});

 await check("ownership evidence is mandatory: none, or a name selection, is refused — on assignment and at registration",async()=>{
  const u=(await wf.registerParcel(db,ctxA,{trackingNumber:`SYN-UM-${seq++}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"A Name",receivedAt:new Date()})).id;
  for(const evidence of [undefined,{},{method:""},{method:"name"},{method:"manual_name_selection"},{method:"student_id_card_checked"}]) await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence}),/A name alone is not enough/);
  // A label identifier is required and must match the SELECTED student's directory record.
  await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"student_id_on_label"}}),/exactly as printed/);
  await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"student_id_on_label",labelIdentifier:"S0002"}}),/doesn't match the selected student/);
  await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"university_email_on_label",labelIdentifier:"b@student.synthetic.test"}}),/doesn't match the selected student/);
  // An ID card on its own, or a shipment record without the tracking/recipient confirmation, is not ownership.
  await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"in_person_shipment_record",idCardChecked:true}}),/shipment record/);
  await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"in_person_shipment_record",idCardChecked:true,shipmentRecordType:"courier_app",shipmentReference:"SHOPEE-123456"}}),/shipment record/);
  await rejects(wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"in_person_shipment_record",shipmentRecordType:"courier_app",shipmentReference:"SHOPEE-123456",recordShowsTrackingAndRecipient:true}}),/shipment record/);
  assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[u])).student_user_id,null);
  // Email on the label (case-insensitive) is accepted; nothing personal is written to the audit record.
  assert.equal((await wf.assignRecipient(db,ctxA,u,"sA",{evidence:{method:"university_email_on_label",labelIdentifier:"A@Student.Synthetic.Test"}})).changed,true);
  const m=(await one(`SELECT metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_changed'`,[u])).metadata;
  assert.deepEqual([m.recipientEvidence,m.labelIdentifierMatched],["university_email_on_label",true]); assert.ok(!JSON.stringify(m).includes("@"));
  await rejects(wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:`SYN-NE-${seq++}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Student A",receivedAt:new Date(),studentUserId:"sA"}),/A name alone is not enough/);
  assert.equal(await n("SELECT count(*) n FROM parcels WHERE tracking_number LIKE 'SYN-NE-%'"),0);
  const reg=await one(`SELECT metadata->>'recipientEvidence' AS e FROM audit_events WHERE action='parcel.registered' AND metadata->>'studentUserId'='sA' ORDER BY created_at DESC LIMIT 1`); assert.equal(reg.e,"student_id_on_label")});

 await check("unmatched registration: saved, no student email, no QR, can't be processed until verified",async()=>{
  const before=await n("SELECT count(*) n FROM email_outbox");
  const u=(await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:`SYN-UNM-${seq++}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Muhammad Amir",receivedAt:new Date(),storageLocationId:"loc"})).id;
  assert.equal((await one("SELECT student_user_id,status FROM parcels WHERE id=$1",[u])).student_user_id,null);
  assert.equal(await n("SELECT count(*) n FROM email_outbox"),before);
  await rejects(wf.transitionParcel(db,ctxA,u,"processing"),/Match this parcel/);
  await rejects(wf.markReadyWithConfirmations(db,ctxA,u,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true},new Date(Date.now()+3600e3)),/not eligible/);
  assert.equal(await n("SELECT count(*) n FROM pickup_credentials WHERE parcel_id=$1",[u]),0)});

 await check("CSV / batch import: unique, 2 and 100 identical names never auto-assign; only a matching student ID does; a forged report can't bypass it",async()=>{
  const {previewImport,commitImport}=require("./backend/dist/backend/src/postgres/import");
  // 100 students called "Muhammad Amir", 2 called "Nur Aina", one "Siti Unique".
  const rows=[]; for(let i=0;i<100;i++) rows.push([`dup${i}`,`D${String(i).padStart(4,"0")}`,"Muhammad Amir"]); rows.push(["two1","T0001","Nur Aina"],["two2","T0002","Nur Aina"],["uniq","U0001","Siti Unique"]);
  for(const [id,num,name] of rows){await q("INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')",[id,`${id}@student.synthetic.test`,name]);await q("INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ($1,$2,'active','c')",[id,num]);await q("INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,'c',now())",[id])}
  const outBefore=await n("SELECT count(*) n FROM email_outbox"), ntfBefore=await n("SELECT count(*) n FROM notifications");
  const csv=["tracking,courier,size,student id,name","CSVDUP0001,Pos Laju,M,,Muhammad Amir","CSVTWO0001,Pos Laju,M,,Nur Aina","CSVUNQ0001,Pos Laju,M,,Siti Unique","CSVIDS0001,Pos Laju,M,U0001,Siti Unique","CSVIDX0001,Pos Laju,M,T0001,Siti Unique","CSVNON0001,Pos Laju,M,,"].join("\n");
  const report=await previewImport(db,ctxA,csv); const by=Object.fromEntries(report.rows.map(r=>[r.trackingNumber,r]));
  for(const t of ["CSVDUP0001","CSVTWO0001","CSVUNQ0001","CSVIDX0001"]) { assert.equal(by[t].outcome,"exception",t); assert.equal(by[t].studentId,null,t); }
  assert.match(by.CSVDUP0001.reason,/100 students share this name/); assert.match(by.CSVUNQ0001.reason,/name only/); assert.match(by.CSVIDX0001.reason,/different name/);
  assert.equal(by.CSVIDS0001.outcome,"imported"); assert.equal(by.CSVIDS0001.studentId,"uniq");
  // Forge the report: claim the name-only row was matched.
  const forged={...report,rows:report.rows.map(r=>r.trackingNumber==="CSVUNQ0001"?{...r,outcome:"imported",studentId:"uniq"}:r.trackingNumber==="CSVDUP0001"?{...r,outcome:"imported",studentId:"dup7",studentNumber:"D0001"}:r)};
  const res=await commitImport(db,ctxA,{csv,report:forged});
  const owner=async(t)=>(await one("SELECT student_user_id FROM parcels WHERE tracking_number=$1",[t])).student_user_id;
  assert.equal(await owner("CSVUNQ0001"),null); assert.equal(await owner("CSVDUP0001"),null); assert.equal(await owner("CSVTWO0001"),null); assert.equal(await owner("CSVIDX0001"),null);
  assert.equal(await owner("CSVIDS0001"),"uniq");
  // Only the ID-verified parcel produced a student notification/email.
  assert.equal(await n("SELECT count(*) n FROM notifications")-ntfBefore,1); assert.equal(await n("SELECT count(*) n FROM email_outbox")-outBefore,1);
  assert.equal((await one(`SELECT metadata->>'recipientEvidence' AS e FROM parcel_events pe JOIN parcels p ON p.id=pe.parcel_id WHERE p.tracking_number='CSVIDS0001' AND event_type='parcel.registered'`)).e,"student_id_on_label");
  assert.ok(res.report.rows.find(r=>r.trackingNumber==="CSVUNQ0001").outcome==="exception")});

 await check("100 identical names: staff save as unmatched and move on; matching later needs ID evidence, and a counter-staff wrong pick can't be silently swapped",async()=>{
  const t=`SYN-AMIR-${seq++}`; const u=(await wf.registerParcelWithAssignments(db,ctxA,{trackingNumber:t,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Muhammad Amir",receivedAt:new Date(),storageLocationId:"loc"})).id;
  assert.equal(await n("SELECT count(*) n FROM notifications WHERE parcel_id=$1",[u]),0);
  // The student comes to the counter with their card: matched with evidence; only now is anyone notified.
  await wf.assignRecipient(db,ctxA,u,"dup42",{evidence:INPERSON});
  assert.equal(await n("SELECT count(*) n FROM notifications WHERE parcel_id=$1 AND student_user_id='dup42'",[u]),1);
  await rejects(wf.assignRecipient(db,ctxA,u,"dup43",{evidence:INPERSON,reason:REASON}),/Only a supervisor/)});

 // ---------------------------------------------------------------- what students can see (real API)
 await check("8. the former student no longer sees the parcel or its notices; the new student never sees the former student's",async()=>{
  const p=await parcel("sA"); await wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")});
  const repos=createReadRepositories(db);
  const a=await repos.studentSnapshot("sA","c"), b=await repos.studentSnapshot("sB","c");
  assert.ok(!a.parcels.some(x=>x.id===p)); assert.ok(!a.notifications.some(x=>x.parcelId===p));
  assert.ok(b.parcels.some(x=>x.id===p)); assert.ok(b.notifications.filter(x=>x.parcelId===p).every(x=>x.studentId==="sB"&&(!x.email||x.email.to==="b@student.synthetic.test")));
  assert.equal(await n("SELECT count(*) n FROM notifications WHERE parcel_id=$1 AND student_user_id='sA'",[p]),1);   // kept for audit
  // HTTP, as the students' browsers see it.
  const port=7400+(process.pid%300); const tokens={};
  for(const s of ["sA","sB","stA"]){tokens[s]=crypto.randomBytes(24).toString("hex");await q(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) SELECT 'acct-'||id,email,'!x',CASE WHEN id LIKE 'st%' AND id NOT IN ('sA','sB') THEN 'staff' ELSE 'student' END,id,false FROM users WHERE id=$1 ON CONFLICT DO NOTHING`,[s]);await q(`INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at) VALUES ($1,$2,now(),now()+interval '1 hour')`,[crypto.createHash("sha256").update(tokens[s]).digest("hex"),`acct-${s}`])}
  const api=spawn(process.execPath,["backend/dist/backend/src/main.js"],{env:{...process.env,UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,API_PORT:String(port),UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_MAIL_TRANSPORT:"disabled"},stdio:"ignore"});
  try{
   const B=`http://127.0.0.1:${port}/api`; for(let i=0;i<100;i++){try{if((await fetch(`${B}/health`)).ok)break}catch{} await new Promise(r=>setTimeout(r,100))}
   const get=async(s,path)=>(await fetch(B+path,{headers:{authorization:`Bearer ${tokens[s]}`}})).json();
   assert.ok(!(await get("sA","/student/notifications")).some(x=>x.parcelId===p));
   assert.ok(!(await get("sA","/student/parcels")).some(x=>x.id===p));
   assert.ok((await get("sB","/student/notifications")).filter(x=>x.parcelId===p).every(x=>x.studentId==="sB"));
   const credA=await fetch(`${B}/student/parcels/${p}/credential`,{method:"POST",headers:{authorization:`Bearer ${tokens.sA}`}}); assert.equal(credA.status,404);
   // Direct API calls by counter staff: no evidence → refused; a correction → refused (supervisor-only).
   const post=(path,body)=>fetch(B+path,{method:"POST",headers:{authorization:`Bearer ${tokens.stA}`,"content-type":"application/json"},body:JSON.stringify(body)});
   const reg=await post("/staff/parcels",{trackingNumber:`HTTPNOEV${seq++}`,courier:"Synthetic",size:"M",labelName:"Student A",studentId:"sA"}); assert.ok(reg.status>=400,`register without evidence: ${reg.status}`);
   const ok=await post("/staff/parcels",{trackingNumber:`HTTPEV${seq++}`,courier:"Synthetic",size:"M",labelName:"Student A",studentId:"sA",recipientEvidence:ev("sA")}); assert.equal(ok.status,201);
   const pid=(await ok.json()).value.parcel.id;
   const fix=await post(`/staff/parcels/${pid}/recipient`,{studentId:"sB",reason:REASON,recipientEvidence:ev("sB")}); assert.equal(fix.status,403); assert.match((await fix.json()).error.message,/supervisor/);
   assert.equal((await one("SELECT student_user_id FROM parcels WHERE id=$1",[pid])).student_user_id,"sA");
  } finally { api.kill("SIGTERM"); }});

 await check("12. races: correction vs. handover vs. mail worker never leave inconsistent ownership",async()=>{
  const wins={handover:0,correction:0};
  for(let i=0;i<12;i++){
   const p=await parcel("sA"); const qr=(await ready(p)).credential.token; const t=(await one("SELECT tracking_number FROM parcels WHERE id=$1",[p])).tracking_number;
   // Alternate which side gets a head start so both outcomes are exercised under contention.
   const delay=(ms,f)=>new Promise(r=>setTimeout(r,ms)).then(f);
   const handP=delay(i%2?0:25,()=>wf.confirmHandover(db,ctxA,{token:qr,identityConfirmed:true,identityMethod:"student_id_card"}));
   const fixP=delay(i%2?25:0,()=>wf.assignRecipient(db,ctxS,p,"sB",{reason:REASON,evidence:ev("sB")}));
   const [fix,hand]=await Promise.allSettled([fixP,handP,worker.processOne(),worker.processOne()]);
   const row=await one("SELECT status,student_user_id FROM parcels WHERE id=$1",[p]);
   wins[hand.status==="fulfilled"?"handover":"correction"]++;
   if(hand.status==="fulfilled"){ assert.equal(fix.status,"rejected"); assert.deepEqual(row,{status:"collected",student_user_id:"sA"}); assert.equal((await one("SELECT student_user_id FROM handover_records WHERE parcel_id=$1",[p])).student_user_id,"sA"); }
   else { assert.equal(fix.status,"fulfilled"); assert.deepEqual(row,{status:"processing",student_user_id:"sB"}); assert.equal(await n("SELECT count(*) n FROM handover_records WHERE parcel_id=$1",[p]),0); }
   // Whoever won, a handover record always matches the credential's student.
   assert.equal(await n("SELECT count(*) n FROM handover_records h JOIN pickup_credentials pc ON pc.id=h.credential_id WHERE h.parcel_id=$1 AND pc.student_user_id<>h.student_user_id",[p]),0);
   await drain();
   if(fix.status==="fulfilled") assert.equal(mailTo("a@student.synthetic.test",t).filter(m=>/collected/i.test(m.subject)).length,0);
  }
  console.log(`    (race outcomes: handover won ${wins.handover}, correction won ${wins.correction})`);
  assert.ok(wins.handover>0&&wins.correction>0,"both race outcomes must be exercised");});

 await check("existing flows unchanged: register → match → shelf → ready → QR handover; hold/release",async()=>{
  const p=await parcel("sA"); const r=await ready(p); await wf.placeOnHold(db,ctxA,p,"other"); await rejects(wf.verifyPickup(db,ctxA,r.credential.token));
  await wf.releaseHold(db,ctxA,p); const r2=await wf.markReadyWithConfirmations(db,ctxA,p,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true},new Date(Date.now()+3600e3));
  await wf.confirmHandover(db,ctxA,{token:r2.credential.token,identityConfirmed:true,identityMethod:"student_id_card"});
  assert.equal((await one("SELECT status FROM parcels WHERE id=$1",[p])).status,"collected")});

 console.log(`recipient reassignment: ${passed} checks passed`);
 await db.close();
})().catch(async e=>{console.error(e);process.exit(1)});
NODE
