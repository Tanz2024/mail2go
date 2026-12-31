// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { AuthError, RESET_BODY_SCRUBBED, Store } from "../../backend/src/store";

/** Incident procedure for possibly-exposed reset links (synthetic accounts only). */
const dir = mkdtempSync(join(tmpdir(), "unimail-reset-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("password-reset token invalidation", () => {
  it("invalidates outstanding tokens and removes queued reset links, for one account or all", () => {
    process.env.UNIMAIL_SEED_PASSWORD = "synthetic-only";
    const store = new Store(join(dir, "db.sqlite"));
    const a = store.requestPasswordReset("2023456789@student.campus.example")!;
    const b = store.requestPasswordReset("2022123456@student.campus.example")!;
    const haziq = store.accountByEmail("2022123456@student.campus.example")!;

    expect(store.invalidatePasswordResetTokens(haziq.id)).toEqual({ tokens: 1, emails: 1 });
    expect(() => store.resetPassword(b, "new-synthetic-password")).toThrow(AuthError);
    // The other account's link still works until a full invalidation.
    expect(store.invalidatePasswordResetTokens()).toEqual({ tokens: 1, emails: 1 });
    expect(() => store.resetPassword(a, "new-synthetic-password")).toThrow(AuthError);

    const db = new DatabaseSync(join(dir, "db.sqlite"));
    const rows = db.prepare("SELECT status, body FROM email_outbox WHERE notification_id LIKE 'password-reset-%'").all() as { status: string; body: string }[];
    const events = db.prepare("SELECT COUNT(*) AS n FROM security_events WHERE action = 'auth.reset_tokens_invalidated'").get() as { n: number };
    db.close();
    expect(rows.every((r) => r.body === RESET_BODY_SCRUBBED && r.status === "failed")).toBe(true);
    expect(Number(events.n)).toBe(2);
    store.close();
  });
});
