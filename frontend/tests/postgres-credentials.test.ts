import { describe, expect, it } from "vitest";
import { issuePickupCredential, redeemPickupCredential, revokePickupCredential, hashPickupToken } from "../../backend/src/postgres/credentials";
import { markReadyAndIssueCredential } from "../../backend/src/postgres/parcel-workflows";
import type { PostgresConnection, PostgresTransactionContext } from "../../backend/src/postgres/connection";

function fakeDb() {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    async transaction<T>(work: (tx: PostgresTransactionContext) => Promise<T>) {
      return work({ provider: "postgres", async query(sql, values = []) {
        queries.push({ sql, values });
        if (sql.includes("FROM parcels p") && sql.includes("FOR UPDATE")) return { rows: [{ id: "parcel-1", tracking_number: "TRACK-1", student_user_id: "student-1", status: "processing", campus_id: "campus-1", collection_centre_id: "centre-1", storage_location_id: "slot-1" }] };
        if (sql.includes("SELECT collection_centre_id FROM storage_locations")) return { rows: [{ collection_centre_id: "centre-1" }] };
        if (sql.includes("SELECT id, student_user_id, status FROM parcels")) return { rows: [{ id: "parcel-1", student_user_id: "student-1", status: "ready" }] };
        if (sql.includes("SELECT id, parcel_id, student_user_id, expires_at")) return { rows: [{ id: "cred-old", parcel_id: "parcel-1", student_user_id: "student-1", expires_at: new Date(Date.now() + 60_000), revoked_at: null, redeemed_at: null }] };
        if (sql.includes("SELECT status, storage_location_id")) return { rows: [{ status: "ready", storage_location_id: "slot-1", student_user_id: "student-1" }] };
        if (sql.includes("RETURNING id")) return { rows: [{ id: "cred-old" }] };
        return { rows: [] };
      }} as PostgresTransactionContext);
    },
  } as PostgresConnection;
  return { db, queries };
}

describe("isolated PostgreSQL pickup credentials", () => {
  it("issues an opaque 32-byte token and never sends plaintext to SQL", async () => {
    const { db, queries } = fakeDb();
    const result = await issuePickupCredential(db, { actorId: "student-1", studentUserId: "student-1", verified: true, parcelId: "parcel-1", expiresAt: new Date(Date.now() + 60_000) });
    expect(Buffer.from(result.token, "base64url").length).toBe(32);
    expect(result.token).not.toBe(hashPickupToken(result.token));
    expect(queries.every((query) => !query.values.includes(result.token))).toBe(true);
    expect(queries.some((query) => query.sql.includes("token_hash"))).toBe(true);
  });

  it("requires trusted authorization context and supports rotation/revocation", async () => {
    const { db, queries } = fakeDb();
    await expect(issuePickupCredential(db, { actorId: "student-1", studentUserId: "student-1", verified: false as true, parcelId: "parcel-1", expiresAt: new Date() })).rejects.toThrow(/Verified authorization/);
    await revokePickupCredential(db, { actorId: "student-1", studentUserId: "student-1", verified: true }, "cred-old");
    expect(queries.some((query) => query.sql.includes("revoked_at=now()"))).toBe(true);
  });

  it("redeems once, checks expiry/state, and writes handover/audit atomically", async () => {
    const { db, queries } = fakeDb();
    await redeemPickupCredential(db, { token: "synthetic-token", staffUserId: "staff-1", identityMethod: "student_id_card", collectionCentreId: "centre-1" });
    expect(queries.some((query) => query.sql.includes("FOR UPDATE"))).toBe(true);
    expect(queries.some((query) => query.sql.includes("redeemed_at=$2") && query.sql.includes("RETURNING id"))).toBe(true);
    expect(queries.some((query) => query.sql.includes("handover_records"))).toBe(true);
    expect(queries.some((query) => query.values.includes("pickup.credential_redeemed"))).toBe(true);
  });

  it("composes ready transition and credential issuance inside one transaction", async () => {
    const { db, queries } = fakeDb();
    const original = db.transaction;
    let transactionCount = 0;
    db.transaction = async <T>(work: (tx: PostgresTransactionContext) => Promise<T>) => { transactionCount += 1; return original(work); };
    const result = await markReadyAndIssueCredential(db, { actorId: "staff-1", campusId: "campus-1", collectionCentreId: "centre-1", role: "staff", verified: true }, "parcel-1", new Date(Date.now() + 60_000));
    expect(result.status).toBe("ready");
    expect(transactionCount).toBe(1);
    expect(queries.some((query) => query.sql.includes("SET status='ready'"))).toBe(true);
    expect(queries.some((query) => query.sql.includes("INSERT INTO pickup_credentials"))).toBe(true);
  });
});
