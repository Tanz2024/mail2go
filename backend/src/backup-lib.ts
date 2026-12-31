import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * SQLite backup, verification and restore.
 *
 * - Consistent online snapshot (VACUUM INTO), integrity-checked before it's kept.
 * - Optional AES-256-GCM encryption (UNIMAIL_BACKUP_KEY: 32 random bytes, base64).
 *   The key never leaves the host's secret store; only a key fingerprint is recorded.
 * - A manifest records hashes and row counts for verification and reconciliation.
 * - Storage is pluggable. Only a local/disposable directory store is implemented;
 *   a real off-host store (object storage, institutional backup service) needs
 *   credentials and approval and is deliberately not built in.
 * - Restore never writes over the active database or an existing file.
 */

const MAGIC = Buffer.from("UNIMAILBK1");
const RECONCILE_TABLES = ["accounts", "sessions", "email_outbox", "security_events", "memberships", "permission_grants", "identity_links", "legal_holds"] as const;

export interface BackupManifest {
  format: 1;
  file: string;
  createdAt: string;
  encrypted: boolean;
  /** sha256 of the key (first 16 hex chars): identifies which key decrypts it. */
  keyFingerprint: string | null;
  plaintextSha256: string;
  storedSha256: string;
  bytes: number;
  counts: Record<string, number>;
  /** Row counts inside the domain document (parcels etc.). */
  domainCounts: Record<string, number>;
}

/** Where backup files go. put/get copy whole files; names never contain paths. */
export interface BackupStorage {
  readonly kind: string;
  /** True only for genuinely separate infrastructure that has been approved. */
  readonly offHost: boolean;
  put(localFile: string, name: string): Promise<void>;
  get(name: string, localFile: string): Promise<void>;
  list(): Promise<string[]>;
}

const safeName = (name: string) => {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("Invalid backup object name.");
  return name;
};

/** A directory (local disk, a mounted share, or a disposable test folder). */
export class DirectoryBackupStorage implements BackupStorage {
  readonly kind = "directory";
  constructor(private readonly dir: string, readonly offHost = false) {
    mkdirSync(dir, { recursive: true });
  }
  async put(localFile: string, name: string) {
    copyFileSync(localFile, join(this.dir, safeName(name)));
  }
  async get(name: string, localFile: string) {
    copyFileSync(join(this.dir, safeName(name)), localFile);
  }
  async list() {
    return readdirSync(this.dir).sort();
  }
}

/**
 * Placeholder for an approved off-host destination. Refuses to run until a
 * provider, credentials and approval are configured — never silently falls back.
 */
export class UnconfiguredRemoteStorage implements BackupStorage {
  readonly kind = "remote-unconfigured";
  readonly offHost = true;
  private fail(): never {
    throw new Error("Off-host backup storage is not configured. It needs an approved destination, credentials and encryption-key custody (see docs).");
  }
  async put(): Promise<void> {
    this.fail();
  }
  async get(): Promise<void> {
    this.fail();
  }
  async list(): Promise<string[]> {
    this.fail();
  }
}

export function parseKey(b64: string | undefined): Buffer | null {
  if (!b64) return null;
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error("UNIMAIL_BACKUP_KEY must be 32 bytes, base64-encoded.");
  return key;
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const fingerprint = (key: Buffer) => sha256(key).slice(0, 16);

function encrypt(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

function decrypt(stored: Buffer, key: Buffer): Buffer {
  if (!stored.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not an encrypted UniMail backup.");
  const iv = stored.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = stored.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(stored.subarray(MAGIC.length + 28)), decipher.final()]);
  } catch {
    throw new Error("Backup can't be decrypted: wrong key or the file was altered.");
  }
}

/** Integrity check + reconciliation counts of a SQLite file. */
export function inspectDatabase(file: string): { ok: boolean; problem: string | null; counts: Record<string, number>; domainCounts: Record<string, number> } {
  const db = new DatabaseSync(file);
  try {
    const check = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name));
    const counts: Record<string, number> = {};
    for (const t of RECONCILE_TABLES) if (tables.has(t)) counts[t] = Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    const domainCounts: Record<string, number> = {};
    if (tables.has("app_state")) {
      const row = db.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data: string } | undefined;
      const data = row ? (JSON.parse(row.data) as Record<string, unknown>) : {};
      for (const [k, v] of Object.entries(data)) if (Array.isArray(v)) domainCounts[k] = v.length;
    }
    const ok = check.integrity_check === "ok" && tables.has("app_state");
    return { ok, problem: ok ? null : check.integrity_check !== "ok" ? `integrity_check: ${check.integrity_check}` : "missing app_state", counts, domainCounts };
  } finally {
    db.close();
  }
}

const recordMeta = (dbPath: string, key: string) => {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("INSERT INTO schema_meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, new Date().toISOString());
  } finally {
    db.close();
  }
};

/**
 * Creates, checks and stores one backup. Records backup.last_success or
 * backup.last_failure in the source database for the backup alert.
 */
export async function createBackup(opts: { dbPath: string; storage: BackupStorage; key: Buffer | null; workDir: string; requireEncryption?: boolean; now?: Date }): Promise<BackupManifest> {
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  mkdirSync(opts.workDir, { recursive: true });
  const snapshot = join(opts.workDir, `snapshot-${stamp}-${randomBytes(4).toString("hex")}.sqlite`);
  try {
    if (opts.requireEncryption && !opts.key) throw new Error("Encryption is required but UNIMAIL_BACKUP_KEY is not set.");
    const src = new DatabaseSync(opts.dbPath);
    try {
      src.prepare("VACUUM INTO ?").run(snapshot);
    } finally {
      src.close();
    }
    const inspected = inspectDatabase(snapshot);
    if (!inspected.ok) throw new Error(`Snapshot failed verification (${inspected.problem}).`);
    const plain = readFileSync(snapshot);
    const stored = opts.key ? encrypt(plain, opts.key) : plain;
    const name = `unimail-${stamp}.sqlite${opts.key ? ".enc" : ""}`;
    const storedFile = join(opts.workDir, name);
    writeFileSync(storedFile, stored, { mode: 0o600 });
    const manifest: BackupManifest = { format: 1, file: name, createdAt: new Date().toISOString(), encrypted: !!opts.key, keyFingerprint: opts.key ? fingerprint(opts.key) : null, plaintextSha256: sha256(plain), storedSha256: sha256(stored), bytes: stored.length, counts: inspected.counts, domainCounts: inspected.domainCounts };
    const manifestFile = join(opts.workDir, `${name}.manifest.json`);
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await opts.storage.put(storedFile, name);
    await opts.storage.put(manifestFile, `${name}.manifest.json`);
    rmSync(storedFile, { force: true });
    rmSync(manifestFile, { force: true });
    recordMeta(opts.dbPath, "backup.last_success");
    return manifest;
  } catch (e) {
    try {
      recordMeta(opts.dbPath, "backup.last_failure");
    } catch {
      /* the database itself may be the problem */
    }
    throw e;
  } finally {
    rmSync(snapshot, { force: true });
  }
}

/** Fetches a backup and proves it: stored hash, decryption, plaintext hash, integrity, counts. Returns a verified plaintext file. */
export async function fetchAndVerify(opts: { storage: BackupStorage; name: string; key: Buffer | null; workDir: string }): Promise<{ manifest: BackupManifest; plaintextFile: string }> {
  mkdirSync(opts.workDir, { recursive: true });
  const local = join(opts.workDir, `fetched-${randomBytes(4).toString("hex")}-${safeName(opts.name)}`);
  const manifestLocal = `${local}.manifest.json`;
  await opts.storage.get(opts.name, local);
  await opts.storage.get(`${opts.name}.manifest.json`, manifestLocal);
  const manifest = JSON.parse(readFileSync(manifestLocal, "utf8")) as BackupManifest;
  rmSync(manifestLocal, { force: true });
  const stored = readFileSync(local);
  rmSync(local, { force: true });
  if (sha256(stored) !== manifest.storedSha256) throw new Error("Backup file doesn't match its manifest (altered or incomplete).");
  let plain: Buffer = stored;
  if (manifest.encrypted) {
    if (!opts.key) throw new Error("This backup is encrypted; provide UNIMAIL_BACKUP_KEY.");
    if (fingerprint(opts.key) !== manifest.keyFingerprint) throw new Error("The provided key isn't the one this backup was encrypted with.");
    plain = decrypt(stored, opts.key);
  }
  if (sha256(plain) !== manifest.plaintextSha256) throw new Error("Decrypted backup doesn't match its manifest.");
  const plaintextFile = join(opts.workDir, `verified-${randomBytes(4).toString("hex")}.sqlite`);
  writeFileSync(plaintextFile, plain, { mode: 0o600 });
  const inspected = inspectDatabase(plaintextFile);
  if (!inspected.ok) {
    rmSync(plaintextFile, { force: true });
    throw new Error(`Backup failed integrity verification (${inspected.problem}).`);
  }
  const mismatch = Object.entries(manifest.counts).find(([t, n]) => inspected.counts[t] !== n) ?? Object.entries(manifest.domainCounts).find(([t, n]) => inspected.domainCounts[t] !== n);
  if (mismatch) {
    rmSync(plaintextFile, { force: true });
    throw new Error(`Backup contents don't reconcile with the manifest (${mismatch[0]}).`);
  }
  return { manifest, plaintextFile };
}

/** Canonical path (symlinks resolved) even when the file doesn't exist yet. */
function canonical(p: string) {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    try {
      return join(realpathSync(dirname(abs)), basename(abs));
    } catch {
      return abs;
    }
  }
}

export interface RestoreReport {
  target: string;
  manifest: BackupManifest;
  reconciliation: { table: string; expected: number; restored: number; ok: boolean }[];
  ok: boolean;
}

/**
 * Restores to a NEW file. Refuses the active database path, any existing file,
 * and SQLite sidecar files, so a restore can never overwrite live data. Putting
 * the restored file into service (stop API, swap path, start) is a separate,
 * documented operator step.
 */
export async function restoreBackup(opts: { storage: BackupStorage; name: string; key: Buffer | null; target: string; activeDbPath: string; workDir: string }): Promise<RestoreReport> {
  const target = resolve(opts.target);
  if (canonical(target) === canonical(opts.activeDbPath)) throw new Error("Refusing to restore over the active database. Restore to a new path, then switch over with the API stopped.");
  for (const f of [target, `${target}-wal`, `${target}-shm`]) if (existsSync(f)) throw new Error(`Refusing to overwrite an existing file: ${basename(f)}`);
  const { manifest, plaintextFile } = await fetchAndVerify(opts);
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(plaintextFile, target);
  } finally {
    rmSync(plaintextFile, { force: true });
  }
  const after = inspectDatabase(target);
  const reconciliation = [
    ...Object.entries(manifest.counts).map(([table, expected]) => ({ table, expected, restored: after.counts[table] ?? -1, ok: after.counts[table] === expected })),
    ...Object.entries(manifest.domainCounts).map(([table, expected]) => ({ table: `domain.${table}`, expected, restored: after.domainCounts[table] ?? -1, ok: after.domainCounts[table] === expected })),
  ];
  return { target, manifest, reconciliation, ok: after.ok && reconciliation.every((r) => r.ok) };
}

/** Keeps the newest `keep` backups in a directory store (plus their manifests). */
export function pruneDirectory(dir: string, keep: number) {
  const backups = readdirSync(dir).filter((f) => /^unimail-.*\.sqlite(\.enc)?$/.test(f)).sort().reverse();
  const old = backups.slice(keep);
  for (const f of old) {
    rmSync(join(dir, f), { force: true });
    rmSync(join(dir, `${f}.manifest.json`), { force: true });
  }
  return old.length;
}

