// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresConnection, type PostgresConnection } from "../../backend/src/postgres/connection";
import { PostgresRateLimitStore } from "../../backend/src/postgres/rate-limit";
import { assignStorage } from "../../backend/src/postgres/parcel-workflows";
import { hashKey, type RateLimitRule } from "../../backend/src/rate-limit";
import { PostgresOutboxWorker, type OutboxMessage } from "../../backend/src/postgres/outbox";

/**
 * Runs only through scripts/postgres-university-integration-test.sh, which
 * creates and drops a disposable database. Skipped (not passed) otherwise.
 */
const URL = process.env.POSTGRES_UNIVERSITY_TEST_URL;
const run = describe.skipIf(!URL);

run("PostgreSQL university operations (migration 0006)", () => {
  let a: PostgresConnection;
  let b: PostgresConnection;

  beforeAll(async () => {
    // Two independent pools stand in for two API instances on different hosts.
    a = createPostgresConnection(URL);
    b = createPostgresConnection(URL);
    await a.connect();
    await b.connect();
    await a.query(`INSERT INTO universities (id, code, name, email_domain) VALUES ('uni-syn','SYN','Synthetic University','synthetic.example')`);
    await a.query(`INSERT INTO campuses (id, university_id, code, name) VALUES ('campus-syn','uni-syn','C1','Synthetic Campus')`);
    await a.query(`INSERT INTO collection_centres (id, campus_id, code, name, address, hours) VALUES ('centre-syn','campus-syn','PC','Synthetic Centre','Synthetic address','Synthetic hours')`);
    await a.query(`INSERT INTO parcels (id, tracking_number, courier, size_class, collection_centre_id, status, label_name, received_at) VALUES ('p-syn','SYN0001','Other','S','centre-syn','ready','Synthetic', now())`);
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  it("enforces one shared limit across independent instances under concurrency", async () => {
    const rule: RateLimitRule = { name: "pg.concurrency", limit: 25, windowMs: 60_000 };
    const key = hashKey(rule, "synthetic-account");
    const ra = new PostgresRateLimitStore(a);
    const rb = new PostgresRateLimitStore(b);
    const now = Math.floor(Date.now() / 60_000) * 60_000 + 1000; // early in a window: previous window weight ~1, but it's empty
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => (i % 2 ? rb : ra).hit(key, rule, now)));
    expect(results.filter((r) => r.allowed)).toHaveLength(25);
    expect(results.filter((r) => !r.allowed).every((r) => r.retryAfterMs > 0)).toBe(true);
    const stored = await a.query<{ count: number }>("SELECT count FROM rate_limit_counters WHERE key = $1", [key]);
    expect(Number(stored.rows[0].count)).toBe(25);
    // Keys are hashed: no raw identifier is stored.
    expect(key).not.toContain("synthetic-account");
    expect((await ra.peek(key, rule, now)).allowed).toBe(false);
  });

  it("carries the previous window into the sliding estimate", async () => {
    const rule: RateLimitRule = { name: "pg.sliding", limit: 10, windowMs: 60_000 };
    const key = hashKey(rule, "x");
    const store = new PostgresRateLimitStore(a);
    const w = Math.floor(Date.now() / 60_000) * 60_000;
    for (let i = 0; i < 10; i++) await store.hit(key, rule, w + 59_000);
    // 10% into the next window, ~90% of the previous count still applies.
    expect((await store.hit(key, rule, w + 60_000 + 6_000)).allowed).toBe(true);
    expect((await store.hit(key, rule, w + 60_000 + 6_000)).allowed).toBe(false);
  });

  it("keeps security events and policy versions append-only", async () => {
    await a.query(`INSERT INTO security_events (id, action, detail) VALUES ('sec-1','auth.login_failed','synthetic')`);
    await expect(a.query(`UPDATE security_events SET detail = 'tampered'`)).rejects.toThrow(/append-only/);
    await expect(a.query(`DELETE FROM security_events`)).rejects.toThrow(/append-only/);
    await expect(a.query(`TRUNCATE security_events`)).rejects.toThrow(/append-only/);
    await a.query(`INSERT INTO centre_policy_versions (id, collection_centre_id, version, effective_from, policy, change_note, created_by) VALUES ('pol-1','centre-syn',1,now(),'{}','Initial synthetic policy','admin')`);
    await expect(a.query(`INSERT INTO centre_policy_versions (id, collection_centre_id, version, effective_from, policy, change_note, created_by) VALUES ('pol-2','centre-syn',1,now(),'{}','Duplicate version','admin')`)).rejects.toThrow(/duplicate key/);
    await expect(a.query(`UPDATE centre_policy_versions SET policy = '{"x":1}'`)).rejects.toThrow(/append-only/);
  });

  it("enforces the return workflow invariants in the database", async () => {
    await a.query(`INSERT INTO return_cases (id, parcel_id, collection_centre_id, status, reason, requested_by, requested_at) VALUES ('ret-1','p-syn','centre-syn','review','Synthetic overdue','staff-a', now())`);
    // Only one open case per parcel.
    await expect(a.query(`INSERT INTO return_cases (id, parcel_id, collection_centre_id, status, reason, requested_by, requested_at) VALUES ('ret-2','p-syn','centre-syn','review','Again','staff-a', now())`)).rejects.toThrow(/duplicate key/);
    // Same person can't authorise; authorisation needs a policy version and approval reference.
    await expect(a.query(`UPDATE return_cases SET status='authorized', authorized_by='staff-a', policy_version_id='pol-1', approval_reference='SYN' WHERE id='ret-1'`)).rejects.toThrow(/check constraint/);
    await expect(a.query(`UPDATE return_cases SET status='authorized', authorized_by='staff-b' WHERE id='ret-1'`)).rejects.toThrow(/check constraint/);
    await a.query(`UPDATE return_cases SET status='authorized', authorized_by='staff-b', policy_version_id='pol-1', approval_reference='SYN-APPROVAL' WHERE id='ret-1'`);
    await expect(a.query(`UPDATE return_cases SET status='returned' WHERE id='ret-1'`)).rejects.toThrow(/check constraint/);
    await a.query(`UPDATE return_cases SET status='returned', returned_by='staff-a', carrier_reference='RTS-SYN' WHERE id='ret-1'`);
  });

  it("makes scheduled actions idempotent under concurrent workers", async () => {
    const insert = (db: PostgresConnection) => db.query(`INSERT INTO scheduled_action_keys (key, kind, parcel_id) VALUES ('reminder:p-syn:2026-10-01:3','reminder','p-syn') ON CONFLICT (key) DO NOTHING RETURNING key`);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => insert(i % 2 ? a : b)));
    expect(results.filter((r) => r.rows.length === 1)).toHaveLength(1);
  });

  it("processes PostgreSQL notification outbox with retry, restart and concurrent-claim safety", async () => {
    await a.query(`INSERT INTO users (id,email,display_name,status) VALUES ('student-notify','notify@synthetic.example','Notify Student','active') ON CONFLICT DO NOTHING`);
    // The worker only delivers a parcel email to the parcel's current recipient at their account address.
    await a.query(`UPDATE parcels SET student_user_id='student-notify' WHERE id='p-syn'`);
    await a.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message,email_to,email_subject,email_body) VALUES ('note-worker','student-notify','p-syn','ready','Ready','Synthetic ready message','notify@synthetic.example','Synthetic ready','Synthetic ready message')`);
    await a.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key) VALUES ('out-worker','note-worker','notify@synthetic.example','Synthetic ready','Synthetic ready message','pending',0,now(),'ready:p-syn')`);
    const delivered: OutboxMessage[] = [];
    const transport = { send: async (message: OutboxMessage) => { delivered.push(message); } };
    const [first, second] = await Promise.all([new PostgresOutboxWorker(a, transport).processOne(), new PostgresOutboxWorker(b, transport).processOne()]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(delivered).toHaveLength(1);
    expect((await a.query<{ status: string; attempts: number }>(`SELECT status,attempts FROM email_outbox WHERE id='out-worker'`)).rows[0]).toMatchObject({ status: "sent", attempts: 1 });
    expect(delivered[0].body).not.toMatch(/token|password|secret/i);

    await a.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message,email_to,email_subject,email_body) VALUES ('note-retry','student-notify','p-syn','ready','Retry','Retry message','notify@synthetic.example','Retry','Retry message')`);
    await a.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key) VALUES ('out-retry','note-retry','notify@synthetic.example','Retry','Retry message','pending',0,now(),'ready:p-retry')`);
    let attempts = 0;
    const failing = new PostgresOutboxWorker(a, { send: async () => { attempts += 1; throw new Error("temporary provider failure"); } }, { maxAttempts: 2, baseRetryMs: 0 });
    await failing.processOne();
    expect((await a.query<{ status: string; attempts: number }>(`SELECT status,attempts FROM email_outbox WHERE id='out-retry'`)).rows[0]).toMatchObject({ status: "pending", attempts: 1 });
    await failing.processOne();
    expect(attempts).toBe(2);
    expect((await a.query<{ status: string; attempts: number }>(`SELECT status,attempts FROM email_outbox WHERE id='out-retry'`)).rows[0]).toMatchObject({ status: "failed", attempts: 2 });
  });

  it("refuses retention periods for security audit records", async () => {
    await expect(a.query(`INSERT INTO retention_policies (category, retention_days, updated_by) VALUES ('security_audit', 365, 'admin')`)).rejects.toThrow(/check constraint/);
    await a.query(`INSERT INTO retention_policies (category, retention_days, updated_by) VALUES ('collections', NULL, 'admin')`);
  });
});

run("PostgreSQL storage kinds: individual slots and shared shelves (migration 0007)", () => {
  let a: PostgresConnection;
  let b: PostgresConnection;
  const scope = { actorId: "stf-store", campusId: "campus-st", collectionCentreId: "centre-st", role: "staff" as const, verified: true as const };
  const parcel = (id: string) => a.query(`INSERT INTO parcels (id, tracking_number, courier, size_class, collection_centre_id, status, label_name, received_at) VALUES ($1,$1,'Other','S','centre-st','received','Synthetic', now())`, [id]);
  const occupancy = async (loc: string) => Number((await a.query<{ n: string }>(`SELECT count(*) AS n FROM parcels WHERE storage_location_id=$1 AND status NOT IN ('collected','returned')`, [loc])).rows[0].n);

  beforeAll(async () => {
    a = createPostgresConnection(URL);
    b = createPostgresConnection(URL);
    await a.connect();
    await b.connect();
    await a.query(`INSERT INTO universities (id, code, name, email_domain) VALUES ('uni-st','UST','Synthetic Storage University','storage.example')`);
    await a.query(`INSERT INTO campuses (id, university_id, code, name) VALUES ('campus-st','uni-st','C1','Synthetic Campus')`);
    await a.query(`INSERT INTO collection_centres (id, campus_id, code, name, address, hours) VALUES ('centre-st','campus-st','A','Centre A','x','x'), ('centre-other','campus-st','B','Centre B','x','x')`);
    await a.query(`INSERT INTO users (id, email, display_name) VALUES ('stf-store','store-staff@storage.example','Synthetic Staff')`);
    await a.query(`INSERT INTO storage_locations (id, collection_centre_id, rack, level, slot, size_class) VALUES ('slot-1','centre-st','A',1,1,'L'), ('slot-2','centre-st','A',1,2,'L'), ('slot-other','centre-other','B',1,1,'L')`);
    await a.query(`INSERT INTO storage_locations (id, collection_centre_id, rack, level, slot, size_class, storage_kind, capacity) VALUES ('shelf-5','centre-st','B',2,0,'L','shared_shelf',5), ('shelf-1','centre-st','C',2,0,'L','shared_shelf',1)`);
    for (let i = 0; i < 40; i++) await parcel(`ps-${i}`);
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  it("keeps individual slots exclusive in the database: 10 concurrent writers, exactly 1 wins", async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => (i % 2 ? b : a).transaction((tx) => tx.query(`UPDATE parcels SET storage_location_id='slot-1' WHERE id=$1`, [`ps-${i}`]))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").every((r) => /full/.test(String((r as PromiseRejectedResult).reason?.message)))).toBe(true);
    expect(await occupancy("slot-1")).toBe(1);
    // A slot can never be given more capacity.
    await expect(a.query(`UPDATE storage_locations SET capacity=2 WHERE id='slot-1'`)).rejects.toThrow(/check constraint/);
  });

  it("fills a shared shelf to capacity through the workflow: 20 concurrent assignments, exactly 5 succeed", async () => {
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => assignStorage(i % 2 ? b : a, scope, `ps-${10 + i}`, "shelf-5")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect(await occupancy("shelf-5")).toBe(5);
    // Failed attempts left their parcels untouched (no partial writes).
    const unplaced = await a.query<{ n: string }>(`SELECT count(*) AS n FROM parcels WHERE id = ANY($1) AND storage_location_id IS NULL`, [Array.from({ length: 20 }, (_, i) => `ps-${10 + i}`)]);
    expect(Number(unplaced.rows[0].n)).toBe(15);
  });

  it("moves atomically: a full destination leaves the parcel where it was", async () => {
    await assignStorage(a, scope, "ps-30", "slot-2");
    await assignStorage(a, scope, "ps-31", "shelf-1");
    await expect(assignStorage(a, scope, "ps-30", "shelf-1")).rejects.toThrow(/full/);
    expect((await a.query(`SELECT storage_location_id FROM parcels WHERE id='ps-30'`)).rows[0].storage_location_id).toBe("slot-2");
    // Moving to a shelf with space releases the slot in the same transaction.
    await a.query(`UPDATE storage_locations SET capacity=2 WHERE id='shelf-1'`);
    await assignStorage(a, scope, "ps-30", "shelf-1");
    expect(await occupancy("slot-2")).toBe(0);
    expect(await occupancy("shelf-1")).toBe(2);
  });

  it("releases one allocation on collection, keeps it on hold, and guards capacity changes", async () => {
    const holder = (await a.query<{ id: string }>(`SELECT id FROM parcels WHERE storage_location_id='shelf-5' LIMIT 1`)).rows[0].id;
    await a.query(`UPDATE parcels SET status='on_hold' WHERE id=$1`, [holder]);
    expect(await occupancy("shelf-5")).toBe(5);
    await expect(a.query(`UPDATE storage_locations SET capacity=4 WHERE id='shelf-5'`)).rejects.toThrow(/below current occupancy/);
    await expect(a.query(`UPDATE storage_locations SET storage_kind='individual_slot', capacity=1 WHERE id='shelf-5'`)).rejects.toThrow(/below current occupancy|holds parcels|check constraint/);
    await a.query(`UPDATE parcels SET status='collected', storage_location_id=NULL WHERE id=$1`, [holder]);
    expect(await occupancy("shelf-5")).toBe(4);
    await assignStorage(a, scope, "ps-32", "shelf-5");
    expect(await occupancy("shelf-5")).toBe(5);
  });

  it("refuses other centres' locations and disabled locations", async () => {
    await expect(a.query(`UPDATE parcels SET storage_location_id='slot-other' WHERE id='ps-33'`)).rejects.toThrow(/another collection centre/);
    await a.query(`UPDATE storage_locations SET active=false WHERE id='slot-2'`);
    await expect(assignStorage(a, scope, "ps-33", "slot-2")).rejects.toThrow(/not taking new parcels/);
  });
});
