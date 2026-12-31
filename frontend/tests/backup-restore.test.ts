// @vitest-environment node
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBackup, DirectoryBackupStorage, fetchAndVerify, inspectDatabase, restoreBackup, UnconfiguredRemoteStorage } from "../../backend/src/backup-lib";
import { Store } from "../../backend/src/store";
import { AlertEngine, MemoryAlertTransport, Metrics } from "../../backend/src/monitoring";

/**
 * Synthetic restore rehearsal. The "remote" is a disposable local directory:
 * this proves the mechanics (encryption, verification, guarded restore,
 * reconciliation, failure alerts), NOT a real off-host backup.
 */

let dir: string;
let dbPath: string;
let remote: DirectoryBackupStorage;
const key = randomBytes(32);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "unimail-backup-test-"));
  dbPath = join(dir, "live.sqlite");
  process.env.UNIMAIL_SEED_PASSWORD = "synthetic-only";
  const store = new Store(dbPath);
  store.institution.recordEvent({ action: "auth.login_failed", detail: "synthetic" });
  store.close();
  remote = new DirectoryBackupStorage(join(dir, "remote"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("backup and restore", () => {
  let name = "";

  it("creates an encrypted, verified backup with a manifest; plaintext never reaches storage", async () => {
    const m = await createBackup({ dbPath, storage: remote, key, workDir: join(dir, "work") });
    name = m.file;
    expect(m).toMatchObject({ encrypted: true, format: 1 });
    expect(m.counts.accounts).toBeGreaterThan(0);
    expect(m.domainCounts.parcels).toBeGreaterThan(0);
    const stored = readFileSync(join(dir, "remote", name));
    expect(stored.includes(Buffer.from("SQLite format 3"))).toBe(false);
    expect(stored.includes(Buffer.from("student.campus.example"))).toBe(false);
    // Work files are cleaned up.
    expect(readdirSync(join(dir, "work"))).toEqual([]);
    const live = new DatabaseSync(dbPath);
    expect((live.prepare("SELECT value FROM schema_meta WHERE key = 'backup.last_success'").get() as { value: string }).value).toBeTruthy();
    live.close();
  });

  it("verifies a stored backup and rejects a wrong key or tampering", async () => {
    const ok = await fetchAndVerify({ storage: remote, name, key, workDir: join(dir, "work") });
    rmSync(ok.plaintextFile);
    await expect(fetchAndVerify({ storage: remote, name, key: randomBytes(32), workDir: join(dir, "work") })).rejects.toThrow(/isn't the one/);
    await expect(fetchAndVerify({ storage: remote, name, key: null, workDir: join(dir, "work") })).rejects.toThrow(/encrypted/);
    const file = join(dir, "remote", name);
    const original = readFileSync(file);
    const tampered = Buffer.from(original);
    tampered[tampered.length - 10] ^= 0xff;
    writeFileSync(file, tampered);
    await expect(fetchAndVerify({ storage: remote, name, key, workDir: join(dir, "work") })).rejects.toThrow(/doesn't match its manifest/);
    writeFileSync(file, original);
  });

  it("refuses to restore over the active database or any existing file", async () => {
    await expect(restoreBackup({ storage: remote, name, key, target: dbPath, activeDbPath: dbPath, workDir: join(dir, "work") })).rejects.toThrow(/active database/);
    const existing = join(dir, "existing.sqlite");
    writeFileSync(existing, "x");
    await expect(restoreBackup({ storage: remote, name, key, target: existing, activeDbPath: dbPath, workDir: join(dir, "work") })).rejects.toThrow(/existing file/);
  });

  it("restores to a new path and reconciles every counted table", async () => {
    const target = join(dir, "restored", "restored.sqlite");
    const report = await restoreBackup({ storage: remote, name, key, target, activeDbPath: dbPath, workDir: join(dir, "work") });
    expect(report.ok).toBe(true);
    expect(report.reconciliation.length).toBeGreaterThan(5);
    expect(report.reconciliation.every((r) => r.ok)).toBe(true);
    // The restored database boots as a working store and has the same data.
    const restored = new Store(target);
    const live = new Store(dbPath);
    expect(restored.read().parcels.length).toBe(live.read().parcels.length);
    expect(restored.accounts().length).toBe(live.accounts().length);
    restored.close();
    live.close();
    expect(inspectDatabase(target).ok).toBe(true);
  });

  it("requires encryption when configured, records failures and raises the backup alert", async () => {
    await expect(createBackup({ dbPath, storage: remote, key: null, workDir: join(dir, "work"), requireEncryption: true })).rejects.toThrow(/Encryption is required/);
    const store = new Store(dbPath);
    expect(store.meta("backup.last_failure")).toBeTruthy();
    const transport = new MemoryAlertTransport();
    const alerts = new AlertEngine(store, new Metrics(), transport);
    await alerts.evaluate();
    expect(transport.sent.find((n) => n.ruleId === "backup_stale")?.state).toBe("firing");
    store.close();
  });

  it("refuses an unconfigured off-host destination instead of silently falling back", async () => {
    await expect(createBackup({ dbPath, storage: new UnconfiguredRemoteStorage(), key, workDir: join(dir, "work") })).rejects.toThrow(/not configured/);
  });
});
