import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "./config";
import { createBackup, DirectoryBackupStorage, fetchAndVerify, parseKey, pruneDirectory, restoreBackup } from "./backup-lib";

/**
 * Backups (see backup-lib.ts and docs/UNIMAIL_BACKUP_RESTORE.md).
 *
 *   node backend/dist/backend/src/backup.js [create] [dir]   consistent, verified (and, with UNIMAIL_BACKUP_KEY, encrypted) backup
 *   node backend/dist/backend/src/backup.js verify <name> [dir]          proves a stored backup decrypts and reconciles
 *   node backend/dist/backend/src/backup.js restore <name> <target> [dir] restores to a NEW file (never the active database)
 *
 * The directory may be a mounted off-host share; it is only "off-host" when the
 * operator has provisioned and approved such a destination. Keeps UNIMAIL_BACKUP_KEEP backups.
 */
const args = process.argv.slice(2);
const command = ["create", "verify", "restore"].includes(args[0]) ? args.shift()! : "create";
const workDir = join(tmpdir(), "unimail-backup-work");

async function main() {
  const key = parseKey(process.env.UNIMAIL_BACKUP_KEY);
  const requireEncryption = config.production || process.env.UNIMAIL_BACKUP_REQUIRE_ENCRYPTION === "true";
  if (command === "create") {
    const dir = resolve(args[0] ?? process.env.UNIMAIL_BACKUP_DIR ?? "./data/backups");
    const manifest = await createBackup({ dbPath: config.dbPath, storage: new DirectoryBackupStorage(dir), key, workDir, requireEncryption });
    const pruned = pruneDirectory(dir, Number(process.env.UNIMAIL_BACKUP_KEEP ?? 14));
    console.log(JSON.stringify({ level: "info", msg: "backup.created", file: manifest.file, encrypted: manifest.encrypted, bytes: manifest.bytes, pruned }));
    if (!manifest.encrypted) console.warn(JSON.stringify({ level: "warn", msg: "backup.unencrypted", hint: "Set UNIMAIL_BACKUP_KEY to encrypt backups." }));
  } else if (command === "verify") {
    const [name, dir] = args;
    const { manifest, plaintextFile } = await fetchAndVerify({ storage: new DirectoryBackupStorage(resolve(dir ?? process.env.UNIMAIL_BACKUP_DIR ?? "./data/backups")), name, key, workDir });
    (await import("node:fs")).rmSync(plaintextFile, { force: true });
    console.log(JSON.stringify({ level: "info", msg: "backup.verified", file: manifest.file, counts: manifest.counts, domainCounts: manifest.domainCounts }));
  } else {
    const [name, target, dir] = args;
    if (!name || !target) throw new Error("Usage: backup.js restore <name> <new-target-path> [dir]");
    const report = await restoreBackup({ storage: new DirectoryBackupStorage(resolve(dir ?? process.env.UNIMAIL_BACKUP_DIR ?? "./data/backups")), name, key, target, activeDbPath: config.dbPath, workDir });
    console.log(JSON.stringify({ level: report.ok ? "info" : "error", msg: "backup.restored", target: report.target, ok: report.ok, reconciliation: report.reconciliation }));
    if (!report.ok) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(JSON.stringify({ level: "error", msg: `backup.${command}_failed`, error: e instanceof Error ? e.message : String(e) }));
  process.exitCode = 1;
});
