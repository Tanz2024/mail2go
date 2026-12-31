import { describe, expect, it, vi } from "vitest";
import { enqueueNotification } from "../../backend/src/postgres/outbox";
import type { PostgresTransactionContext } from "../../backend/src/postgres/connection";

describe("isolated PostgreSQL notification outbox", () => {
  it("uses stable idempotency and rejects password-reset delivery", async () => {
    const tx = { provider: "postgres", query: vi.fn(async () => ({ rows: [] })) } as unknown as PostgresTransactionContext;
    await enqueueNotification(tx, { notificationId: "n1", idempotencyKey: "parcel.ready:p1", recipient: "student@synthetic.invalid", subject: "Ready", body: "Your parcel is ready", });
    expect(tx.query).toHaveBeenCalledWith(expect.stringContaining("ON CONFLICT DO NOTHING"), expect.any(Array));
    await expect(enqueueNotification(tx, { notificationId: "n2", idempotencyKey: "reset", recipient: "student@synthetic.invalid", subject: "Password reset", body: "reset-token" })).rejects.toThrow(/not supported/);
  });
});
