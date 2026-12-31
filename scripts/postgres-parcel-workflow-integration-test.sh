#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"

: "${UNIMAIL_PG_TEST_DB:?Set an explicitly disposable database name}"
case "$UNIMAIL_PG_TEST_DB" in unimail_phase2a8_test_*) ;; *) echo "Refusing database cleanup: name must begin unimail_phase2a8_test_" >&2; exit 1 ;; esac
if ! createdb "$UNIMAIL_PG_TEST_DB"; then echo "Refusing to reuse existing database: $UNIMAIL_PG_TEST_DB" >&2; exit 1; fi
created=1
cleanup() { local status=$?; if (( created )); then dropdb "$UNIMAIL_PG_TEST_DB" >/dev/null 2>&1 || { echo "cleanup failed: $UNIMAIL_PG_TEST_DB" >&2; (( status == 0 )) && status=1; }; fi; exit "$status"; }
trap cleanup EXIT
for migration in backend/prisma/migrations-postgres/*/migration.sql; do psql "$UNIMAIL_PG_TEST_DB" -v ON_ERROR_STOP=1 -f "$migration" >/dev/null; done
POSTGRES_WORKFLOW_TEST_URL="postgresql://localhost/$UNIMAIL_PG_TEST_DB" node - <<'NODE'
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { markReadyAndIssueCredential, confirmHandover, verifyPickup } = require('./backend/dist/backend/src/postgres/parcel-workflows');
const { createPostgresConnection } = require('./backend/dist/backend/src/postgres/connection');
const { hashPickupToken } = require('./backend/dist/backend/src/postgres/credentials');
const url = process.env.POSTGRES_WORKFLOW_TEST_URL;
const staff = { actorId:'staff-1', campusId:'campus-1', collectionCentreId:'centre-1', role:'staff', verified:true };
const ready = async () => { const db = createPostgresConnection(url); await db.connect(); try { return await markReadyAndIssueCredential(db, staff, 'parcel-1', new Date(Date.now()+3600000)); } finally { await db.close(); } };
const handover = async (input) => { const db = createPostgresConnection(url); await db.connect(); try { return await confirmHandover(db, staff, input); } finally { await db.close(); } };
(async()=>{
  const pool = new Pool({ connectionString:url });
  await pool.query("INSERT INTO universities VALUES ('uni-1','SYN','Synthetic','synthetic.invalid')");
  await pool.query("INSERT INTO campuses VALUES ('campus-1','uni-1','SYN','Synthetic Campus')");
  await pool.query("INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ('centre-1','campus-1','C1','Synthetic Centre','nowhere','always')");
  await pool.query("INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class) VALUES ('slot-1','centre-1','A',1,1,'L')");
  await pool.query("INSERT INTO users (id,email,display_name) VALUES ('student-1','student@synthetic.invalid','Student'),('staff-1','staff@synthetic.invalid','Staff')");
  await pool.query("INSERT INTO student_profiles (user_id,student_number,current_status) VALUES ('student-1','SYN-1','active')");
  await pool.query("INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ('staff-1','parcel_officer','centre-1')");
  await pool.query("INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ('student-1','campus-1',now()),('staff-1','campus-1',now())");
  await pool.query("INSERT INTO parcels (id,tracking_number,courier,size_class,collection_centre_id,label_name,status,student_user_id,storage_location_id,received_at,updated_at) VALUES ('parcel-1','SYN-TRACK','Other','L','centre-1','Student','processing','student-1','slot-1',now(),now())");

  const first = await ready(); assert.equal(first.status,'ready');
  assert.equal((await pool.query("SELECT count(*) FROM pickup_credentials WHERE parcel_id='parcel-1' AND revoked_at IS NULL AND redeemed_at IS NULL")).rows[0].count,'1');
  assert.equal((await pool.query("SELECT count(*) FROM parcel_events WHERE parcel_id='parcel-1' AND event_type='parcel.ready'")).rows[0].count,'1');
  assert.equal((await pool.query("SELECT count(*) FROM audit_events WHERE entity_id='parcel-1' AND action='parcel.ready'")).rows[0].count,'1');
  assert.equal((await pool.query("SELECT count(*) FROM pickup_credentials WHERE token_hash=$1",[first.credential.token])).rows[0].count,'0');
  assert.equal((await pool.query("SELECT token_hash FROM pickup_credentials WHERE id=$1",[first.credential.credentialId])).rows[0].token_hash,hashPickupToken(first.credential.token));

  await assert.rejects(ready); assert.equal((await pool.query("SELECT status FROM parcels WHERE id='parcel-1'")).rows[0].status,'ready');
  await pool.query("UPDATE parcels SET status='processing',ready_at=NULL WHERE id='parcel-1'");
  await pool.query("CREATE OR REPLACE FUNCTION fail_credential() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic credential failure'; END $$");
  await pool.query("CREATE TRIGGER fail_credential_trigger BEFORE INSERT ON pickup_credentials FOR EACH ROW EXECUTE FUNCTION fail_credential()");
  await assert.rejects(ready); assert.equal((await pool.query("SELECT status FROM parcels WHERE id='parcel-1'")).rows[0].status,'processing');
  await pool.query("DROP TRIGGER fail_credential_trigger ON pickup_credentials; DROP FUNCTION fail_credential()");
  const concurrent = await Promise.allSettled([ready(),ready()]); assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1); assert.equal((await pool.query("SELECT count(*) FROM pickup_credentials WHERE parcel_id='parcel-1' AND revoked_at IS NULL AND redeemed_at IS NULL")).rows[0].count,'1');
  const token = first.credential.token;
  const verifyDb = createPostgresConnection(url); await verifyDb.connect(); await assert.rejects(verifyPickup(verifyDb,staff,token)); await verifyDb.close();
  // Restore a valid ready credential for handover and prove verification alone does not collect.
  await pool.query("UPDATE parcels SET status='processing',ready_at=NULL,storage_location_id='slot-1' WHERE id='parcel-1'; DELETE FROM pickup_credentials WHERE parcel_id='parcel-1';");
  const second = await ready(); const verifyConnection = createPostgresConnection(url); await verifyConnection.connect(); await verifyPickup(verifyConnection,staff,second.credential.token); assert.equal((await pool.query("SELECT status FROM parcels WHERE id='parcel-1'")).rows[0].status,'ready'); await verifyConnection.close();
  await assert.rejects(handover({token:second.credential.token,identityConfirmed:false,identityMethod:'student_id_card'}));
  await handover({token:second.credential.token,identityConfirmed:true,identityMethod:'student_id_card'});
  assert.equal((await pool.query("SELECT status FROM parcels WHERE id='parcel-1'")).rows[0].status,'collected');
  await assert.rejects(handover({token:second.credential.token,identityConfirmed:true,identityMethod:'student_id_card'}));
  await pool.end(); console.log('PostgreSQL parcel workflow integration passed: atomic readiness, rollback, concurrency, QR verification, handover and replay protection');
})().catch(error=>{ console.error(error); process.exitCode=1; });
NODE
