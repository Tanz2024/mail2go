import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { ID } from "../../frontend/src/lib/types";
import { isPermission, type Permission, type PermissionGrant, type ScopeType } from "../../frontend/src/lib/domain/permissions";
import type { LegalHold, RetentionCategory, RetentionPolicy } from "../../frontend/src/lib/domain/retention";
import { redactText } from "./security-log";

/**
 * Institutional identity, authorization and governance records (SQLite runtime).
 *
 * Kept in normalised tables next to the domain document so that sign-in and
 * permission checks never depend on client input, and so security events can be
 * append-only (UPDATE/DELETE are blocked by triggers).
 */

export interface Membership {
  id: string;
  accountId: string;
  campusId: string;
  centreId: string | null;
  role: "student" | "staff";
  source: string;
  active: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export interface GrantRow extends PermissionGrant {
  id: string;
  accountId: string;
  grantedBy: string;
  grantedAt: string;
  source: string;
  revokedBy: string | null;
}

export interface SecurityEvent {
  id: string;
  at: string;
  action: string;
  actorId: string | null;
  accountId: string | null;
  centreId: string | null;
  detail: string;
  requestId: string | null;
}

export interface IdentityLink {
  issuer: string;
  subject: string;
  accountId: string;
  linkedAt: string;
  linkedBy: string;
  source: string;
}

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS identity_links (issuer TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, linked_at TEXT NOT NULL, linked_by TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY (issuer, subject), UNIQUE (account_id, issuer));
  CREATE TABLE IF NOT EXISTS memberships (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, campus_id TEXT NOT NULL, centre_id TEXT, role TEXT NOT NULL CHECK (role IN ('student','staff')), source TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, revoked_at TEXT, revoked_by TEXT);
  CREATE INDEX IF NOT EXISTS memberships_account ON memberships(account_id, active);
  CREATE TABLE IF NOT EXISTS permission_grants (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, permission TEXT NOT NULL, scope_type TEXT NOT NULL CHECK (scope_type IN ('university','campus','centre')), scope_id TEXT NOT NULL, granted_by TEXT NOT NULL, granted_at TEXT NOT NULL, source TEXT NOT NULL, revoked_at TEXT, revoked_by TEXT);
  CREATE INDEX IF NOT EXISTS permission_grants_account ON permission_grants(account_id);
  CREATE TABLE IF NOT EXISTS security_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, actor_id TEXT, account_id TEXT, centre_id TEXT, detail TEXT NOT NULL, request_id TEXT);
  CREATE INDEX IF NOT EXISTS security_events_at ON security_events(at);
  CREATE INDEX IF NOT EXISTS security_events_action ON security_events(action, at);
  CREATE TRIGGER IF NOT EXISTS security_events_no_update BEFORE UPDATE ON security_events BEGIN SELECT RAISE(ABORT, 'security_events is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS security_events_no_delete BEFORE DELETE ON security_events BEGIN SELECT RAISE(ABORT, 'security_events is append-only'); END;
  CREATE TABLE IF NOT EXISTS oidc_pending (state_hash TEXT PRIMARY KEY, nonce TEXT NOT NULL, verifier TEXT NOT NULL, next TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS retention_policies (category TEXT PRIMARY KEY, retention_days INTEGER, approval_reference TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS legal_holds (id TEXT PRIMARY KEY, scope_type TEXT NOT NULL CHECK (scope_type IN ('parcel','student','centre')), scope_id TEXT NOT NULL, reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, released_by TEXT, released_at TEXT);
  CREATE TABLE IF NOT EXISTS alert_state (rule_id TEXT PRIMARY KEY, state TEXT NOT NULL, since TEXT NOT NULL, last_notified_at TEXT, value REAL);
  CREATE TABLE IF NOT EXISTS alert_rules (rule_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, threshold REAL NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS worker_heartbeats (name TEXT PRIMARY KEY, at TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT);
  CREATE TABLE IF NOT EXISTS rate_limit_counters (key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (key, window_start));
`;

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();

export class InstitutionStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
  }

  // ------------------------------------------------------------- security events (append-only)

  recordEvent(e: { action: string; actorId?: string | null; accountId?: string | null; centreId?: string | null; detail: string; requestId?: string | null; at?: string }): SecurityEvent {
    const event: SecurityEvent = { id: `sec-${randomUUID()}`, at: e.at ?? now(), action: e.action, actorId: e.actorId ?? null, accountId: e.accountId ?? null, centreId: e.centreId ?? null, detail: redactText(e.detail).slice(0, 500), requestId: e.requestId ?? null };
    this.db.prepare("INSERT INTO security_events (id,at,action,actor_id,account_id,centre_id,detail,request_id) VALUES (?,?,?,?,?,?,?,?)").run(event.id, event.at, event.action, event.actorId, event.accountId, event.centreId, event.detail, event.requestId);
    return event;
  }

  events(opts: { since?: string; limit?: number } = {}): SecurityEvent[] {
    return this.db
      .prepare("SELECT id,at,action,actor_id AS actorId,account_id AS accountId,centre_id AS centreId,detail,request_id AS requestId FROM security_events WHERE at >= ? ORDER BY seq DESC LIMIT ?")
      .all(opts.since ?? "", opts.limit ?? 20_000) as unknown as SecurityEvent[];
  }

  countEvents(actionPrefix: string, sinceIso: string, centres?: readonly string[]): number {
    const rows = this.db.prepare("SELECT centre_id AS centreId, COUNT(*) AS n FROM security_events WHERE action LIKE ? AND at >= ? GROUP BY centre_id").all(`${actionPrefix}%`, sinceIso) as { centreId: string | null; n: number }[];
    return rows.filter((r) => !centres || (r.centreId && centres.includes(r.centreId))).reduce((s, r) => s + Number(r.n), 0);
  }

  // ------------------------------------------------------------- identity links

  findLink(issuer: string, subject: string): IdentityLink | null {
    return (this.db.prepare("SELECT issuer,subject,account_id AS accountId,linked_at AS linkedAt,linked_by AS linkedBy,source FROM identity_links WHERE issuer = ? AND subject = ?").get(issuer, subject) as IdentityLink | undefined) ?? null;
  }

  linksForAccount(accountId: string): IdentityLink[] {
    return this.db.prepare("SELECT issuer,subject,account_id AS accountId,linked_at AS linkedAt,linked_by AS linkedBy,source FROM identity_links WHERE account_id = ?").all(accountId) as unknown as IdentityLink[];
  }

  /**
   * Links an issuer/subject pair to an account. Refuses if the identity is already
   * linked elsewhere, or the account already has a different subject at that issuer.
   */
  createLink(l: Omit<IdentityLink, "linkedAt">): { ok: true } | { ok: false; reason: string } {
    const existing = this.findLink(l.issuer, l.subject);
    if (existing) return existing.accountId === l.accountId ? { ok: true } : { ok: false, reason: "This institutional identity is already linked to another account." };
    const other = this.db.prepare("SELECT subject FROM identity_links WHERE account_id = ? AND issuer = ?").get(l.accountId, l.issuer) as { subject: string } | undefined;
    if (other) return { ok: false, reason: "This account is already linked to a different identity at this provider." };
    this.db.prepare("INSERT INTO identity_links (issuer,subject,account_id,linked_at,linked_by,source) VALUES (?,?,?,?,?,?)").run(l.issuer, l.subject, l.accountId, now(), l.linkedBy, l.source);
    return { ok: true };
  }

  // ------------------------------------------------------------- memberships

  memberships(accountId: string, includeRevoked = false): Membership[] {
    const rows = this.db.prepare(`SELECT id,account_id AS accountId,campus_id AS campusId,centre_id AS centreId,role,source,active,created_at AS createdAt,revoked_at AS revokedAt FROM memberships WHERE account_id = ? ${includeRevoked ? "" : "AND active = 1"} ORDER BY created_at`).all(accountId) as Row[];
    return rows.map((r) => ({ ...(r as unknown as Membership), active: !!r.active }));
  }

  addMembership(m: { accountId: string; campusId: string; centreId: string | null; role: "student" | "staff"; source: string }): Membership {
    const id = `mem-${randomUUID()}`;
    this.db.prepare("INSERT INTO memberships (id,account_id,campus_id,centre_id,role,source,active,created_at) VALUES (?,?,?,?,?,?,1,?)").run(id, m.accountId, m.campusId, m.centreId, m.role, m.source, now());
    return this.memberships(m.accountId).find((x) => x.id === id)!;
  }

  revokeMembership(id: string, by: string) {
    this.db.prepare("UPDATE memberships SET active = 0, revoked_at = ?, revoked_by = ? WHERE id = ? AND active = 1").run(now(), by, id);
  }

  revokeAllMemberships(accountId: string, by: string) {
    this.db.prepare("UPDATE memberships SET active = 0, revoked_at = ?, revoked_by = ? WHERE account_id = ? AND active = 1").run(now(), by, accountId);
  }

  /** Staff may operate only through an active staff membership at their centre. */
  activeStaffMembership(accountId: string, centreId: string | undefined): Membership | null {
    if (!centreId) return null;
    return this.memberships(accountId).find((m) => m.role === "staff" && m.centreId === centreId) ?? null;
  }

  hasAnyMembership(accountId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM memberships WHERE account_id = ?").get(accountId);
  }

  // ------------------------------------------------------------- permission grants

  grants(accountId: string, includeRevoked = false): GrantRow[] {
    const rows = this.db
      .prepare(`SELECT id,account_id AS accountId,permission,scope_type AS scopeType,scope_id AS scopeId,granted_by AS grantedBy,granted_at AS grantedAt,source,revoked_at AS revokedAt,revoked_by AS revokedBy FROM permission_grants WHERE account_id = ? ${includeRevoked ? "" : "AND revoked_at IS NULL"} ORDER BY granted_at`)
      .all(accountId) as unknown as GrantRow[];
    return rows.filter((g) => isPermission(g.permission));
  }

  grant(g: { accountId: string; permission: Permission; scopeType: ScopeType; scopeId: ID; grantedBy: string; source: string }): GrantRow {
    const dup = this.grants(g.accountId).find((x) => x.permission === g.permission && x.scopeType === g.scopeType && x.scopeId === g.scopeId);
    if (dup) return dup;
    const id = `grant-${randomUUID()}`;
    this.db.prepare("INSERT INTO permission_grants (id,account_id,permission,scope_type,scope_id,granted_by,granted_at,source) VALUES (?,?,?,?,?,?,?,?)").run(id, g.accountId, g.permission, g.scopeType, g.scopeId, g.grantedBy, now(), g.source);
    return this.grants(g.accountId).find((x) => x.id === id)!;
  }

  revokeGrant(id: string, by: string): GrantRow | null {
    const row = this.db.prepare("SELECT account_id AS accountId FROM permission_grants WHERE id = ? AND revoked_at IS NULL").get(id) as { accountId: string } | undefined;
    if (!row) return null;
    this.db.prepare("UPDATE permission_grants SET revoked_at = ?, revoked_by = ? WHERE id = ?").run(now(), by, id);
    return this.grants(row.accountId, true).find((g) => g.id === id) ?? null;
  }

  revokeAllGrants(accountId: string, by: string) {
    this.db.prepare("UPDATE permission_grants SET revoked_at = ?, revoked_by = ? WHERE account_id = ? AND revoked_at IS NULL").run(now(), by, accountId);
  }

  // ------------------------------------------------------------- OIDC pending state (shared, single use)

  savePending(stateHash: string, p: { nonce: string; verifier: string; next: string }) {
    const t = Date.now();
    this.db.prepare("DELETE FROM oidc_pending WHERE created_at < ?").run(t - 10 * 60_000);
    this.db.prepare("INSERT INTO oidc_pending (state_hash,nonce,verifier,next,created_at) VALUES (?,?,?,?,?)").run(stateHash, p.nonce, p.verifier, p.next, t);
  }

  /** Atomically consumes the state: a replayed state finds nothing. */
  takePending(stateHash: string): { nonce: string; verifier: string; next: string; createdAt: number } | null {
    const row = this.db.prepare("DELETE FROM oidc_pending WHERE state_hash = ? RETURNING nonce,verifier,next,created_at AS createdAt").get(stateHash) as { nonce: string; verifier: string; next: string; createdAt: number } | undefined;
    return row ?? null;
  }

  // ------------------------------------------------------------- retention & holds

  retentionPolicies(): RetentionPolicy[] {
    return this.db.prepare("SELECT category,retention_days AS retentionDays,approval_reference AS approvalReference,updated_by AS updatedBy,updated_at AS updatedAt FROM retention_policies").all() as unknown as RetentionPolicy[];
  }

  setRetentionPolicy(p: { category: RetentionCategory; retentionDays: number | null; approvalReference: string | null; updatedBy: string }) {
    this.db
      .prepare("INSERT INTO retention_policies (category,retention_days,approval_reference,updated_by,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(category) DO UPDATE SET retention_days=excluded.retention_days, approval_reference=excluded.approval_reference, updated_by=excluded.updated_by, updated_at=excluded.updated_at")
      .run(p.category, p.retentionDays, p.approvalReference, p.updatedBy, now());
  }

  legalHolds(): LegalHold[] {
    return this.db.prepare("SELECT id,scope_type AS scopeType,scope_id AS scopeId,reason,created_by AS createdBy,created_at AS createdAt,released_by AS releasedBy,released_at AS releasedAt FROM legal_holds ORDER BY created_at DESC").all() as unknown as LegalHold[];
  }

  addLegalHold(h: { scopeType: LegalHold["scopeType"]; scopeId: string; reason: string; createdBy: string }): LegalHold {
    const id = `hold-${randomUUID()}`;
    this.db.prepare("INSERT INTO legal_holds (id,scope_type,scope_id,reason,created_by,created_at) VALUES (?,?,?,?,?,?)").run(id, h.scopeType, h.scopeId, h.reason, h.createdBy, now());
    return this.legalHolds().find((x) => x.id === id)!;
  }

  releaseLegalHold(id: string, by: string): boolean {
    return Number((this.db.prepare("UPDATE legal_holds SET released_by = ?, released_at = ? WHERE id = ? AND released_at IS NULL").run(by, now(), id) as { changes: number | bigint }).changes) > 0;
  }

  // ------------------------------------------------------------- workers & alerts

  heartbeat(name: string, ok: boolean, detail = "") {
    this.db.prepare("INSERT INTO worker_heartbeats (name,at,ok,detail) VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET at=excluded.at, ok=excluded.ok, detail=excluded.detail").run(name, now(), ok ? 1 : 0, redactText(detail).slice(0, 300));
  }

  heartbeats(): { name: string; at: string; ok: boolean; detail: string }[] {
    return (this.db.prepare("SELECT name,at,ok,detail FROM worker_heartbeats").all() as Row[]).map((r) => ({ name: String(r.name), at: String(r.at), ok: !!r.ok, detail: String(r.detail ?? "") }));
  }

  alertStates(): { ruleId: string; state: "ok" | "firing"; since: string; lastNotifiedAt: string | null; value: number | null }[] {
    return this.db.prepare("SELECT rule_id AS ruleId,state,since,last_notified_at AS lastNotifiedAt,value FROM alert_state").all() as never;
  }

  setAlertState(ruleId: string, state: "ok" | "firing", since: string, lastNotifiedAt: string | null, value: number | null) {
    this.db.prepare("INSERT INTO alert_state (rule_id,state,since,last_notified_at,value) VALUES (?,?,?,?,?) ON CONFLICT(rule_id) DO UPDATE SET state=excluded.state, since=excluded.since, last_notified_at=excluded.last_notified_at, value=excluded.value").run(ruleId, state, since, lastNotifiedAt, value);
  }

  alertRuleOverrides(): { ruleId: string; enabled: boolean; threshold: number; updatedBy: string; updatedAt: string }[] {
    return (this.db.prepare("SELECT rule_id AS ruleId,enabled,threshold,updated_by AS updatedBy,updated_at AS updatedAt FROM alert_rules").all() as Row[]).map((r) => ({ ruleId: String(r.ruleId), enabled: !!r.enabled, threshold: Number(r.threshold), updatedBy: String(r.updatedBy), updatedAt: String(r.updatedAt) }));
  }

  setAlertRule(ruleId: string, enabled: boolean, threshold: number, by: string) {
    this.db.prepare("INSERT INTO alert_rules (rule_id,enabled,threshold,updated_by,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(rule_id) DO UPDATE SET enabled=excluded.enabled, threshold=excluded.threshold, updated_by=excluded.updated_by, updated_at=excluded.updated_at").run(ruleId, enabled ? 1 : 0, threshold, by, now());
  }
}
