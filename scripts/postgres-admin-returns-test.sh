#!/usr/bin/env bash
# Unclaimed parcels, return-to-sender, centre policies, retention and legal holds (PostgreSQL).
# Disposable database, synthetic staff/students/parcels only, no real mail (nothing is sent; the API runs with mail disabled).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_admin_returns_test_${$}_$(date +%s)"; PORT="${UNIMAIL_RETURNS_TEST_PORT:-$((5100 + ($$ % 300)))}"; URL="postgresql://127.0.0.1/${DB}"; API_PID=""; LOG="$(mktemp -t unimail-returns-api)"
cleanup() { local s=$?; [[ -n "$API_PID" ]] && kill -9 "$API_PID" 2>/dev/null || true; [[ -n "$API_PID" ]] && wait "$API_PID" 2>/dev/null || true; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; [[ $s -ne 0 ]] && tail -40 "$LOG" || true; rm -f "$LOG"; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
psql "$DB" -v ON_ERROR_STOP=1 -q <<'SQL' >/dev/null
INSERT INTO universities (id,code,name,email_domain) VALUES ('u','SYN','Synthetic University','synthetic.test');
INSERT INTO campuses (id,university_id,code,name) VALUES ('c','u','A','Campus A'),('c2','u','B','Campus B');
INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('cc','c','CA','Centre A','Block A','9-5'),('cx','c2','CX','Centre X','Block X','9-5');
INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,storage_kind,capacity) VALUES ('slot1','cc','A',1,1,'M','individual_slot',1),('shelf','cc','A',1,0,'M','shared_shelf',200);
INSERT INTO users (id,email,display_name,status) VALUES
 ('req','req@synthetic.test','Requester','active'),('apr','apr@synthetic.test','Approver','active'),('apr2','apr2@synthetic.test','Approver Two','active'),
 ('out','out@synthetic.test','Other Campus Staff','active'),('pol','pol@synthetic.test','Policy Admin','active'),('ret','ret@synthetic.test','Retention Admin','active'),
 ('s1','s1@student.synthetic.test','Student One','active'),('sx','sx@student.synthetic.test','Student Other Campus','active');
INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('req','counter_staff','cc'),('apr','supervisor','cc'),('apr2','supervisor','cc'),('out','supervisor','cx'),('pol','campus_admin','cc'),('ret','campus_admin','cc');
INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ('req','cc',now()),('apr','cc',now()),('apr2','cc',now()),('out','cx',now()),('pol','cc',now()),('ret','cc',now());
INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('req','c',now()),('apr','c',now()),('apr2','c',now()),('out','c2',now()),('pol','c',now()),('ret','c',now()),('s1','c',now()-interval '1 day'),('sx','c2',now()-interval '1 day');
INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ('s1','S0001','active','c'),('sx','S0009','active','c2');
INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES
 ('g1','req','unclaimed.manage','centre','cc','test','pol'),('g1b','req','return.authorize','centre','cc','test','pol'),
 ('g2','apr','unclaimed.manage','centre','cc','test','pol'),('g3','apr','return.authorize','centre','cc','test','pol'),('g3b','apr2','return.authorize','centre','cc','test','pol'),
 ('g4','out','unclaimed.manage','centre','cx','test','pol'),('g5','out','return.authorize','centre','cx','test','pol'),('g5b','out','legal_hold.manage','centre','cx','test','pol'),('g5c','out','admin.policy.edit','centre','cx','test','pol'),
 ('g6','pol','admin.policy.edit','centre','cc','test','pol'),
 ('g7','ret','retention.view','campus','c','test','pol'),('g8','ret','retention.manage','university','u','test','pol'),('g9','ret','legal_hold.manage','campus','c','test','pol'),('g10','pol','retention.view','centre','cc','test','pol');
SQL
# Synthetic sessions (token = account id); the API resolves them exactly as real sign-ins.
for a in req apr apr2 out pol ret s1; do
  psql "$DB" -v ON_ERROR_STOP=1 -q -c "INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id) VALUES ('acct-$a','$a@login.synthetic.test','disabled','x','$a'); INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at) VALUES (encode(sha256('tok-$a'::bytea),'hex'),'acct-$a',now(),now()+interval '1 day');" >/dev/null
done
UNIMAIL_RUNTIME_PROVIDER=postgres UNIMAIL_POSTGRES_STAGING=true POSTGRES_RUNTIME_URL="$URL" API_PORT="$PORT" UNIMAIL_COOKIE_SECURE=false UNIMAIL_MAIL_TRANSPORT=disabled node backend/dist/backend/src/main.js >"$LOG" 2>&1 & API_PID=$!
for i in {1..100}; do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep .1; done
BASE="http://127.0.0.1:$PORT/api" URL="$URL" node <<'NODE'
const assert=require("node:assert/strict");
const {createPostgresConnection}=require("./backend/dist/backend/src/postgres/connection");
const wf=require("./backend/dist/backend/src/postgres/parcel-workflows");
const rt=require("./backend/dist/backend/src/postgres/returns");
const {purgeClaimEvidence}=require("./backend/dist/backend/src/postgres/claims");
const base=process.env.BASE; let passed=0;
const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
async function call(path,who,body,expected,method){const r=await fetch(base+path,{method:method??(body===undefined?"GET":"POST"),headers:{authorization:`Bearer tok-${who}`,...(body!==undefined?{"content-type":"application/json"}:{})},body:body===undefined?undefined:JSON.stringify(body)});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}if(expected!==undefined)assert.equal(r.status,expected,`${method??""} ${path} as ${who}: ${t}`);return j}
(async()=>{
 const db=createPostgresConnection(process.env.URL); await db.connect();
 const q=(s,a=[])=>db.query(s,a), one=async(s,a=[])=>(await q(s,a)).rows[0], n=async(s,a=[])=>Number((await q(s,a)).rows[0].n);
 const ctx={actorId:"req",campusId:"c",collectionCentreId:"cc",role:"staff",verified:true};
 const ev={method:"student_id_on_label",labelIdentifier:"S0001"};
 let seq=0;
 /** A ready parcel for Student One, made ready `daysAgo` days ago (pickup QR issued). */
 const readyParcel=async(daysAgo,loc="shelf")=>{const p=await wf.registerParcelWithAssignments(db,ctx,{trackingNumber:`RET-${++seq}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Student One",receivedAt:new Date(),studentUserId:"s1",recipientEvidence:ev,storageLocationId:loc});
  await wf.transitionParcel(db,ctx,p.id,"processing"); const r=await wf.markReadyWithConfirmations(db,ctx,p.id,{studentConfirmed:true,locationConfirmed:true,physicallyPresent:true},new Date(Date.now()+30*864e5));
  await q(`UPDATE parcels SET ready_at=now()-($2 * interval '1 day') WHERE id=$1`,[p.id,daysAgo]); return {id:p.id,token:r.credential.token}};
 const allOpen=Array(7).fill({open:"00:00",close:"23:59"});
 const policy=(o={})=>({timeZone:"Asia/Kuala_Lumpur",operatingHours:allOpen,closures:[],holdingPeriodDays:3,gracePeriodDays:0,reminderDays:[1],escalationAfterDays:2,shelfCapacity:null,maxParcelSize:"L",restrictedCategories:[],proxy:{enabled:true,maxValidityDays:7},identification:{allowedMethods:["student_id_card"],requireIdLast4:false,allowQrUnavailableException:false},returnToSender:{enabled:true,approvalReference:"SYN-APPROVAL-2026-01"},...o});

 const old=await readyParcel(20), fresh=await readyParcel(0), old2=await readyParcel(20), old3=await readyParcel(20,"slot1"), race=await readyParcel(20), old4=await readyParcel(20), old5=await readyParcel(20);

 await check("without a saved policy no deadline is assumed and returns are refused",async()=>{
  const v=(await call("/admin/unclaimed","req",undefined,200)).value;
  assert.deepEqual(v.policyMissingCentres,["cc"]); assert.equal(v.remindersBy,"worker");
  const item=v.items.find(i=>i.parcelId===old.id); assert.equal(item.deadline,null); assert.equal(item.overdue,false); assert.equal(item.policyMissing,true);
  const r=await call("/admin/returns","req",{parcelId:old.id,reason:"Uncollected for weeks"},409); assert.match(r.error.message,/no saved collection policy/)});

 await check("invalid policy values are rejected, and only for permitted centres",async()=>{
  await call("/admin/policies","pol",{centreId:"cc",changeNote:"Zero holding",policy:policy({holdingPeriodDays:0})},400);
  const r=await call("/admin/policies","pol",{centreId:"cc",changeNote:"Enable returns without approval",policy:policy({returnToSender:{enabled:true,approvalReference:null}})},400); assert.match(r.error.message,/approval reference/);
  await call("/admin/policies","pol",{centreId:"cc",changeNote:"Backdated",effectiveFrom:new Date(Date.now()-864e5).toISOString(),policy:policy()},400);
  await call("/admin/policies","pol",{centreId:"cc",changeNote:"x",policy:policy()},400);
  await call("/admin/policies","req",{centreId:"cc",changeNote:"Not an admin",policy:policy()},403);
  await call("/admin/policies","pol",{centreId:"cx",changeNote:"Other campus",policy:policy()},403);
  await call("/admin/policies?centreId=cx","pol",undefined,403);
  assert.equal(await n(`SELECT count(*) n FROM centre_policy_versions`),0)});

 await check("a valid policy is versioned, append-only and audited",async()=>{
  const saved=(await call("/admin/policies","pol",{centreId:"cc",changeNote:"Synthetic approved holding period",policy:policy()},201)).value; assert.equal(saved.version,1);
  const list=(await call("/admin/policies","pol",undefined,200)).value; assert.equal(list[0].effective.version,1); assert.ok(list[0].enforcedFields.includes("holdingPeriodDays"));
  assert.ok(await one(`SELECT 1 FROM audit_events WHERE action='policy.changed' AND entity_id=$1 AND actor_id='pol'`,[saved.id]));
  await assert.rejects(q(`UPDATE centre_policy_versions SET change_note='rewritten' WHERE id=$1`,[saved.id]),/append-only/)});

 await check("eligibility: only overdue waiting parcels can enter the return workflow",async()=>{
  const v=(await call("/admin/unclaimed","req",undefined,200)).value;
  assert.equal(v.items.find(i=>i.parcelId===old.id).overdue,true); assert.equal(v.items.find(i=>i.parcelId===fresh.id).overdue,false);
  assert.match((await call("/admin/returns","req",{parcelId:fresh.id,reason:"Too early"},409)).error.message,/within its holding period/);
  const proc=await wf.registerParcel(db,ctx,{trackingNumber:`RET-PROC-${++seq}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"x",receivedAt:new Date()});
  assert.match((await call("/admin/returns","req",{parcelId:proc.id,reason:"Not waiting"},409)).error.message,/Only waiting or on-hold/);
  await call("/admin/returns","req",{parcelId:old.id,reason:"bad"},400)});

 let caseId;
 await check("a request opens one case; a repeat request is refused",async()=>{
  caseId=(await call("/admin/returns","req",{parcelId:old.id,reason:"Uncollected past the approved deadline"},201)).value.id;
  await call("/admin/returns","req",{parcelId:old.id,reason:"Uncollected past the approved deadline"},409);
  assert.equal(await n(`SELECT count(*) n FROM return_cases WHERE parcel_id=$1`,[old.id]),1)});

 await check("concurrent requests for one parcel produce exactly one open case",async()=>{
  const results=await Promise.allSettled(Array.from({length:6},()=>rt.requestReturn(db,"req",{parcelId:race.id,reason:"Concurrent request test"})));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(await n(`SELECT count(*) n FROM return_cases WHERE parcel_id=$1 AND status IN ('review','authorized')`,[race.id]),1)});

 await check("self-approval is refused by the API and by the database",async()=>{
  assert.match((await call(`/admin/returns/${caseId}/authorize`,"req",{note:""},403)).error.message,/second staff member/);
  await assert.rejects(q(`UPDATE return_cases SET status='authorized',authorized_by=requested_by,policy_version_id=(SELECT id FROM centre_policy_versions LIMIT 1),approval_reference='x' WHERE id=$1`,[caseId]),/check constraint/)});

 await check("cross-centre and unpermitted staff are refused",async()=>{
  await call(`/admin/returns/${caseId}/authorize`,"out",{},403);
  await call(`/admin/returns/${caseId}/cancel`,"out",{reason:"not mine"},403);
  await call("/admin/unclaimed?centreId=cc","out",undefined,403);
  const outView=(await call("/admin/unclaimed","out",undefined,200)).value; assert.equal(outView.items.length,0); assert.equal(outView.returns.length,0);
  await call("/admin/returns","out",{parcelId:old2.id,reason:"Other campus request"},403);
  await call("/admin/unclaimed","s1",undefined,403);
  await call(`/admin/returns/${caseId}/authorize`,"pol",{},403)});

 await check("the physical return can't be recorded before authorisation",async()=>{
  assert.match((await call(`/admin/returns/${caseId}/complete`,"req",{carrierReference:"POS-RET-1"},409)).error.message,/must be authorised/)});

 await check("concurrent approvals by two authorisers: exactly one succeeds",async()=>{
  const [a,b]=await Promise.allSettled([rt.authorizeReturn(db,"apr",caseId,"ok"),rt.authorizeReturn(db,"apr2",caseId,"ok")]);
  assert.equal([a,b].filter(r=>r.status==="fulfilled").length,1);
  const c=await one(`SELECT status,authorized_by,policy_version_id,approval_reference FROM return_cases WHERE id=$1`,[caseId]);
  assert.equal(c.status,"authorized"); assert.ok(["apr","apr2"].includes(c.authorized_by)); assert.equal(c.approval_reference,"SYN-APPROVAL-2026-01");
  assert.match((await call(`/admin/returns/${caseId}/authorize`,"apr",{},409)).error.message,/already authorised/)});

 await check("an authorised return blocks the student handover",async()=>{
  await assert.rejects(wf.confirmHandover(db,ctx,{token:old.token,identityConfirmed:true,identityMethod:"student_id_card"}),/authorised for return/);
  assert.equal((await one(`SELECT status FROM parcels WHERE id=$1`,[old.id])).status,"ready")});

 await check("recording the return revokes the pickup QR, cancels collector permission, frees storage and audits",async()=>{
  await q(`INSERT INTO proxy_requests (id,parcel_id,student_user_id,proxy_name,expires_at,status) VALUES ('px1',$1,'s1','Friend',now()+interval '2 days','approved')`,[old.id]);
  const before=await one(`SELECT storage_location_id FROM parcels WHERE id=$1`,[old.id]); assert.equal(before.storage_location_id,"shelf");
  await call(`/admin/returns/${caseId}/complete`,"req",{carrierReference:"x"},400);
  await call(`/admin/returns/${caseId}/complete`,"req",{carrierReference:"POS-RET-0001"},200);
  const p=await one(`SELECT status,storage_location_id,returned_at FROM parcels WHERE id=$1`,[old.id]);
  assert.equal(p.status,"returned"); assert.equal(p.storage_location_id,null); assert.ok(p.returned_at);
  assert.equal(await n(`SELECT count(*) n FROM pickup_credentials WHERE parcel_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL`,[old.id]),0);
  assert.equal((await one(`SELECT status FROM proxy_requests WHERE id='px1'`)).status,"cancelled");
  await assert.rejects(wf.verifyPickup(db,ctx,old.token));
  const c=await one(`SELECT status,returned_by,carrier_reference FROM return_cases WHERE id=$1`,[caseId]); assert.equal(c.status,"returned"); assert.equal(c.carrier_reference,"POS-RET-0001");
  const actions=(await q(`SELECT action FROM audit_events WHERE entity_id=$1 ORDER BY created_at`,[caseId])).rows.map(r=>r.action);
  assert.deepEqual(actions,["return.requested","return.authorized","return.completed"]);
  const events=(await q(`SELECT event_type FROM parcel_events WHERE parcel_id=$1 AND event_type LIKE 'return.%' ORDER BY created_at`,[old.id])).rows.map(r=>r.event_type);
  assert.deepEqual(events,["return.requested","return.authorized","return.completed"]);
  await call(`/admin/returns/${caseId}/complete`,"req",{carrierReference:"POS-RET-0001"},409);
  await call(`/admin/returns/${caseId}/cancel`,"req",{reason:"too late"},409);
  assert.equal(await n(`SELECT count(*) n FROM email_outbox o JOIN notifications x ON x.id=o.notification_id WHERE x.parcel_id=$1 AND x.kind='returned'`,[old.id]),0)});

 await check("an individual slot is released for the next parcel after a return",async()=>{
  const id=(await call("/admin/returns","req",{parcelId:old3.id,reason:"Uncollected past the approved deadline"},201)).value.id;
  await call(`/admin/returns/${id}/authorize`,"apr",{},200); await call(`/admin/returns/${id}/complete`,"req",{carrierReference:"POS-RET-0003"},200);
  const next=await wf.registerParcelWithAssignments(db,ctx,{trackingNumber:`RET-SLOT-${++seq}`,courier:"Synthetic",sizeClass:"M",collectionCentreId:"cc",labelName:"Student One",receivedAt:new Date(),studentUserId:"s1",recipientEvidence:ev,storageLocationId:"slot1"});
  assert.equal((await one(`SELECT storage_location_id FROM parcels WHERE id=$1`,[next.id])).storage_location_id,"slot1")});

 await check("a case under review is closed when the student collects; normal collection still works",async()=>{
  const id=(await call("/admin/returns","req",{parcelId:old2.id,reason:"Uncollected past the approved deadline"},201)).value.id;
  const done=await wf.confirmHandover(db,ctx,{token:old2.token,identityConfirmed:true,identityMethod:"student_id_card"});
  assert.equal(done.status,"collected");
  const c=await one(`SELECT status,cancel_reason FROM return_cases WHERE id=$1`,[id]); assert.equal(c.status,"cancelled"); assert.match(c.cancel_reason,/Collected/);
  const f=await wf.confirmHandover(db,ctx,{token:fresh.token,identityConfirmed:true,identityMethod:"student_id_card"}); assert.equal(f.status,"collected")});

 await check("cancelling is audited and a cancelled case can be reopened",async()=>{
  assert.match((await call("/admin/returns","req",{parcelId:race.id,reason:"Duplicate request"},409)).error.message,/already has an open return case/);
  const open=(await one(`SELECT id FROM return_cases WHERE parcel_id=$1 AND status='review'`,[race.id])).id;
  await call(`/admin/returns/${open}/cancel`,"req",{reason:"Student phoned"},200);
  assert.ok(await one(`SELECT 1 FROM audit_events WHERE action='return.cancelled' AND entity_id=$1`,[open]));
  await call("/admin/returns","req",{parcelId:race.id,reason:"Reopened after no-show"},201)});

 await check("a policy that disables returns after authorisation stops the physical return",async()=>{
  const id=(await call("/admin/returns","req",{parcelId:old4.id,reason:"Uncollected past the approved deadline"},201)).value.id;
  await call(`/admin/returns/${id}/authorize`,"apr",{},200);
  await call("/admin/policies","pol",{centreId:"cc",changeNote:"Returns paused pending review",policy:policy({returnToSender:{enabled:false,approvalReference:null}})},201);
  assert.match((await call(`/admin/returns/${id}/complete`,"req",{carrierReference:"POS-RET-0004"},409)).error.message,/disabled after authorisation/);
  const id5=(await call("/admin/returns","req",{parcelId:old5.id,reason:"Uncollected past the approved deadline"},201)).value.id;
  assert.match((await call(`/admin/returns/${id5}/authorize`,"apr",{},409)).error.message,/isn't enabled by an approved policy/);
  assert.equal((await one(`SELECT status FROM parcels WHERE id=$1`,[old4.id])).status,"ready")});

 await check("retention: scoped view, validated changes, university permission, purge refused",async()=>{
  const v=(await call("/admin/retention","ret",undefined,200)).value; assert.equal(v.purgeEnabled,false); assert.ok(v.preview.find(r=>r.category==="operational_audit").total>0);
  await call("/admin/retention","out",undefined,403);
  await call("/admin/retention/security_audit","ret",{retentionDays:365},400,"PUT");
  await call("/admin/retention/operational_audit","ret",{retentionDays:10},400,"PUT");
  await call("/admin/retention/operational_audit","pol",{retentionDays:365},403,"PUT");
  const after=(await call("/admin/retention/operational_audit","ret",{retentionDays:365,approvalReference:"SYN-RET-2026"},200,"PUT")).value;
  assert.equal(after.find(p=>p.category==="operational_audit").retentionDays,365);
  const before=await n(`SELECT count(*) n FROM audit_events`);
  const r=await call("/admin/retention/purge","ret",{},403); assert.match(r.error.message,/Deletion is disabled/);
  assert.equal(await n(`SELECT count(*) n FROM audit_events`),before+1);
  assert.ok(await one(`SELECT 1 FROM audit_events WHERE action='retention.purge_refused'`))});

 await check("legal holds: scoped creation and release, and held evidence survives the purge",async()=>{
  const hold=(await call("/admin/legal-holds","ret",{scopeType:"parcel",scopeId:old.id,reason:"Synthetic dispute hold"},201)).value;
  await call("/admin/legal-holds","out",{scopeType:"parcel",scopeId:old.id,reason:"Other campus hold"},404);
  await call("/admin/legal-holds","ret",{scopeType:"student",scopeId:"sx",reason:"Other campus student"},404);
  await call("/admin/legal-holds","ret",{scopeType:"student",scopeId:"s1",reason:"Synthetic student hold"},201);
  assert.ok((await call("/admin/retention","ret",undefined,200)).value.holds.some(h=>h.id===hold.id));
  assert.equal((await call("/admin/retention","pol",undefined,200)).value.holds.length,2);
  await q(`INSERT INTO parcel_claims (id,student_user_id,campus_id,parcel_id,tracking_hash,tracking_last4,evidence_type,evidence_reference_hash,evidence_note,status,evidence_purge_after) VALUES
    ('held','s1','c',$1,'h1','0001','courier_app','ref1','held note','approved',now()-interval '1 day'),
    ('free','sx','c2',NULL,'h2','0002','courier_app','ref2','free note','rejected',now()-interval '1 day')`,[old.id]);
  await purgeClaimEvidence(db);
  assert.equal((await one(`SELECT evidence_note FROM parcel_claims WHERE id='held'`)).evidence_note,"held note");
  assert.equal((await one(`SELECT evidence_note FROM parcel_claims WHERE id='free'`)).evidence_note,null);
  await call(`/admin/legal-holds/${hold.id}/release`,"out",undefined,404);
  await call(`/admin/legal-holds/${hold.id}/release`,"ret",{},200); await call(`/admin/legal-holds/${hold.id}/release`,"ret",{},409);
  assert.ok(await one(`SELECT 1 FROM audit_events WHERE action='retention.legal_hold_released' AND entity_id=$1`,[hold.id]))});

 await check("admin/me reports real data classification and unavailable sections",async()=>{
  const me=(await call("/admin/me","pol",undefined,200)).value; assert.equal(me.dataClassification,"synthetic");
  assert.ok(me.unavailable.includes("monitoring.view")&&me.unavailable.includes("analytics.view")&&me.unavailable.includes("admin.identity.manage"))});

 console.log(`postgres-admin-returns: ${passed} checks passed`); await db.end?.(); process.exit(0);
})().catch((e)=>{console.error(e);process.exit(1)});
NODE
