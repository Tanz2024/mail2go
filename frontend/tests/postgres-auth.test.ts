import { describe, expect, it } from "vitest";
import { resolveAuthorizationContext } from "../../backend/src/postgres/auth";
import type { PostgresConnection } from "../../backend/src/postgres/connection";

describe("isolated PostgreSQL authentication authorization", () => {
  it("rejects an identity without an active campus membership", async () => {
    const db = { query: async () => ({ rows: [] }) } as unknown as PostgresConnection;
    await expect(resolveAuthorizationContext(db, { userId: "u", accountId: "a", role: "student" })).rejects.toThrow(/campus membership/);
  });

  it("resolves student scope from database membership, not client scope", async () => {
    const db = { query: async () => ({ rows: [{ campus_id: "campus-1" }] }) } as unknown as PostgresConnection;
    const context = await resolveAuthorizationContext(db, { userId: "u", accountId: "a", role: "student" });
    expect(context).toMatchObject({ role: "student", campusId: "campus-1", verified: true });
    expect(context).not.toHaveProperty("collectionCentreId");
  });
});
