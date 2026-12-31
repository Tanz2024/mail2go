import { createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { previewRetention, PURGE_DISABLED_REASON, PURGE_ENABLED, RETENTION_CATEGORIES, validateRetentionInput, type LegalHold, type RetentionCategory, type RetentionItem, type RetentionPolicy } from "../../../frontend/src/lib/domain/retention";

/**
 * Retention configuration and legal holds (PostgreSQL).
 *
 * Retention periods are recorded and previewed here; deletion.ts carries them out when the operator allows it.
 * Security audit records can never be given a deletion period. Legal holds are scoped to what the administrator may
 * manage and protect the records the existing claim-evidence purge would otherwise clear.
 */

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const eventHash = (value: string) => createHash("sha256").update(value).digest("hex");

export class RetentionError extends Error {
  constructor(public code: "NOT_FOUND" | "VALIDATION" | "INVALID_TRANSITION" | "FORBIDDEN", message: string) { super(message); }
}

type Db = Pick<PostgresConnection, "query">;

const mapHold = (h: any): LegalHold => ({ id: h.id, scopeType: h.scope_type, scopeId: h.scope_id, reason: h.reason, createdBy: h.created_by, createdAt: new Date(h.created_at).toISOString(), releasedBy: h.released_by, releasedAt: h.released_at ? new Date(h.released_at).toISOString() : null });

/** Holds that touch the given centres: on a parcel there, on the centre itself, or on a student of its campus. */
async function scopedHolds(db: Db, centres: string[]): Promise<LegalHold[]> {
  const r = await db.query(`SELECT h.* FROM legal_holds h WHERE
      (h.scope_type='centre' AND h.scope_id = ANY($1))
   OR (h.scope_type='parcel' AND EXISTS (SELECT 1 FROM parcels p WHERE p.id=h.scope_id AND p.collection_centre_id = ANY($1)))
   OR (h.scope_type='student' AND EXISTS (SELECT 1 FROM campus_memberships m JOIN collection_centres c ON c.campus_id=m.campus_id WHERE m.user_id=h.scope_id AND c.id = ANY($1)))
   ORDER BY h.created_at DESC LIMIT 500`, [centres]);
  return r.rows.map(mapHold);
}

export async function retentionPolicies(db: Db): Promise<RetentionPolicy[]> {
  const r = await db.query(`SELECT category,retention_days,approval_reference,updated_by,updated_at FROM retention_policies ORDER BY category`);
  return r.rows.map((p: any) => ({ category: p.category, retentionDays: p.retention_days, approvalReference: p.approval_reference, updatedBy: p.updated_by, updatedAt: new Date(p.updated_at).toISOString() }));
}

/** Impact preview per category, counted only inside the permitted centres. */
export async function retentionView(db: Db, centres: string[], now = new Date()) {
  const items = Object.fromEntries(RETENTION_CATEGORIES.map((c) => [c, [] as RetentionItem[]])) as Record<RetentionCategory, RetentionItem[]>;
  if (centres.length) {
    const rows = async (sql: string) => (await db.query(sql, [centres])).rows.map((r: any) => ({ id: r.id, at: new Date(r.at).toISOString(), parcelId: r.parcel_id ?? null, studentId: r.student_id ?? null, centreId: r.centre_id ?? null }));
    items.operational_audit = await rows(`SELECT a.id,a.created_at AS at,p.id AS parcel_id,p.student_user_id AS student_id,a.collection_centre_id AS centre_id FROM audit_events a LEFT JOIN parcels p ON a.entity_type='parcel' AND p.id=a.entity_id WHERE a.collection_centre_id = ANY($1)`);
    items.security_audit = await rows(`SELECT id,at,NULL AS parcel_id,account_id AS student_id,collection_centre_id AS centre_id FROM security_events WHERE collection_centre_id = ANY($1)`);
    items.collections = await rows(`SELECT id,collected_at AS at,parcel_id,student_user_id AS student_id,collection_centre_id AS centre_id FROM handover_records WHERE collection_centre_id = ANY($1)`);
    items.notifications = await rows(`SELECT n.id,n.created_at AS at,n.parcel_id,n.student_user_id AS student_id,p.collection_centre_id AS centre_id FROM notifications n JOIN parcels p ON p.id=n.parcel_id WHERE p.collection_centre_id = ANY($1)`);
    items.email_outbox = await rows(`SELECT o.id,o.created_at AS at,n.parcel_id,n.student_user_id AS student_id,p.collection_centre_id AS centre_id FROM email_outbox o JOIN notifications n ON n.id=o.notification_id JOIN parcels p ON p.id=n.parcel_id WHERE p.collection_centre_id = ANY($1)`);
    items.returns = await rows(`SELECT rc.id,COALESCE(rc.returned_at,rc.cancelled_at,rc.requested_at) AS at,rc.parcel_id,p.student_user_id AS student_id,rc.collection_centre_id AS centre_id FROM return_cases rc JOIN parcels p ON p.id=rc.parcel_id WHERE rc.collection_centre_id = ANY($1)`);
  }
  const policies = await retentionPolicies(db);
  const holds = await scopedHolds(db, centres);
  return { purgeEnabled: PURGE_ENABLED, purgeDisabledReason: PURGE_DISABLED_REASON, preview: previewRetention(items, policies, holds, now), policies, holds };
}

async function audit(tx: PostgresTransactionContext, actorId: string, centreId: string | null, action: string, entityType: string, entityId: string, metadata: Record<string, unknown>) {
  const auditId = id("audit");
  await tx.query(`INSERT INTO audit_events (id,actor_id,campus_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,(SELECT campus_id FROM collection_centres WHERE id=$3),$3,$4,$5,$6,$7::jsonb,$8)`,
    [auditId, actorId, centreId, action, entityType, entityId, JSON.stringify(metadata), eventHash(`${auditId}:${actorId}:${action}:${entityId}`)]);
}

/** Records a retention period (the caller requires a university-wide retention.manage grant). Nothing is deleted. */
export async function setRetentionPolicy(db: PostgresConnection, actorId: string, input: { category: string; retentionDays: number | null; approvalReference?: string | null }) {
  const problem = validateRetentionInput({ category: input.category, retentionDays: input.retentionDays, approvalReference: input.approvalReference ?? null });
  if (problem) throw new RetentionError("VALIDATION", problem);
  return db.transaction(async (tx) => {
    const before = (await tx.query<{ retention_days: number | null }>(`SELECT retention_days FROM retention_policies WHERE category=$1 FOR UPDATE`, [input.category])).rows[0];
    await tx.query(`INSERT INTO retention_policies (category,retention_days,approval_reference,updated_by,updated_at) VALUES ($1,$2,$3,$4,now())
      ON CONFLICT (category) DO UPDATE SET retention_days=EXCLUDED.retention_days,approval_reference=EXCLUDED.approval_reference,updated_by=EXCLUDED.updated_by,updated_at=now()`,
      [input.category, input.retentionDays, input.approvalReference?.trim() || null, actorId]);
    await audit(tx, actorId, null, "retention.policy_changed", "retention_policy", input.category, { before: before?.retention_days ?? null, after: input.retentionDays, approvalReference: input.approvalReference ? "recorded" : "none" });
    return retentionPolicies(tx);
  });
}

/**
 * The centres a hold target belongs to, used for the caller's legal_hold.manage check. A student counts at
 * every centre of the campuses they belong to; the caller needs the permission at one of them.
 */
export async function holdTargetCentres(db: Db, scopeType: string, scopeId: string): Promise<string[]> {
  if (scopeType === "centre") return (await db.query<{ id: string }>(`SELECT id FROM collection_centres WHERE id=$1`, [scopeId])).rows.map((r) => r.id);
  if (scopeType === "parcel") return (await db.query<{ id: string }>(`SELECT collection_centre_id AS id FROM parcels WHERE id=$1`, [scopeId])).rows.map((r) => r.id);
  if (scopeType === "student") return (await db.query<{ id: string }>(`SELECT DISTINCT c.id FROM campus_memberships m JOIN collection_centres c ON c.campus_id=m.campus_id JOIN student_profiles sp ON sp.user_id=m.user_id WHERE m.user_id=$1`, [scopeId])).rows.map((r) => r.id);
  throw new RetentionError("VALIDATION", "Unknown hold scope.");
}

export async function addLegalHold(db: PostgresConnection, actorId: string, centreId: string, input: { scopeType: "parcel" | "student" | "centre"; scopeId: string; reason: string }) {
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 5 || reason.length > 280) throw new RetentionError("VALIDATION", "Give a reason for the hold (5–280 characters).");
  return db.transaction(async (tx) => {
    const holdId = id("hold");
    const r = await tx.query(`INSERT INTO legal_holds (id,scope_type,scope_id,reason,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [holdId, input.scopeType, input.scopeId, reason, actorId]);
    await audit(tx, actorId, centreId, "retention.legal_hold_added", "legal_hold", holdId, { scopeType: input.scopeType });
    return mapHold(r.rows[0]);
  });
}

export async function releaseLegalHold(db: PostgresConnection, actorId: string, centreId: string, holdId: string) {
  return db.transaction(async (tx) => {
    const r = await tx.query(`UPDATE legal_holds SET released_by=$2,released_at=now() WHERE id=$1 AND released_at IS NULL RETURNING id`, [holdId, actorId]);
    if (!r.rows[0]) throw new RetentionError("INVALID_TRANSITION", "This hold was already released.");
    await audit(tx, actorId, centreId, "retention.legal_hold_released", "legal_hold", holdId, {});
    return { ok: true };
  });
}

export async function legalHold(db: Db, holdId: string): Promise<LegalHold | null> {
  const r = await db.query(`SELECT * FROM legal_holds WHERE id=$1`, [holdId]);
  return r.rows[0] ? mapHold(r.rows[0]) : null;
}

/** SQL condition: true when an active legal hold covers the given parcel, student or centre columns. */
export const UNDER_LEGAL_HOLD = (parcel: string, student: string, centre: string) => `EXISTS (SELECT 1 FROM legal_holds h WHERE h.released_at IS NULL AND (
  (h.scope_type='parcel' AND h.scope_id=${parcel}) OR (h.scope_type='student' AND h.scope_id=${student}) OR (h.scope_type='centre' AND h.scope_id=${centre})))`;
