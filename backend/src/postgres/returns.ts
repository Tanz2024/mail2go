import { createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";
import { centrePolicySchema, collectionDeadline, openDaysBetween, type CentrePolicy } from "../../../frontend/src/lib/domain/policy";
import { suppressPendingParcelEmails } from "./notifications";

/**
 * Centre policies, unclaimed parcels and the return-to-sender workflow (PostgreSQL).
 *
 * Nothing here returns or disposes of a parcel on its own:
 * - a collection deadline exists only when the centre has a saved policy version (no invented defaults);
 * - a return needs a request, authorisation by a *different* person under a policy version that records an
 *   institutional approval reference (also enforced by return_cases CHECK constraints), and then a staff
 *   member confirming the physical hand-back with the courier's reference.
 * Lock order matches the parcel workflows: parcel first, then the return case.
 */

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const eventHash = (value: string) => createHash("sha256").update(value).digest("hex");

export class ReturnError extends Error {
  constructor(public code: "NOT_FOUND" | "VALIDATION" | "INVALID_TRANSITION" | "FORBIDDEN" | "POLICY_VIOLATION", message: string) { super(message); }
}

/** Policy fields the PostgreSQL runtime acts on today. The rest are stored and versioned but not yet enforced. */
export const ENFORCED_POLICY_FIELDS = ["timeZone", "operatingHours", "closures", "holdingPeriodDays", "gracePeriodDays", "escalationAfterDays", "returnToSender"] as const;

type Db = Pick<PostgresConnection, "query"> | PostgresTransactionContext;

export interface PolicyVersionRow { id: string; centreId: string; version: number; effectiveFrom: string; createdAt: string; createdBy: string; changeNote: string; policy: CentrePolicy }

const mapVersion = (r: { id: string; collection_centre_id: string; version: number; effective_from: Date; created_at: Date; created_by: string; change_note: string; policy: unknown }): PolicyVersionRow | null => {
  // A stored version that no longer parses is treated as absent: fail safe rather than guess.
  const parsed = centrePolicySchema.safeParse(r.policy);
  return parsed.success ? { id: r.id, centreId: r.collection_centre_id, version: r.version, effectiveFrom: new Date(r.effective_from).toISOString(), createdAt: new Date(r.created_at).toISOString(), createdBy: r.created_by, changeNote: r.change_note, policy: parsed.data } : null;
};

/** The policy version in force at a centre (latest effective; ties go to the higher version), or null when none was saved. */
export async function effectivePolicyVersion(db: Db, centreId: string, at: Date = new Date()): Promise<PolicyVersionRow | null> {
  const r = await db.query(`SELECT id,collection_centre_id,version,effective_from,created_at,created_by,change_note,policy FROM centre_policy_versions WHERE collection_centre_id=$1 AND effective_from<=$2 ORDER BY effective_from DESC, version DESC LIMIT 1`, [centreId, at]);
  return r.rows[0] ? mapVersion(r.rows[0] as never) : null;
}

export async function policyHistory(db: Db, centreId: string, limit = 50): Promise<PolicyVersionRow[]> {
  const r = await db.query(`SELECT id,collection_centre_id,version,effective_from,created_at,created_by,change_note,policy FROM centre_policy_versions WHERE collection_centre_id=$1 ORDER BY version DESC LIMIT $2`, [centreId, limit]);
  return r.rows.map((row) => mapVersion(row as never)).filter((v): v is PolicyVersionRow => !!v);
}

async function audit(tx: PostgresTransactionContext, actorId: string, centreId: string, action: string, entityType: string, entityId: string, metadata: Record<string, unknown>) {
  const auditId = id("audit");
  await tx.query(`INSERT INTO audit_events (id,actor_id,campus_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) SELECT $1,$2,campus_id,id,$4,$5,$6,$7::jsonb,$8 FROM collection_centres WHERE id=$3`,
    [auditId, actorId, centreId, action, entityType, entityId, JSON.stringify(metadata), eventHash(`${auditId}:${actorId}:${action}:${entityId}`)]);
}

async function parcelEvent(tx: PostgresTransactionContext, parcelId: string, actorId: string, type: string, metadata: Record<string, unknown>, from?: string, to?: string) {
  await tx.query(`INSERT INTO parcel_events (id,parcel_id,event_type,from_status,to_status,actor_id,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [id("event"), parcelId, type, from ?? null, to ?? null, actorId, JSON.stringify(metadata)]);
}

/**
 * Saves the next policy version. Versions are append-only, can't be backdated and can be scheduled at most a
 * year ahead. Concurrent saves for one centre are serialised on the centre row (the UNIQUE version is the hard guard).
 */
export async function savePolicyVersion(db: PostgresConnection, actorId: string, input: { centreId: string; effectiveFrom?: string; changeNote: string; policy: unknown }, now = new Date()) {
  const parsed = centrePolicySchema.safeParse(input.policy);
  if (!parsed.success) throw new ReturnError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid policy.");
  const note = input.changeNote?.trim() ?? "";
  if (note.length < 5 || note.length > 500) throw new ReturnError("VALIDATION", "Describe the change (5–500 characters).");
  const effective = input.effectiveFrom ? new Date(input.effectiveFrom) : now;
  if (Number.isNaN(effective.getTime())) throw new ReturnError("VALIDATION", "Invalid effective date.");
  if (effective.getTime() < now.getTime() - 60_000) throw new ReturnError("VALIDATION", "Policies can't take effect in the past.");
  if (effective.getTime() > now.getTime() + 366 * 864e5) throw new ReturnError("VALIDATION", "Policies can be scheduled at most a year ahead.");
  return db.transaction(async (tx) => {
    if (!(await tx.query(`SELECT id FROM collection_centres WHERE id=$1 FOR UPDATE`, [input.centreId])).rows[0]) throw new ReturnError("NOT_FOUND", "Unknown collection centre.");
    const before = await effectivePolicyVersion(tx, input.centreId, now);
    const next = Number((await tx.query<{ n: number }>(`SELECT COALESCE(max(version),0)+1 AS n FROM centre_policy_versions WHERE collection_centre_id=$1`, [input.centreId])).rows[0].n);
    const versionId = id("pol");
    await tx.query(`INSERT INTO centre_policy_versions (id,collection_centre_id,version,effective_from,policy,change_note,created_by) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`, [versionId, input.centreId, next, effective, JSON.stringify(parsed.data), note, actorId]);
    await audit(tx, actorId, input.centreId, "policy.changed", "centre_policy", versionId, {
      version: next, effectiveFrom: effective.toISOString(), changeNote: note, previousVersion: before?.version ?? null,
      returnToSender: parsed.data.returnToSender.enabled ? "enabled" : "disabled", holdingPeriodDays: parsed.data.holdingPeriodDays, gracePeriodDays: parsed.data.gracePeriodDays,
    });
    return (await policyHistory(tx, input.centreId, 1))[0];
  });
}

// ---------------------------------------------------------------- unclaimed parcels

export interface UnclaimedRow {
  parcelId: string; trackingNumber: string; centreId: string; status: "ready" | "on_hold"; readyAt: string;
  openDaysInStorage: number | null; calendarDaysInStorage: number; deadline: string | null; overdue: boolean; escalated: boolean;
  remindersSent: number; returnCase: { id: string; status: ReturnStatus } | null; hasRecipient: boolean;
  /** No saved policy for the centre: no deadline is assumed and the parcel can't enter the return workflow on time grounds. */
  policyMissing: boolean;
}
export type ReturnStatus = "review" | "authorized" | "returned" | "cancelled";
export interface ReturnCaseRow {
  id: string; parcelId: string; trackingNumber: string; centreId: string; status: ReturnStatus; reason: string;
  requestedBy: string; requestedAt: string; authorizedBy?: string; authorizedAt?: string; policyVersionId?: string; approvalReference?: string;
  returnedBy?: string; returnedAt?: string; carrierReference?: string; cancelledBy?: string; cancelledAt?: string; cancelReason?: string; notes: never[];
}

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : undefined);

export async function unclaimedView(db: Db, centres: string[], now = new Date()) {
  if (!centres.length) return { items: [], returns: [], summary: { waiting: 0, overdue: 0, escalated: 0, openReturns: 0 }, policyMissingCentres: [] as string[] };
  const policies = new Map<string, PolicyVersionRow | null>();
  for (const c of centres) policies.set(c, await effectivePolicyVersion(db, c, now));
  const parcels = await db.query<{ id: string; tracking_number: string; collection_centre_id: string; status: "ready" | "on_hold"; ready_at: Date; student_user_id: string | null; reminders: string; case_id: string | null; case_status: ReturnStatus | null }>(
    `SELECT p.id,p.tracking_number,p.collection_centre_id,p.status,p.ready_at,p.student_user_id,
       (SELECT count(*) FROM parcel_reminders r WHERE r.parcel_id=p.id AND r.ready_at=p.ready_at) AS reminders,
       rc.id AS case_id, rc.status AS case_status
     FROM parcels p LEFT JOIN return_cases rc ON rc.parcel_id=p.id AND rc.status IN ('review','authorized')
     WHERE p.collection_centre_id = ANY($1) AND p.ready_at IS NOT NULL AND p.status IN ('ready','on_hold')
     ORDER BY p.ready_at LIMIT 500`, [centres]);
  const items: UnclaimedRow[] = parcels.rows.map((p) => {
    const version = policies.get(p.collection_centre_id) ?? null;
    const ready = new Date(p.ready_at);
    const deadline = version ? collectionDeadline(version.policy, ready) : null;
    const openDays = version ? openDaysBetween(version.policy, ready, now) : null;
    return {
      parcelId: p.id, trackingNumber: p.tracking_number, centreId: p.collection_centre_id, status: p.status, readyAt: ready.toISOString(),
      openDaysInStorage: openDays, calendarDaysInStorage: Math.floor((now.getTime() - ready.getTime()) / 864e5),
      deadline: deadline?.toISOString() ?? null, overdue: !!deadline && now.getTime() > deadline.getTime(),
      escalated: !!version && openDays !== null && openDays >= version.policy.escalationAfterDays,
      remindersSent: Number(p.reminders), returnCase: p.case_id ? { id: p.case_id, status: p.case_status! } : null, hasRecipient: !!p.student_user_id, policyMissing: !version,
    };
  }).sort((a, b) => (b.openDaysInStorage ?? -1) - (a.openDaysInStorage ?? -1) || a.readyAt.localeCompare(b.readyAt));
  const cases = await db.query(`SELECT rc.*,p.tracking_number FROM return_cases rc JOIN parcels p ON p.id=rc.parcel_id WHERE rc.collection_centre_id = ANY($1) ORDER BY rc.requested_at DESC LIMIT 200`, [centres]);
  const returns: ReturnCaseRow[] = cases.rows.map((r: any) => ({
    id: r.id, parcelId: r.parcel_id, trackingNumber: r.tracking_number, centreId: r.collection_centre_id, status: r.status, reason: r.reason,
    requestedBy: r.requested_by, requestedAt: iso(r.requested_at)!, authorizedBy: r.authorized_by ?? undefined, authorizedAt: iso(r.authorized_at), policyVersionId: r.policy_version_id ?? undefined,
    approvalReference: r.approval_reference ?? undefined, returnedBy: r.returned_by ?? undefined, returnedAt: iso(r.returned_at), carrierReference: r.carrier_reference ?? undefined,
    cancelledBy: r.cancelled_by ?? undefined, cancelledAt: iso(r.cancelled_at), cancelReason: r.cancel_reason ?? undefined, notes: [],
  }));
  return {
    items, returns,
    summary: { waiting: items.length, overdue: items.filter((i) => i.overdue).length, escalated: items.filter((i) => i.escalated).length, openReturns: returns.filter((r) => r.status === "review" || r.status === "authorized").length },
    policyMissingCentres: centres.filter((c) => !policies.get(c)),
  };
}

// ---------------------------------------------------------------- return-to-sender workflow

async function lockParcel(tx: PostgresTransactionContext, parcelId: string) {
  const p = (await tx.query<{ id: string; status: string; ready_at: Date | null; hold_reason: string | null; collection_centre_id: string; storage_location_id: string | null }>(`SELECT id,status,ready_at,hold_reason,collection_centre_id,storage_location_id FROM parcels WHERE id=$1 FOR UPDATE`, [parcelId])).rows[0];
  if (!p) throw new ReturnError("NOT_FOUND", "Parcel not found.");
  return p;
}

/** Locks the case's parcel, then the case itself (same order as handover and corrections). */
async function lockCase(tx: PostgresTransactionContext, caseId: string) {
  const ref = (await tx.query<{ parcel_id: string }>(`SELECT parcel_id FROM return_cases WHERE id=$1`, [caseId])).rows[0];
  if (!ref) throw new ReturnError("NOT_FOUND", "Return case not found.");
  const parcel = await lockParcel(tx, ref.parcel_id);
  const c = (await tx.query<{ id: string; parcel_id: string; collection_centre_id: string; status: ReturnStatus; requested_by: string; authorized_by: string | null }>(`SELECT id,parcel_id,collection_centre_id,status,requested_by,authorized_by FROM return_cases WHERE id=$1 FOR UPDATE`, [caseId])).rows[0];
  return { parcel, c };
}

/** The centre a return case belongs to (for the caller's permission check). */
export async function returnCaseCentre(db: Db, caseId: string): Promise<string> {
  const r = (await db.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM return_cases WHERE id=$1`, [caseId])).rows[0];
  if (!r) throw new ReturnError("NOT_FOUND", "Return case not found.");
  return r.collection_centre_id;
}

export async function parcelCentre(db: Db, parcelId: string): Promise<string> {
  const r = (await db.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM parcels WHERE id=$1`, [parcelId])).rows[0];
  if (!r) throw new ReturnError("NOT_FOUND", "Parcel not found.");
  return r.collection_centre_id;
}

/** Step 1: open a return review for a parcel past its approved deadline (or an unmatched parcel on hold). Nothing moves yet. */
export async function requestReturn(db: PostgresConnection, actorId: string, input: { parcelId: string; reason: string }, now = new Date()) {
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 5 || reason.length > 280) throw new ReturnError("VALIDATION", "Give a reason for the return review (5–280 characters).");
  try {
    return await db.transaction(async (tx) => {
      const parcel = await lockParcel(tx, input.parcelId);
      if (parcel.status !== "ready" && parcel.status !== "on_hold") throw new ReturnError("INVALID_TRANSITION", "Only waiting or on-hold parcels can be reviewed for return.");
      if ((await tx.query(`SELECT 1 FROM return_cases WHERE parcel_id=$1 AND status IN ('review','authorized')`, [parcel.id])).rows[0]) throw new ReturnError("INVALID_TRANSITION", "This parcel already has an open return case.");
      const version = await effectivePolicyVersion(tx, parcel.collection_centre_id, now);
      const unmatched = parcel.status === "on_hold" && parcel.hold_reason === "unmatched_recipient";
      if (!unmatched) {
        if (!version) throw new ReturnError("POLICY_VIOLATION", "This centre has no saved collection policy, so no parcel is overdue yet. An administrator must record the approved holding period first.");
        if (!parcel.ready_at || now.getTime() <= collectionDeadline(version.policy, new Date(parcel.ready_at)).getTime()) throw new ReturnError("POLICY_VIOLATION", "This parcel is still within its holding period.");
      }
      const caseId = id("ret");
      await tx.query(`INSERT INTO return_cases (id,parcel_id,collection_centre_id,status,reason,requested_by,requested_at) VALUES ($1,$2,$3,'review',$4,$5,$6)`, [caseId, parcel.id, parcel.collection_centre_id, reason, actorId, now]);
      await parcelEvent(tx, parcel.id, actorId, "return.requested", { caseId, grounds: unmatched ? "unmatched_on_hold" : "overdue", policyVersion: version?.version ?? null });
      await audit(tx, actorId, parcel.collection_centre_id, "return.requested", "return_case", caseId, { parcelId: parcel.id, reason, grounds: unmatched ? "unmatched_on_hold" : "overdue" });
      return { id: caseId, status: "review" as const };
    });
  } catch (error) {
    // return_cases_one_open_idx: a concurrent request for the same parcel won the race.
    if ((error as { code?: string }).code === "23505") throw new ReturnError("INVALID_TRANSITION", "This parcel already has an open return case.");
    throw error;
  }
}

/** Step 2: a different authorised person approves under the centre's approved policy (the caller checks return.authorize). */
export async function authorizeReturn(db: PostgresConnection, actorId: string, caseId: string, note = "", now = new Date()) {
  return db.transaction(async (tx) => {
    const { parcel, c } = await lockCase(tx, caseId);
    if (c.status !== "review") throw new ReturnError("INVALID_TRANSITION", c.status === "authorized" ? "This return was already authorised." : "Only cases under review can be authorised.");
    if (c.requested_by === actorId) throw new ReturnError("FORBIDDEN", "A second staff member must authorise the return. You opened this case.");
    if (parcel.status !== "ready" && parcel.status !== "on_hold") throw new ReturnError("INVALID_TRANSITION", "This parcel is no longer waiting at the centre.");
    const version = await effectivePolicyVersion(tx, c.collection_centre_id, now);
    if (!version || !version.policy.returnToSender.enabled || !version.policy.returnToSender.approvalReference) throw new ReturnError("POLICY_VIOLATION", "Return-to-sender isn't enabled by an approved policy for this centre.");
    const text = note.trim().slice(0, 280);
    await tx.query(`UPDATE return_cases SET status='authorized',authorized_by=$2,authorized_at=$3,policy_version_id=$4,approval_reference=$5 WHERE id=$1 AND status='review'`, [caseId, actorId, now, version.id, version.policy.returnToSender.approvalReference]);
    await parcelEvent(tx, parcel.id, actorId, "return.authorized", { caseId, policyVersion: version.version });
    await audit(tx, actorId, c.collection_centre_id, "return.authorized", "return_case", caseId, { parcelId: parcel.id, policyVersion: version.version, approvalReference: version.policy.returnToSender.approvalReference, ...(text ? { note: text } : {}) });
    return { id: caseId, status: "authorized" as const };
  });
}

/**
 * Step 3: record the physical hand-back to the courier. Voids pickup codes and collector permissions, frees the
 * shelf and closes the parcel as returned. No student email is sent: there is no approved "returned" message yet.
 */
export async function completeReturn(db: PostgresConnection, actorId: string, caseId: string, carrierReference: string, now = new Date()) {
  const ref = carrierReference?.trim() ?? "";
  if (ref.length < 3 || ref.length > 120) throw new ReturnError("VALIDATION", "Enter the courier's return reference (3–120 characters).");
  return db.transaction(async (tx) => {
    const { parcel, c } = await lockCase(tx, caseId);
    if (c.status !== "authorized") throw new ReturnError("INVALID_TRANSITION", c.status === "returned" ? "This return was already recorded." : "The return must be authorised before the parcel leaves.");
    const version = await effectivePolicyVersion(tx, c.collection_centre_id, now);
    if (!version?.policy.returnToSender.enabled) throw new ReturnError("POLICY_VIOLATION", "Return-to-sender was disabled after authorisation. Review the case again.");
    if (parcel.status !== "ready" && parcel.status !== "on_hold") throw new ReturnError("INVALID_TRANSITION", "This parcel is no longer waiting at the centre.");
    const revoked = await tx.query(`UPDATE pickup_credentials SET revoked_at=$2 WHERE parcel_id=$1 AND redeemed_at IS NULL AND revoked_at IS NULL RETURNING id`, [parcel.id, now]);
    const proxies = await tx.query(`UPDATE proxy_requests SET status='cancelled',cancelled_at=$2,authorization_code_hash=NULL,authorization_code_ciphertext=NULL WHERE parcel_id=$1 AND status IN ('pending','approved') RETURNING id`, [parcel.id, now]);
    await tx.query(`UPDATE parcels SET status='returned',returned_at=$2,storage_location_id=NULL,updated_at=$2 WHERE id=$1`, [parcel.id, now]);
    await tx.query(`UPDATE return_cases SET status='returned',returned_by=$2,returned_at=$3,carrier_reference=$4 WHERE id=$1 AND status='authorized'`, [caseId, actorId, now, ref]);
    await suppressPendingParcelEmails(tx, parcel.id, ["received", "ready", "hold", "released", "reminder"], "parcel returned to sender");
    await parcelEvent(tx, parcel.id, actorId, "return.completed", { caseId, credentialsRevoked: revoked.rows.length, collectorPermissionsCancelled: proxies.rows.length, storageReleased: !!parcel.storage_location_id }, parcel.status, "returned");
    await audit(tx, actorId, c.collection_centre_id, "return.completed", "return_case", caseId, { parcelId: parcel.id, carrierReference: ref, credentialsRevoked: revoked.rows.length, storageReleased: parcel.storage_location_id });
    return { id: caseId, status: "returned" as const };
  });
}

export async function cancelReturn(db: PostgresConnection, actorId: string, caseId: string, reason: string, now = new Date()) {
  const text = reason?.trim() ?? "";
  if (text.length < 3 || text.length > 280) throw new ReturnError("VALIDATION", "Give a reason for cancelling (3–280 characters).");
  return db.transaction(async (tx) => {
    const { parcel, c } = await lockCase(tx, caseId);
    if (c.status !== "review" && c.status !== "authorized") throw new ReturnError("INVALID_TRANSITION", "This return case is already closed.");
    await tx.query(`UPDATE return_cases SET status='cancelled',cancelled_by=$2,cancelled_at=$3,cancel_reason=$4 WHERE id=$1`, [caseId, actorId, now, text]);
    await parcelEvent(tx, parcel.id, actorId, "return.cancelled", { caseId });
    await audit(tx, actorId, c.collection_centre_id, "return.cancelled", "return_case", caseId, { parcelId: parcel.id, reason: text, previousStatus: c.status });
    return { id: caseId, status: "cancelled" as const };
  });
}

/**
 * Called inside the handover transaction (parcel already locked). An authorised return blocks the handover —
 * the parcel may already be set aside for the courier — while a case still under review is closed because the
 * student turned up.
 */
export async function guardHandoverAgainstReturn(tx: PostgresTransactionContext, parcelId: string, actorId: string, centreId: string) {
  const open = (await tx.query<{ id: string; status: ReturnStatus }>(`SELECT id,status FROM return_cases WHERE parcel_id=$1 AND status IN ('review','authorized') FOR UPDATE`, [parcelId])).rows[0];
  if (!open) return;
  if (open.status === "authorized") throw new Error("This parcel is authorised for return to the sender. Cancel the return case before handing it over.");
  await tx.query(`UPDATE return_cases SET status='cancelled',cancelled_by=$2,cancelled_at=now(),cancel_reason='Collected by the recipient during return review' WHERE id=$1`, [open.id, actorId]);
  await audit(tx, actorId, centreId, "return.cancelled", "return_case", open.id, { parcelId, reason: "collected during review" });
}
