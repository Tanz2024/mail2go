import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DemoData, DomainError, Result, Role } from "../../frontend/src/lib/types";
import type { EngineContext } from "../../frontend/src/lib/domain/engine";
import { createSeedData } from "../../frontend/src/lib/demo/seed";
import { config } from "./config";
import { demoSeedProblem } from "./settings";
import { InstitutionStore } from "./institution";
import { SqliteRateLimitStore } from "./rate-limit";
import { PERMISSIONS, type Permission } from "../../frontend/src/lib/domain/permissions";

export interface Account {
  id: string;
  email: string;
  role: Role;
  /** Domain id of the student or staff member this account signs in as. */
  subjectId: string;
}

export interface Session extends Account {
  expiresAt: string;
}

export interface OutboxRow {
  id: string;
  notificationId: string;
  recipient: string;
  subject: string;
  body: string;
  status: "pending" | "sent" | "failed";
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export class AuthError extends Error {
  constructor(public readonly error: DomainError) {
    super(error.message);
  }
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const chars = (n: number) => Array.from({ length: n }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function checkPassword(password: string, stored: string) {
  const [, salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(expected, actual);
}

/** Checked when an address has no account, so an unknown address takes as long as a wrong password. */
const DECOY_HASH = `scrypt:${randomBytes(16).toString("hex")}:${"0".repeat(128)}`;

/**
 * SQLite persistence. The domain dataset is stored as one versioned JSON
 * document and every mutation runs the shared engine inside an IMMEDIATE
 * transaction, so rule checks and writes are atomic (e.g. a QR can only be
 * redeemed once even under concurrent requests).
 */
/** Replaces a reset email body once it's delivered, abandoned or invalidated. */
export const RESET_BODY_SCRUBBED = "[password reset link removed after delivery or invalidation]";

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

export class Store {
  readonly db: DatabaseSync;
  readonly institution: InstitutionStore;
  /** Shared by every API process using this database file. */
  readonly limiter: SqliteRateLimitStore;
  private readonly failures = new Map<string, number[]>();

  constructor(path = config.dbPath) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('student','staff')), subject_id TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS email_outbox (id TEXT PRIMARY KEY, notification_id TEXT UNIQUE NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL, sent_at TEXT);
      CREATE TABLE IF NOT EXISTS password_reset_tokens (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at TEXT NOT NULL, used_at TEXT);
      CREATE INDEX IF NOT EXISTS password_reset_tokens_expiry ON password_reset_tokens(expires_at);
      CREATE INDEX IF NOT EXISTS email_outbox_status ON email_outbox(status);
      CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS parcel_read_model (id TEXT PRIMARY KEY, tracking_number TEXT NOT NULL, label_name TEXT NOT NULL, student_id TEXT, recipient_name TEXT, collection_centre_id TEXT NOT NULL, status TEXT NOT NULL, queue_category TEXT, storage_location_id TEXT, location_label TEXT, received_at TEXT NOT NULL, ready_at TEXT, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS parcel_read_model_queue_idx ON parcel_read_model(collection_centre_id, queue_category, received_at, id);
      CREATE INDEX IF NOT EXISTS parcel_read_model_tracking_idx ON parcel_read_model(collection_centre_id, tracking_number);
      CREATE INDEX IF NOT EXISTS parcel_read_model_student_idx ON parcel_read_model(collection_centre_id, student_id);
      CREATE INDEX IF NOT EXISTS parcel_read_model_recipient_idx ON parcel_read_model(collection_centre_id, recipient_name);
    `);
    this.dbPath = path;
    // Additive column for retry backoff (older databases).
    const outboxCols = (this.db.prepare("PRAGMA table_info(email_outbox)").all() as { name: string }[]).map((c) => c.name);
    if (!outboxCols.includes("next_attempt_at")) this.db.exec("ALTER TABLE email_outbox ADD COLUMN next_attempt_at TEXT");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.institution = new InstitutionStore(this.db);
    this.limiter = new SqliteRateLimitStore(this.db);
    if (!this.db.prepare("SELECT 1 FROM app_state WHERE id = 1").get()) this.seed();
    this.rebuildReadModel(this.read());
    this.backfillMemberships();
  }

  /**
   * Accounts created before memberships existed get one derived from their
   * domain record (once: accounts with any membership history are left alone,
   * so a revoked membership is never silently restored).
   */
  private backfillMemberships() {
    const data = this.read();
    const accounts = this.db.prepare("SELECT id, role, subject_id AS subjectId FROM accounts").all() as { id: string; role: Role; subjectId: string }[];
    this.tx(() => {
      for (const a of accounts) {
        if (this.institution.hasAnyMembership(a.id)) continue;
        if (a.role === "staff") {
          const staff = data.staff.find((x) => x.id === a.subjectId);
          const centre = data.centres.find((c) => c.id === staff?.collectionCentreId);
          if (staff && centre?.campusId) this.institution.addMembership({ accountId: a.id, campusId: centre.campusId, centreId: centre.id, role: "staff", source: "legacy-backfill" });
        } else {
          const student = data.students.find((x) => x.id === a.subjectId);
          if (student?.campusId) this.institution.addMembership({ accountId: a.id, campusId: student.campusId, centreId: null, role: "student", source: "legacy-backfill" });
        }
      }
    });
  }

  private readonly dbPath: string;

  private metaValue(key: string): string | null {
    return (this.db.prepare("SELECT value FROM schema_meta WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  private setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO schema_meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  private seed() {
    const problem = demoSeedProblem(process.env);
    if (problem) throw new Error(problem);
    if (!config.seedPassword) throw new Error("UNIMAIL_SEED_PASSWORD must be set.");
    const data = createSeedData();
    const passwordHash = hashPassword(config.seedPassword);
    const insert = this.db.prepare("INSERT INTO accounts (id,email,password_hash,role,subject_id) VALUES (?,?,?,?,?)");
    this.tx(() => {
      this.db.prepare("INSERT INTO app_state (id,data,revision,updated_at) VALUES (1,?,1,?)").run(JSON.stringify(data), new Date().toISOString());
      for (const s of data.students) insert.run(randomUUID(), s.email, passwordHash, "student", s.id);
      for (const s of data.staff) insert.run(randomUUID(), `${s.id.replace(/^staff-/, "")}@campus.example`, passwordHash, "staff", s.id);
    });
    if (config.seedDemoGrants) this.seedDemoGrants();
  }

  /**
   * Synthetic demo only: explicit grants for the demo supervisor and identity
   * administrator. The ordinary parcel officer gets none — a staff role alone
   * never confers administrative access.
   */
  private seedDemoGrants() {
    const byEmail = (email: string) => (this.db.prepare("SELECT id FROM accounts WHERE email = ?").get(email) as { id: string } | undefined)?.id;
    const supervisor = byEmail("supervisor@campus.example");
    const admin = byEmail("admin@campus.example");
    const data = this.read();
    const campus = data.centres.find((c) => c.id === "centre-angsana")?.campusId;
    const supervisorPerms: Permission[] = ["admin.storage.manage", "analytics.view", "analytics.export", "audit.view", "audit.export", "unclaimed.manage", "return.authorize", "pickup.exception", "pickup.manual_attestation", "admin.policy.edit", "monitoring.view", "retention.view", "legal_hold.manage"];
    this.tx(() => {
      if (supervisor && campus) for (const permission of supervisorPerms) this.institution.grant({ accountId: supervisor, permission, scopeType: "campus", scopeId: campus, grantedBy: "seed", source: "synthetic-seed" });
      if (admin) for (const permission of PERMISSIONS) this.institution.grant({ accountId: admin, permission, scopeType: "university", scopeId: data.university.id, grantedBy: "seed", source: "synthetic-seed" });
    });
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // ---------------------------------------------------------------- auth

  login(email: string, password: string): { token: string; session: Session } {
    const key = email.trim().toLowerCase();
    const now = Date.now();
    const recent = (this.failures.get(key) ?? []).filter((t) => now - t < config.login.windowMs);
    if (recent.length >= config.login.maxFailures) {
      throw new AuthError({ code: "UNAUTHORIZED", message: "Too many failed sign-in attempts. Try again in 15 minutes." });
    }
    const row = this.db.prepare("SELECT id,email,password_hash AS hash,role,subject_id AS subjectId,disabled FROM accounts WHERE email = ?").get(key) as
      | { id: string; email: string; hash: string; role: Role; subjectId: string; disabled: number }
      | undefined;
    const matches = checkPassword(password, row?.hash ?? DECOY_HASH);
    if (!row || row.disabled || !matches) {
      this.failures.set(key, [...recent, now]);
      throw new AuthError({ code: "UNAUTHORIZED", message: "That email and password don't match an account." });
    }
    this.failures.delete(key);
    return this.issueSession(row);
  }

  requestPasswordReset(email: string): string | null {
    const key = email.trim().toLowerCase();
    const row = this.db.prepare("SELECT id,email FROM accounts WHERE email = ? AND disabled = 0").get(key) as { id: string; email: string } | undefined;
    this.db.prepare("DELETE FROM password_reset_tokens WHERE expires_at <= ? OR used_at IS NOT NULL").run(new Date().toISOString());
    if (!row) return null;
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    this.db.prepare("INSERT INTO password_reset_tokens (token_hash,account_id,expires_at) VALUES (?,?,?)").run(sha256(token), row.id, expiresAt);
    const resetUrl = `${config.webUrl}/reset-password?token=${encodeURIComponent(token)}`;
    this.db.prepare("INSERT INTO email_outbox (id,notification_id,recipient,subject,body,created_at) VALUES (?,?,?,?,?,?)").run(
      randomUUID(), `password-reset-${randomUUID()}`, row.email, "Reset your UniMail password",
      `Use this link within 30 minutes to set a new UniMail password:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`, new Date().toISOString(),
    );
    return token;
  }

  /**
   * Incident procedure: invalidates every outstanding reset token (or one
   * account's) and removes reset links still waiting in the outbox. Returns
   * how many tokens and queued emails were affected — never the tokens.
   */
  invalidatePasswordResetTokens(accountId?: string): { tokens: number; emails: number } {
    return this.tx(() => {
      const now = new Date().toISOString();
      const tokens = accountId
        ? this.db.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE used_at IS NULL AND account_id = ?").run(now, accountId)
        : this.db.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE used_at IS NULL").run(now);
      const recipient = accountId ? (this.db.prepare("SELECT email FROM accounts WHERE id = ?").get(accountId) as { email: string } | undefined)?.email : undefined;
      const emails = accountId
        ? this.db.prepare(`UPDATE email_outbox SET body = ?, status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END, last_error = COALESCE(last_error, 'invalidated') WHERE notification_id LIKE 'password-reset-%' AND body <> ? AND recipient = ?`).run(RESET_BODY_SCRUBBED, RESET_BODY_SCRUBBED, recipient ?? "")
        : this.db.prepare(`UPDATE email_outbox SET body = ?, status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END, last_error = COALESCE(last_error, 'invalidated') WHERE notification_id LIKE 'password-reset-%' AND body <> ?`).run(RESET_BODY_SCRUBBED, RESET_BODY_SCRUBBED);
      this.institution.recordEvent({ action: "auth.reset_tokens_invalidated", accountId: accountId ?? null, detail: `Password reset tokens invalidated (${accountId ? "one account" : "all accounts"})` });
      return { tokens: Number((tokens as { changes: number | bigint }).changes), emails: Number((emails as { changes: number | bigint }).changes) };
    });
  }

  resetPassword(token: string, password: string) {
    const now = new Date().toISOString();
    return this.tx(() => {
      const row = this.db.prepare("SELECT account_id AS accountId FROM password_reset_tokens WHERE token_hash = ? AND expires_at > ? AND used_at IS NULL").get(sha256(token), now) as { accountId: string } | undefined;
      if (!row) throw new AuthError({ code: "UNAUTHORIZED", message: "This password reset link is invalid or has expired." });
      this.db.prepare("UPDATE accounts SET password_hash = ? WHERE id = ?").run(hashPassword(password), row.accountId);
      this.db.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ?").run(now, sha256(token));
      this.db.prepare("DELETE FROM sessions WHERE account_id = ?").run(row.accountId);
    });
  }

  /**
   * SSO: signs in the account linked to this exact issuer + subject. There is
   * no fallback to email matching — an unlinked identity is refused, and links
   * are only created by approved provisioning or an audited admin action.
   */
  loginInstitutional(issuer: string, subject: string): { token: string; session: Session } {
    const link = this.institution.findLink(issuer, subject);
    const row = link
      ? (this.db.prepare("SELECT id,email,role,subject_id AS subjectId,disabled FROM accounts WHERE id = ?").get(link.accountId) as (Account & { disabled: number }) | undefined)
      : undefined;
    if (!row) throw new AuthError({ code: "UNAUTHORIZED", message: "Your university account isn't registered with UniMail. Contact the parcel centre." });
    if (row.disabled) throw new AuthError({ code: "UNAUTHORIZED", message: "Your UniMail access has been deactivated. Contact the parcel centre." });
    if (!this.institution.memberships(row.id).some((m) => m.role === row.role)) throw new AuthError({ code: "UNAUTHORIZED", message: "Your university account has no active UniMail membership." });
    return this.issueSession(row);
  }

  account(id: string): (Account & { disabled: boolean }) | null {
    const row = this.db.prepare("SELECT id,email,role,subject_id AS subjectId,disabled FROM accounts WHERE id = ?").get(id) as (Account & { disabled: number }) | undefined;
    return row ? { ...row, disabled: !!row.disabled } : null;
  }

  accountByEmail(email: string): (Account & { disabled: boolean }) | null {
    const row = this.db.prepare("SELECT id FROM accounts WHERE email = ?").get(email.trim().toLowerCase()) as { id: string } | undefined;
    return row ? this.account(row.id) : null;
  }

  accounts(): (Account & { disabled: boolean })[] {
    return (this.db.prepare("SELECT id,email,role,subject_id AS subjectId,disabled FROM accounts ORDER BY email").all() as unknown as (Account & { disabled: number })[]).map((r) => ({ ...r, disabled: !!r.disabled }));
  }

  /** Provisioned (SSO-only) account: its password hash can never match. */
  createAccount(a: { email: string; role: Role; subjectId: string }): Account {
    const id = randomUUID();
    this.db.prepare("INSERT INTO accounts (id,email,password_hash,role,subject_id) VALUES (?,?,?,?,?)").run(id, a.email.trim().toLowerCase(), "!sso-only", a.role, a.subjectId);
    return { id, email: a.email.trim().toLowerCase(), role: a.role, subjectId: a.subjectId };
  }

  /** Deprovisioning takes effect immediately: sessions, memberships and grants all go. */
  deactivateAccount(id: string, by: string) {
    this.db.prepare("UPDATE accounts SET disabled = 1 WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM sessions WHERE account_id = ?").run(id);
    this.db.prepare("DELETE FROM password_reset_tokens WHERE account_id = ?").run(id);
    this.institution.revokeAllMemberships(id, by);
    this.institution.revokeAllGrants(id, by);
  }

  activateAccount(id: string) {
    this.db.prepare("UPDATE accounts SET disabled = 0 WHERE id = ?").run(id);
  }

  revokeSessions(accountId: string) {
    this.db.prepare("DELETE FROM sessions WHERE account_id = ?").run(accountId);
  }

  /** Runs several store writes as one transaction (used by directory sync). */
  transaction<T>(fn: () => T): T {
    return this.tx(fn);
  }

  /** Writes the domain document inside an already-open transaction. */
  writeData(data: DemoData) {
    this.db.prepare("UPDATE app_state SET data = ?, revision = revision + 1, updated_at = ? WHERE id = 1").run(JSON.stringify(data), new Date().toISOString());
    this.rebuildReadModel(data);
  }

  outboxStats(): { pending: number; failed: number; sent: number; oldestPendingAt: string | null } {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS n, MIN(created_at) AS oldest FROM email_outbox GROUP BY status").all() as { status: string; n: number; oldest: string }[];
    const get = (s: string) => Number(rows.find((r) => r.status === s)?.n ?? 0);
    return { pending: get("pending"), failed: get("failed"), sent: get("sent"), oldestPendingAt: rows.find((r) => r.status === "pending")?.oldest ?? null };
  }

  meta(key: string): string | null {
    return this.metaValue(key);
  }

  private issueSession(row: Account): { token: string; session: Session } {
    const now = Date.now();
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now + config.sessionTtlMs).toISOString();
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date(now).toISOString());
    this.db.prepare("INSERT INTO sessions (token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)").run(sha256(token), row.id, new Date(now).toISOString(), expiresAt);
    return { token, session: { id: row.id, email: row.email, role: row.role, subjectId: row.subjectId, expiresAt } };
  }

  /** Readiness probe for monitoring. */
  healthy() {
    return !!this.db.prepare("SELECT 1 AS ok").get();
  }

  session(authorization: string | undefined): Session {
    const token = authorization?.replace(/^Bearer\s+/i, "").trim();
    if (!token) throw new AuthError({ code: "UNAUTHORIZED", message: "Please sign in." });
    const row = this.db
      .prepare("SELECT a.id,a.email,a.role,a.subject_id AS subjectId,a.disabled,s.expires_at AS expiresAt FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?")
      .get(sha256(token)) as (Session & { disabled: number }) | undefined;
    if (!row || row.disabled) throw new AuthError({ code: "UNAUTHORIZED", message: "Please sign in." });
    if (Date.parse(row.expiresAt) <= Date.now()) {
      this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
      throw new AuthError({ code: "SESSION_EXPIRED", message: "Your session has expired. Please sign in again." });
    }
    return { id: row.id, email: row.email, role: row.role, subjectId: row.subjectId, expiresAt: row.expiresAt };
  }

  logout(authorization: string | undefined) {
    const token = authorization?.replace(/^Bearer\s+/i, "").trim();
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  // ---------------------------------------------------------------- data

  read(): DemoData {
    const row = this.db.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data: string };
    return JSON.parse(row.data) as DemoData;
  }

  /** Rebuilds the bounded read projection from the authoritative JSON document. */
  private rebuildReadModel(data: DemoData) {
    const now = Date.now();
    const students = new Map(data.students.map((s) => [s.id, s.name]));
    const locations = new Map(data.locations.map((l) => [l.id, `${l.rack} · ${l.level} · ${l.slot}`]));
    const category = (p: DemoData["parcels"][number]) => {
      if (!p.studentId && p.status !== "collected") return "match";
      if (p.status === "on_hold") return "hold";
      if (p.status === "received" && p.studentId) return "processing";
      if (p.status === "processing") return "verify";
      if (p.status === "ready" && p.readyAt && now - Date.parse(p.readyAt) > 7 * 86400000) return "overdue";
      if (p.status === "ready") return "ready";
      return null;
    };
    this.db.exec("DELETE FROM parcel_read_model");
    const insert = this.db.prepare("INSERT INTO parcel_read_model (id,tracking_number,label_name,student_id,recipient_name,collection_centre_id,status,queue_category,storage_location_id,location_label,received_at,ready_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const p of data.parcels) insert.run(p.id, p.trackingNumber, p.labelName, p.studentId ?? null, p.studentId ? students.get(p.studentId) ?? null : null, p.collectionCentreId, p.status, category(p), p.storageLocationId ?? null, p.storageLocationId ? locations.get(p.storageLocationId) ?? null : null, p.receivedAt, p.readyAt ?? null, p.updatedAt);
  }

  queueSummary(centreId: string) {
    const row = this.db.prepare("SELECT COUNT(*) FILTER (WHERE queue_category='match') AS matching, COUNT(*) FILTER (WHERE queue_category='hold') AS hold, COUNT(*) FILTER (WHERE queue_category='processing') AS processing, COUNT(*) FILTER (WHERE queue_category='verify') AS verify, COUNT(*) FILTER (WHERE queue_category='ready') + COUNT(*) FILTER (WHERE queue_category='overdue') AS ready, COUNT(*) FILTER (WHERE queue_category='overdue') AS overdue, COUNT(*) FILTER (WHERE queue_category IN ('match','hold','processing','verify','overdue')) AS attention, COUNT(*) FILTER (WHERE status NOT IN ('collected','returned')) AS active FROM parcel_read_model WHERE collection_centre_id = ?").get(centreId) as Record<string, number>;
    return { counts: Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)])), centreId };
  }

  queuePage(centreId: string, category: string, limit: number, offset: number) {
    const rows = this.db.prepare("SELECT id,tracking_number AS trackingNumber,label_name AS labelName,student_id AS studentId,recipient_name AS recipient,status,queue_category AS category,location_label AS location,received_at AS receivedAt,ready_at AS readyAt,updated_at AS updatedAt FROM parcel_read_model WHERE collection_centre_id=? AND queue_category=? ORDER BY received_at ASC,id ASC LIMIT ? OFFSET ?").all(centreId, category, limit + 1, offset) as Record<string, unknown>[];
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? String(offset + limit) : null, category };
  }

  searchParcels(centreId: string, query: string, limit: number, status?: string) {
    const like = `%${query.trim()}%`;
    return this.db.prepare("SELECT id,tracking_number AS trackingNumber,label_name AS labelName,recipient_name AS recipient,status,location_label AS location,received_at AS receivedAt,ready_at AS readyAt,updated_at AS updatedAt FROM parcel_read_model WHERE collection_centre_id=? AND (tracking_number LIKE ? OR recipient_name LIKE ? OR student_id LIKE ?) AND (? IS NULL OR status=?) ORDER BY updated_at DESC,id ASC LIMIT ?").all(centreId, like, like, like, status ?? null, status ?? null, limit);
  }

  context(actorId: string): EngineContext {
    return {
      now: () => new Date(),
      id: (prefix) => `${prefix}-${randomUUID()}`,
      code: () => `UM-${chars(4)}-${chars(4)}`,
      actorId,
      credentialTtlMs: config.credentialTtlMs,
    };
  }

  /** Runs an engine operation atomically and queues emails for any new notifications. */
  mutate<T extends { data: DemoData }>(actorId: string, op: (data: DemoData, ctx: EngineContext) => Result<T>): Result<Omit<T, "data">> {
    return this.tx(() => {
      const before = this.read();
      const res = op(before, this.context(actorId));
      if (!res.ok) return res;
      const { data, ...rest } = res.value;
      this.db.prepare("UPDATE app_state SET data = ?, revision = revision + 1, updated_at = ? WHERE id = 1").run(JSON.stringify(data), new Date().toISOString());
      this.rebuildReadModel(data);
      const known = new Set(before.notifications.map((n) => n.id));
      const enqueue = this.db.prepare("INSERT OR IGNORE INTO email_outbox (id,notification_id,recipient,subject,body,created_at) VALUES (?,?,?,?,?,?)");
      for (const n of data.notifications) {
        if (!known.has(n.id) && n.email) enqueue.run(randomUUID(), n.id, n.email.to, n.email.subject, n.email.body, n.createdAt);
      }
      return { ok: true as const, value: rest };
    });
  }

  /** Non-Result writes (e.g. marking notifications read). */
  replace(fn: (data: DemoData) => DemoData) {
    this.tx(() => {
      const data = fn(this.read());
      this.db.prepare("UPDATE app_state SET data = ?, revision = revision + 1, updated_at = ? WHERE id = 1").run(JSON.stringify(data), new Date().toISOString());
      this.rebuildReadModel(data);
    });
  }

  // ---------------------------------------------------------------- outbox

  outbox(limit = 100): OutboxRow[] {
    return this.db
      .prepare("SELECT id,notification_id AS notificationId,recipient,subject,body,status,attempts,last_error AS lastError,created_at AS createdAt,sent_at AS sentAt,next_attempt_at AS nextAttemptAt FROM email_outbox ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as OutboxRow[];
  }

  pendingEmails(maxAttempts: number): OutboxRow[] {
    return this.db
      .prepare("SELECT id,notification_id AS notificationId,recipient,subject,body,status,attempts,last_error AS lastError,created_at AS createdAt,sent_at AS sentAt FROM email_outbox WHERE status = 'pending' AND attempts < ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT 20")
      .all(maxAttempts, new Date().toISOString()) as unknown as OutboxRow[];
  }

  markEmail(id: string, outcome: { sent: true } | { sent: false; error: string; final: boolean }) {
    if (outcome.sent) {
      this.db.prepare("UPDATE email_outbox SET status='sent', attempts=attempts+1, sent_at=?, last_error=NULL WHERE id=?").run(new Date().toISOString(), id);
      // A delivered reset link has no further use in our database.
      this.db.prepare(`UPDATE email_outbox SET body = ? WHERE id = ? AND notification_id LIKE 'password-reset-%'`).run(RESET_BODY_SCRUBBED, id);
    }
    else {
      // Exponential backoff: retry after 1 min, 5 min, 15 min, then 1 h; "failed" after the last attempt (dead letter, shown to staff).
      const row = this.db.prepare("SELECT attempts FROM email_outbox WHERE id = ?").get(id) as { attempts: number } | undefined;
      const delay = RETRY_DELAYS_MS[Math.min(row?.attempts ?? 0, RETRY_DELAYS_MS.length - 1)];
      this.db
        .prepare("UPDATE email_outbox SET status=?, attempts=attempts+1, last_error=?, next_attempt_at=? WHERE id=?")
        .run(outcome.final ? "failed" : "pending", outcome.error.slice(0, 500), new Date(Date.now() + delay).toISOString(), id);
      if (outcome.final) this.db.prepare(`UPDATE email_outbox SET body = ? WHERE id = ? AND notification_id LIKE 'password-reset-%'`).run(RESET_BODY_SCRUBBED, id);
    }
  }

  close() {
    this.db.close();
  }
}
