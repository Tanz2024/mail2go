import type { DemoData, DomainError, ID, Parcel, Result } from "../types";
import { collectionDeadline, effectivePolicy, effectivePolicyVersion, nthOpenDayAfter, openDaysBetween, zonedStartOfDay } from "./policy";
import { pushNotification, recordAudit, setParcelStatus, type EngineContext } from "./engine";

/**
 * Unclaimed parcels: identification, reminders, escalation and the
 * return-to-sender workflow.
 *
 * Timers only ever *identify* parcels and generate reminders. Nothing here
 * disposes of or returns a parcel on its own: a return needs a staff request,
 * a second authorised person, an approved centre policy, and a staff member
 * recording the physical hand-back to the courier.
 */

export type ReturnStatus = "review" | "authorized" | "returned" | "cancelled";

export interface ReturnCase {
  id: ID;
  parcelId: ID;
  centreId: ID;
  status: ReturnStatus;
  reason: string;
  requestedBy: ID;
  requestedAt: string;
  authorizedBy?: ID;
  authorizedAt?: string;
  /** Policy version (with its approval reference) the authorisation relied on. */
  policyVersionId?: ID;
  approvalReference?: string;
  returnedBy?: ID;
  returnedAt?: string;
  carrierReference?: string;
  cancelledBy?: ID;
  cancelledAt?: string;
  cancelReason?: string;
  notes: { at: string; by: ID; text: string }[];
}

export interface ScheduledActionRecord {
  /** Deterministic key: the same action for the same ready period can only happen once. */
  key: string;
  kind: "reminder" | "escalation";
  parcelId: ID;
  at: string;
}

export interface UnclaimedItem {
  parcelId: ID;
  trackingNumber: string;
  centreId: ID;
  status: Parcel["status"];
  readyAt: string;
  /** Open days elapsed since the parcel became ready (centre calendar). */
  openDaysInStorage: number;
  /** Calendar days since ready (for reporting). */
  calendarDaysInStorage: number;
  deadline: string;
  overdue: boolean;
  escalated: boolean;
  remindersSent: number;
  returnCase: Pick<ReturnCase, "id" | "status"> | null;
  /** Only whether a recipient is matched — dashboards don't need student identity. */
  hasRecipient: boolean;
}

const fail = (code: DomainError["code"], message: string) => ({ ok: false as const, error: { code, message } });
const reminderKey = (p: Parcel, day: number) => `reminder:${p.id}:${p.readyAt}:${day}`;
const escalationKey = (p: Parcel) => `escalation:${p.id}:${p.readyAt}`;
const openCase = (data: DemoData, parcelId: ID) => (data.returns ?? []).find((r) => r.parcelId === parcelId && (r.status === "review" || r.status === "authorized"));

/** Waiting parcels (ready, or on hold after being ready) with storage-time facts. */
export function unclaimedQueue(data: DemoData, centres: readonly ID[], now: Date = new Date()): UnclaimedItem[] {
  const keys = new Set((data.scheduledActions ?? []).map((a) => a.key));
  return data.parcels
    .filter((p) => centres.includes(p.collectionCentreId) && p.readyAt && (p.status === "ready" || p.status === "on_hold"))
    .map((p) => {
      const policy = effectivePolicy(data, p.collectionCentreId, now);
      const ready = new Date(p.readyAt!);
      const deadline = collectionDeadline(policy, ready);
      const c = openCase(data, p.id);
      return {
        parcelId: p.id,
        trackingNumber: p.trackingNumber,
        centreId: p.collectionCentreId,
        status: p.status,
        readyAt: p.readyAt!,
        openDaysInStorage: openDaysBetween(policy, ready, now),
        calendarDaysInStorage: Math.floor((now.getTime() - ready.getTime()) / 864e5),
        deadline: deadline.toISOString(),
        overdue: now.getTime() > deadline.getTime(),
        escalated: keys.has(escalationKey(p)),
        remindersSent: policy.reminderDays.filter((d) => keys.has(reminderKey(p, d))).length,
        returnCase: c ? { id: c.id, status: c.status } : null,
        hasRecipient: !!p.studentId,
      };
    })
    .sort((a, b) => b.openDaysInStorage - a.openDaysInStorage || a.readyAt.localeCompare(b.readyAt));
}

/** What a student sees: the collect-by date for one of their ready parcels. */
export function studentDeadline(data: DemoData, parcel: Parcel, now: Date = new Date()): { deadline: string; openDaysLeft: number } | null {
  if (parcel.status !== "ready" || !parcel.readyAt) return null;
  // Only a saved centre policy sets a deadline; the built-in defaults are never shown to students as a date.
  const version = effectivePolicyVersion(data, parcel.collectionCentreId, now);
  if (!version) return null;
  const policy = version.policy;
  const deadline = collectionDeadline(policy, new Date(parcel.readyAt));
  const left = Math.max(0, policy.holdingPeriodDays + policy.gracePeriodDays - openDaysBetween(policy, new Date(parcel.readyAt), now));
  return { deadline: deadline.toISOString(), openDaysLeft: left };
}

/**
 * Scheduled sweep: generates due reminders and escalations exactly once per
 * ready period (idempotency ledger), so retries and overlapping runs are safe.
 */
export function runUnclaimedSweep(input: DemoData, centres: readonly ID[], ctx: EngineContext): Result<{ data: DemoData; reminders: number; escalations: number }> {
  const now = ctx.now();
  const data = structuredClone(input);
  data.scheduledActions ??= [];
  const keys = new Set(data.scheduledActions.map((a) => a.key));
  let reminders = 0;
  let escalations = 0;
  for (const parcel of data.parcels) {
    if (!centres.includes(parcel.collectionCentreId) || parcel.status !== "ready" || !parcel.readyAt) continue;
    const policy = effectivePolicy(data, parcel.collectionCentreId, now);
    const ready = new Date(parcel.readyAt);
    // A reminder is due from the start of its local day (centre time zone), not 24h multiples.
    const dueDays = policy.reminderDays.filter((d) => now.getTime() >= zonedStartOfDay(nthOpenDayAfter(policy, ready, d), policy.timeZone).getTime());
    for (const day of dueDays) {
      const key = reminderKey(parcel, day);
      if (keys.has(key)) continue;
      keys.add(key);
      data.scheduledActions.push({ key, kind: "reminder", parcelId: parcel.id, at: now.toISOString() });
      const deadline = collectionDeadline(policy, ready);
      const by = new Intl.DateTimeFormat("en-MY", { timeZone: policy.timeZone, dateStyle: "medium" }).format(deadline);
      pushNotification(data, ctx, parcel, "reminder", "Reminder: your parcel is waiting", `${parcel.trackingNumber} is waiting for you. Please collect it by ${by}.`, {
        subject: `Reminder: ${parcel.trackingNumber} is waiting for you`,
        body: `Your parcel ${parcel.trackingNumber} is waiting at the parcel centre. Please collect it by ${by}.`,
      });
      recordAudit(data, ctx, "unclaimed.reminder", `Scheduled reminder (open day ${day})`, parcel.id);
      reminders++;
    }
    const escalateAt = zonedStartOfDay(nthOpenDayAfter(policy, ready, policy.escalationAfterDays), policy.timeZone);
    if (now.getTime() >= escalateAt.getTime() && !keys.has(escalationKey(parcel))) {
      keys.add(escalationKey(parcel));
      data.scheduledActions.push({ key: escalationKey(parcel), kind: "escalation", parcelId: parcel.id, at: now.toISOString() });
      recordAudit(data, ctx, "unclaimed.escalated", `Uncollected after ${policy.escalationAfterDays} open days: escalated for supervisor review`, parcel.id);
      escalations++;
    }
  }
  return { ok: true, value: { data, reminders, escalations } };
}

// ---------------------------------------------------------------- return-to-sender workflow

/** Step 1: staff flag an overdue (or unmatched, on-hold) parcel for return review. Nothing moves yet. */
export function requestReturnReview(input: DemoData, parcelId: ID, reason: string, ctx: EngineContext): Result<{ data: DemoData; returnCase: ReturnCase }> {
  const parcel = input.parcels.find((p) => p.id === parcelId);
  if (!parcel) return fail("NOT_FOUND", "Parcel not found.");
  if (parcel.status !== "ready" && parcel.status !== "on_hold") return fail("INVALID_TRANSITION", "Only waiting or on-hold parcels can be reviewed for return.");
  if (openCase(input, parcelId)) return fail("INVALID_TRANSITION", "This parcel already has an open return case.");
  const text = reason.trim();
  if (text.length < 5) return fail("VALIDATION", "Give a reason for the return review.");
  const now = ctx.now();
  const policy = effectivePolicy(input, parcel.collectionCentreId, now);
  const overdue = parcel.readyAt ? now.getTime() > collectionDeadline(policy, new Date(parcel.readyAt)).getTime() : false;
  const unmatched = parcel.status === "on_hold" && parcel.holdReason === "unmatched_recipient";
  if (!overdue && !unmatched) return fail("POLICY_VIOLATION", "This parcel is still within its holding period.");
  const data = structuredClone(input);
  data.returns ??= [];
  const returnCase: ReturnCase = { id: ctx.id("ret"), parcelId, centreId: parcel.collectionCentreId, status: "review", reason: text.slice(0, 280), requestedBy: ctx.actorId, requestedAt: now.toISOString(), notes: [] };
  data.returns.unshift(returnCase);
  recordAudit(data, ctx, "return.requested", `Return review opened: ${returnCase.reason}`, parcelId);
  return { ok: true, value: { data, returnCase } };
}

/**
 * Step 2: a different, authorised person approves the return under the centre's
 * approved policy (the caller checks the `return.authorize` permission).
 */
export function authorizeReturn(input: DemoData, caseId: ID, note: string, ctx: EngineContext): Result<{ data: DemoData; returnCase: ReturnCase }> {
  const current = (input.returns ?? []).find((r) => r.id === caseId);
  if (!current) return fail("NOT_FOUND", "Return case not found.");
  if (current.status !== "review") return fail("INVALID_TRANSITION", "Only cases under review can be authorised.");
  if (current.requestedBy === ctx.actorId) return fail("FORBIDDEN", "A second staff member must authorise the return.");
  const version = effectivePolicyVersion(input, current.centreId, ctx.now());
  const policy = version?.policy;
  if (!version || !policy?.returnToSender.enabled || !policy.returnToSender.approvalReference) {
    return fail("POLICY_VIOLATION", "Return-to-sender isn't enabled by an approved policy for this centre.");
  }
  const data = structuredClone(input);
  const c = data.returns!.find((r) => r.id === caseId)!;
  Object.assign(c, { status: "authorized", authorizedBy: ctx.actorId, authorizedAt: ctx.now().toISOString(), policyVersionId: version.id, approvalReference: policy.returnToSender.approvalReference });
  if (note.trim()) c.notes.push({ at: ctx.now().toISOString(), by: ctx.actorId, text: note.trim().slice(0, 280) });
  recordAudit(data, ctx, "return.authorized", `Return authorised under policy v${version.version} (${policy.returnToSender.approvalReference})`, c.parcelId);
  return { ok: true, value: { data, returnCase: c } };
}

/** Step 3: staff record the physical hand-back to the courier. Frees the shelf and voids pickup codes. */
export function completeReturn(input: DemoData, caseId: ID, carrierReference: string, ctx: EngineContext): Result<{ data: DemoData; returnCase: ReturnCase }> {
  const current = (input.returns ?? []).find((r) => r.id === caseId);
  if (!current) return fail("NOT_FOUND", "Return case not found.");
  if (current.status !== "authorized") return fail("INVALID_TRANSITION", "The return must be authorised before the parcel leaves.");
  const ref = carrierReference.trim();
  if (ref.length < 3 || ref.length > 120) return fail("VALIDATION", "Enter the courier's return reference.");
  const policy = effectivePolicy(input, current.centreId, ctx.now());
  if (!policy.returnToSender.enabled) return fail("POLICY_VIOLATION", "Return-to-sender was disabled after authorisation. Review the case again.");
  const data = structuredClone(input);
  const parcel = data.parcels.find((p) => p.id === current.parcelId);
  if (!parcel || (parcel.status !== "ready" && parcel.status !== "on_hold")) return fail("INVALID_TRANSITION", "This parcel is no longer waiting at the centre.");
  const now = ctx.now().toISOString();
  for (const cred of data.credentials) if (cred.parcelId === parcel.id && !cred.redeemedAt && !cred.revokedAt) cred.revokedAt = now;
  for (const r of data.proxyRequests) if (r.parcelId === parcel.id && (r.status === "pending" || r.status === "approved")) Object.assign(r, { status: "cancelled", cancelledAt: now });
  const loc = data.locations.find((l) => l.id === parcel.storageLocationId);
  if (loc) loc.parcelId = null;
  parcel.storageLocationId = null;
  setParcelStatus(data, parcel, "returned", ctx);
  parcel.returnedAt = now;
  const c = data.returns!.find((r) => r.id === caseId)!;
  Object.assign(c, { status: "returned", returnedBy: ctx.actorId, returnedAt: now, carrierReference: ref });
  recordAudit(data, ctx, "return.completed", `Returned to sender (courier ref ${ref}); shelf freed, pickup codes voided`, parcel.id);
  pushNotification(data, ctx, parcel, "on_hold", "Parcel returned to sender", `${parcel.trackingNumber} wasn't collected within the holding period and was returned to the sender.`);
  return { ok: true, value: { data, returnCase: c } };
}

export function cancelReturn(input: DemoData, caseId: ID, reason: string, ctx: EngineContext): Result<{ data: DemoData; returnCase: ReturnCase }> {
  const current = (input.returns ?? []).find((r) => r.id === caseId);
  if (!current) return fail("NOT_FOUND", "Return case not found.");
  if (current.status !== "review" && current.status !== "authorized") return fail("INVALID_TRANSITION", "This return case is already closed.");
  if (reason.trim().length < 3) return fail("VALIDATION", "Give a reason for cancelling.");
  const data = structuredClone(input);
  const c = data.returns!.find((r) => r.id === caseId)!;
  Object.assign(c, { status: "cancelled", cancelledBy: ctx.actorId, cancelledAt: ctx.now().toISOString(), cancelReason: reason.trim().slice(0, 280) });
  recordAudit(data, ctx, "return.cancelled", `Return case cancelled: ${c.cancelReason}`, c.parcelId);
  return { ok: true, value: { data, returnCase: c } };
}

export function addReturnNote(input: DemoData, caseId: ID, text: string, ctx: EngineContext): Result<{ data: DemoData; returnCase: ReturnCase }> {
  if (!(input.returns ?? []).some((r) => r.id === caseId)) return fail("NOT_FOUND", "Return case not found.");
  const note = text.trim();
  if (note.length < 2 || note.length > 280) return fail("VALIDATION", "Notes must be 2–280 characters.");
  const data = structuredClone(input);
  const c = data.returns!.find((r) => r.id === caseId)!;
  c.notes.push({ at: ctx.now().toISOString(), by: ctx.actorId, text: note });
  return { ok: true, value: { data, returnCase: c } };
}

/** True while an authorised return is in progress (a handover must not race it). */
export function returnInProgress(data: DemoData, parcelId: ID): boolean {
  return (data.returns ?? []).some((r) => r.parcelId === parcelId && r.status === "authorized");
}
