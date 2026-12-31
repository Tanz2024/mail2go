import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import type { DemoData } from "../../../frontend/src/lib/types";

export interface Reconciliation { valid: boolean; counts: Record<string, number>; errors: string[]; warnings: string[]; }
export interface LegacyAuthRecord {
  accounts: { id: string; email: string; passwordHash: string; role: string; subjectId: string; disabled: number }[];
  sessions: { tokenHash: string; accountId: string; createdAt: string; expiresAt: string }[];
  outbox: { id: string; notificationId: string; recipient: string; subject: string; body: string; status: string; attempts: number; nextAttemptAt: string | null; lastError: string | null; createdAt: string; sentAt: string | null }[];
}

export function readAndValidateSqlite(path: string): { data: DemoData; auth: LegacyAuthRecord; report: Reconciliation } {
  const db = new DatabaseSync(resolve(path));
  try {
    const row = db.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data?: string } | undefined;
    if (!row?.data) throw new Error("SQLite app_state row 1 is missing");
    const parsed = JSON.parse(row.data) as Partial<DemoData>;
    // proxyRequests was introduced after the original synthetic fixture. Its
    // absence is a supported legacy shape; malformed non-array values remain errors.
    const data = { ...parsed, proxyRequests: parsed.proxyRequests ?? [] } as DemoData;
    const errors: string[] = [], warnings: string[] = [];
    const arrays = ["campuses", "centres", "students", "staff", "parcels", "locations", "credentials", "notifications", "collections", "proxyRequests", "audit"] as const;
    const counts = Object.fromEntries(arrays.map((key) => [key, Array.isArray(data[key]) ? data[key].length : 0]));
    for (const key of arrays) if (!Array.isArray((parsed as Record<string, unknown>)[key]) && !(key === "proxyRequests" && parsed.proxyRequests === undefined)) errors.push(`${key} is not an array`);
    const ids = (key: typeof arrays[number]) => new Set((data[key] ?? []).map((x: { id?: string }) => x.id));
    const parcelIds = ids("parcels"), studentIds = ids("students"), centreIds = ids("centres"), locationIds = ids("locations");
    for (const p of data.parcels ?? []) {
      if (!centreIds.has(p.collectionCentreId)) errors.push(`parcel ${p.id} references missing centre ${p.collectionCentreId}`);
      if (p.studentId && !studentIds.has(p.studentId)) errors.push(`parcel ${p.id} references missing student ${p.studentId}`);
      if (p.storageLocationId && !locationIds.has(p.storageLocationId)) errors.push(`parcel ${p.id} references missing location ${p.storageLocationId}`);
    }
    const occupied = new Map<string, string>();
    for (const location of data.locations ?? []) if (location.parcelId) {
      if (occupied.has(location.parcelId)) errors.push(`parcel ${location.parcelId} occupies multiple locations`);
      occupied.set(location.parcelId, location.id);
      if (!parcelIds.has(location.parcelId)) errors.push(`location ${location.id} references missing parcel ${location.parcelId}`);
    }
    for (const c of data.credentials ?? []) {
      if (!parcelIds.has(c.parcelId)) errors.push(`credential ${c.id} references missing parcel ${c.parcelId}`);
      if (!studentIds.has(c.studentId)) errors.push(`credential ${c.id} references missing student ${c.studentId}`);
    }
    if (!data.university?.id) errors.push("university is missing an id");
    if (!data.version) warnings.push("fixture version is absent or zero");
    const exists = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    const auth: LegacyAuthRecord = { accounts: [], sessions: [], outbox: [] };
    if (exists("accounts")) auth.accounts = db.prepare("SELECT id,email,password_hash AS passwordHash,role,subject_id AS subjectId,disabled FROM accounts ORDER BY id").all() as LegacyAuthRecord["accounts"];
    if (exists("sessions")) auth.sessions = db.prepare("SELECT token_hash AS tokenHash,account_id AS accountId,created_at AS createdAt,expires_at AS expiresAt FROM sessions ORDER BY token_hash").all() as LegacyAuthRecord["sessions"];
    if (exists("email_outbox")) auth.outbox = db.prepare("SELECT id,notification_id AS notificationId,recipient,subject,body,status,attempts,next_attempt_at AS nextAttemptAt,last_error AS lastError,created_at AS createdAt,sent_at AS sentAt FROM email_outbox ORDER BY id").all() as LegacyAuthRecord["outbox"];
    counts.accounts = auth.accounts.length;
    counts.sessions = auth.sessions.length;
    counts.outbox = auth.outbox.length;
    for (const session of auth.sessions) if (!auth.accounts.some((account) => account.id === session.accountId)) errors.push(`session references missing account ${session.accountId}`);
    return { data, auth, report: { valid: errors.length === 0, counts, errors, warnings } };
  } finally { db.close(); }
}

if (process.argv[1]?.endsWith("validate-sqlite.js")) {
  const result = readAndValidateSqlite(process.argv[2] ?? "./data/unimail.sqlite");
  const output = process.argv[3];
  if (output) writeFileSync(output, JSON.stringify(result.report, null, 2));
  console.log(JSON.stringify(result.report, null, 2));
  if (!result.report.valid) process.exitCode = 1;
}
