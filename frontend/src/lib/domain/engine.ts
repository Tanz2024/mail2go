import { organization, terms, tt } from "../organization";
import { z } from "zod";
import type {
  CollectionRecord,
  Courier,
  DemoData,
  ISODate,
  DomainError,
  DomainErrorCode,
  HoldReason,
  ID,
  IdentityMethod,
  Notification,
  NotificationKind,
  Parcel,
  ParcelSize,
  ParcelStatus,
  PickupCredential,
  ReadyConfirmations,
  Result,
  StorageLocation,
  Student,
  ProxyRequest,
  ShelfSearchAttempt,
} from "../types";
import { COURIERS } from "../types";
import { canTransition } from "./lifecycle";
import { availabilityOf, fits, occupancyByLocation, storageCode, storageDescription, storageKind } from "./shelf";
import { formatLocation, normaliseCode, normaliseTracking, STATUS_LABEL } from "./format";
import { effectivePolicy, identityMethodAllowed, intakeProblem, localDate } from "./policy";
import type { Permission } from "./permissions";
import { PARCEL_CATEGORIES, type VerificationRecord } from "../types";

/**
 * Pure parcel-operations engine.
 *
 * Every function takes the current dataset and returns a NEW dataset (or a
 * domain error). No storage, no React, no browser APIs — which makes the rules
 * easy to test and easy to port to an Appwrite Function later, where the same
 * checks MUST run server-side.
 */

export interface EngineContext {
  now: () => Date;
  id: (prefix: string) => string;
  /** Generates a pickup code. Demo only — production codes must be signed server-side. */
  code: () => string;
  actorId: ID;
  /** Pickup credentials expire this long after issue. Omitted = no expiry (local demo). */
  credentialTtlMs?: number;
  /**
   * Explicit permissions of the actor at the parcel's centre (resolved by the
   * caller from grants). Omitted = none: restricted actions are refused.
   */
  can?: (permission: Permission, centreId: ID) => boolean;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomChars(n: number): string {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

export function defaultContext(actorId: ID): EngineContext {
  return {
    now: () => new Date(),
    id: (prefix) => `${prefix}-${Date.now().toString(36)}-${randomChars(4).toLowerCase()}`,
    code: () => `UM-${randomChars(4)}-${randomChars(4)}`,
    actorId,
  };
}

type Ok<T> = { ok: true; value: T };
const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
const fail = (code: DomainErrorCode, message: string): { ok: false; error: DomainError } => ({
  ok: false,
  error: { code, message },
});

function clone(data: DemoData): DemoData {
  return structuredClone(data);
}

export function recordAudit(data: DemoData, ctx: EngineContext, action: DemoData["audit"][number]["action"], detail: string, parcelId?: ID) {
  audit(data, ctx, action, detail, parcelId);
}

export function pushNotification(...args: Parameters<typeof notify>) {
  notify(...args);
}

export function setParcelStatus(data: DemoData, parcel: Parcel, to: ParcelStatus, ctx: EngineContext) {
  setStatus(data, parcel, to, ctx);
}

function audit(data: DemoData, ctx: EngineContext, action: DemoData["audit"][number]["action"], detail: string, parcelId?: ID) {
  data.audit.unshift({ id: ctx.id("a"), at: ctx.now().toISOString(), actorId: ctx.actorId, action, parcelId, detail });
}

function centreName(data: DemoData, id: ID) {
  return data.centres.find((c) => c.id === id)?.shortName ?? "the parcel centre";
}

function notify(
  data: DemoData,
  ctx: EngineContext,
  parcel: Parcel,
  kind: NotificationKind,
  title: string,
  message: string,
  email?: { subject: string; body: string },
) {
  if (!parcel.studentId) return;
  const student = data.students.find((s) => s.id === parcel.studentId);
  if (!student) return;
  const n: Notification = {
    id: ctx.id("n"),
    studentId: student.id,
    parcelId: parcel.id,
    kind,
    title,
    message,
    createdAt: ctx.now().toISOString(),
    read: false,
    email: email ? { to: student.email, ...email } : undefined,
  };
  data.notifications.unshift(n);
}

function findParcel(data: DemoData, id: ID) {
  return data.parcels.find((p) => p.id === id);
}

function issueCredential(data: DemoData, parcel: Parcel, ctx: EngineContext): PickupCredential {
  const issued = ctx.now();
  const credential: PickupCredential = {
    id: ctx.id("cred"),
    parcelId: parcel.id,
    studentId: parcel.studentId!,
    code: ctx.code(),
    issuedAt: issued.toISOString(),
    expiresAt: ctx.credentialTtlMs ? new Date(issued.getTime() + ctx.credentialTtlMs).toISOString() : undefined,
  };
  data.credentials.unshift(credential);
  return credential;
}

export function isCredentialExpired(c: PickupCredential, now: Date = new Date()) {
  return !!c.expiresAt && Date.parse(c.expiresAt) <= now.getTime();
}

function activeCredential(data: DemoData, parcelId: ID) {
  return data.credentials.find((c) => c.parcelId === parcelId && !c.revokedAt && !c.redeemedAt);
}

export function createProxyRequest(input: DemoData, parcelId: ID, studentId: ID, proxyName: string, identityDetails: string | undefined, expiresAt: string, ctx: EngineContext): Result<{ data: DemoData; request: ProxyRequest }> {
  const data = clone(input);
  const parcel = findParcel(data, parcelId);
  if (!parcel || parcel.studentId !== studentId) return fail("NOT_FOUND", terms("That parcel does not belong to this student."));
  if (parcel.status !== "ready") return fail("NOT_READY", "A proxy can only be authorised for a parcel ready for collection.");
  if (!proxyName.trim()) return fail("VALIDATION", "Enter the full name of the person collecting.");
  if (Date.parse(expiresAt) <= ctx.now().getTime()) return fail("VALIDATION", "The proxy authorisation must expire in the future.");
  const proxyPolicy = effectivePolicy(data, parcel.collectionCentreId, ctx.now()).proxy;
  if (!proxyPolicy.enabled) return fail("POLICY_VIOLATION", "This collection centre doesn't allow someone else to collect parcels.");
  if (Date.parse(expiresAt) > ctx.now().getTime() + proxyPolicy.maxValidityDays * 864e5) return fail("VALIDATION", `Collection permissions can last at most ${proxyPolicy.maxValidityDays} days at this centre.`);
  const active = data.proxyRequests.find((r) => r.parcelId === parcelId && (r.status === "pending" || r.status === "approved") && Date.parse(r.expiresAt) > ctx.now().getTime());
  if (active) return fail("VALIDATION", "An active collection permission already exists for this parcel.");
  const request: ProxyRequest = { id: ctx.id("proxy"), parcelId, studentId, proxyName: proxyName.trim(), identityDetails: identityDetails?.trim() || undefined, expiresAt, status: "pending", createdAt: ctx.now().toISOString() };
  data.proxyRequests.unshift(request);
  audit(data, ctx, "proxy.requested", `Proxy request for ${proxyName.trim()}`, parcelId);
  return ok({ data, request });
}

export function reviewProxyRequest(input: DemoData, requestId: ID, status: "approved" | "rejected", reason: string | undefined, ctx: EngineContext): Result<{ data: DemoData; request: ProxyRequest }> {
  const data = clone(input);
  const request = data.proxyRequests.find((r) => r.id === requestId);
  if (!request) return fail("NOT_FOUND", "Proxy request not found.");
  if (request.status !== "pending") return fail("VALIDATION", "This proxy request has already been reviewed.");
  if (Date.parse(request.expiresAt) <= ctx.now().getTime()) { request.status = "expired"; return fail("VALIDATION", "This proxy request has expired."); }
  if (status === "rejected" && !reason?.trim()) return fail("VALIDATION", "Enter a reason when rejecting a proxy request.");
  request.status = status; request.reviewedAt = ctx.now().toISOString(); request.reviewedBy = ctx.actorId; request.rejectionReason = status === "rejected" ? reason?.trim() : undefined;
  request.authorizationCode = status === "approved" ? ctx.code() : undefined;
  audit(data, ctx, `proxy.${status}`, `${status === "approved" ? "Approved" : "Rejected"} proxy request for ${request.proxyName}`, request.parcelId);
  const parcel = findParcel(data, request.parcelId);
  if (parcel) {
    const until = new Date(request.expiresAt).toLocaleString("en-GB", { timeZone: organization().timeZone, dateStyle: "medium", timeStyle: "short" });
    if (status === "approved") {
      notify(data, ctx, parcel, "proxy_approved", "Collection permission approved", `${request.proxyName} may collect ${parcel.trackingNumber} until ${until}. Share approval code ${request.authorizationCode} with them; they must bring their own photo ID.`, {
        subject: `Collection permission approved — ${parcel.trackingNumber}`,
        body: tt`${request.proxyName} may collect your parcel ${parcel.trackingNumber} until ${until}.\n\nApproval code: ${request.authorizationCode}\n\nShare this code only with ${request.proxyName}. They must show the code and their own photo ID at the counter. You can cancel this permission in Mail2Go at any time before collection.`,
      });
    } else {
      notify(data, ctx, parcel, "proxy_rejected", "Collection permission not approved", `Your request for ${request.proxyName} to collect ${parcel.trackingNumber} was not approved: ${request.rejectionReason}`, {
        subject: `Collection permission not approved — ${parcel.trackingNumber}`,
        body: tt`Your request for ${request.proxyName} to collect ${parcel.trackingNumber} was not approved.\n\nReason: ${request.rejectionReason}\n\nYou can still collect the parcel yourself with your pickup QR and student ID, or submit a new request.`,
      });
    }
  }
  return ok({ data, request });
}

/** Student withdraws a pending or approved (unused) permission. */
export function cancelProxyRequest(input: DemoData, requestId: ID, studentId: ID, ctx: EngineContext): Result<{ data: DemoData; request: ProxyRequest }> {
  const data = clone(input);
  const request = data.proxyRequests.find((r) => r.id === requestId && r.studentId === studentId);
  if (!request) return fail("NOT_FOUND", "Proxy request not found.");
  if (request.status !== "pending" && request.status !== "approved") return fail("VALIDATION", "Only a pending or approved permission can be cancelled.");
  request.status = "cancelled";
  request.cancelledAt = ctx.now().toISOString();
  request.authorizationCode = undefined;
  audit(data, ctx, "proxy.cancelled", `Proxy permission for ${request.proxyName} cancelled by the student`, request.parcelId);
  return ok({ data, request });
}

/** Status as seen now: an approved/pending permission past its expiry counts as expired. */
export function effectiveProxyStatus(r: ProxyRequest, now: Date = new Date()): ProxyRequest["status"] {
  return (r.status === "pending" || r.status === "approved") && Date.parse(r.expiresAt) <= now.getTime() ? "expired" : r.status;
}

/** The single approved, unexpired, unused permission for a parcel (if any). */
export function activeProxyPermission(data: DemoData, parcelId: ID, now: Date = new Date()) {
  return data.proxyRequests.find((r) => r.parcelId === parcelId && effectiveProxyStatus(r, now) === "approved");
}

const normaliseApproval = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const normaliseName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

export function recordShelfSearch(input: DemoData, parcelId: ID, found: boolean, searchedLocationId: ID | undefined, note: string | undefined, ctx: EngineContext): Result<{ data: DemoData; attempt: ShelfSearchAttempt }> {
  const data = clone(input);
  const parcel = findParcel(data, parcelId);
  if (!parcel) return fail("NOT_FOUND", "Parcel not found.");
  const attempt: ShelfSearchAttempt = { id: ctx.id("search"), parcelId, staffId: ctx.actorId, startedAt: ctx.now().toISOString(), found, searchedLocationId, note: note?.trim() || undefined };
  data.shelfSearches.unshift(attempt);
  audit(data, ctx, "parcel.shelf_searched", `${found ? "Found" : "Not found"} during shelf search`, parcelId);
  return ok({ data, attempt });
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export const registerParcelSchema = z.object({
  trackingNumber: z
    .string()
    .trim()
    .min(6, "Tracking numbers are at least 6 characters.")
    .max(40, "That tracking number looks too long."),
  courier: z.enum(COURIERS),
  size: z.enum(["S", "M", "L"]),
  studentId: z.string().nullable(),
  labelName: z.string().trim().min(2, "Enter the name printed on the label."),
  collectionCentreId: z.string().min(1, "Choose a collection centre."),
  storageLocationId: z.string().nullable().optional(),
  /** How ownership was verified (API mode; the server requires it whenever studentId is set). */
  recipientEvidence: z.object({ method: z.string() }).passthrough().optional(),
  /** API mode: a likely (unique exact-name) candidate kept for verification — never an assignment. */
  suggestedCandidateId: z.string().optional(),
  notes: z.string().max(280).optional(),
  category: z.enum(PARCEL_CATEGORIES).optional(),
});

export type RegisterParcelInput = z.input<typeof registerParcelSchema>;

export function findByTracking(data: DemoData, tracking: string): Parcel | undefined {
  const t = normaliseTracking(tracking);
  return data.parcels.find((p) => normaliseTracking(p.trackingNumber) === t);
}

export function registerParcel(
  input: DemoData,
  raw: RegisterParcelInput,
  ctx: EngineContext,
): Result<{ data: DemoData; parcel: Parcel }> {
  const parsed = registerParcelSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Please check the form.");
  const v = parsed.data;

  const existing = findByTracking(input, v.trackingNumber);
  if (existing) {
    return fail(
      "DUPLICATE_TRACKING",
      `${existing.trackingNumber} is already registered (${STATUS_LABEL[existing.status].toLowerCase()}). Check the shelf before registering it again.`,
    );
  }
  if (v.studentId && !input.students.some((s) => s.id === v.studentId)) {
    return fail("UNKNOWN_STUDENT", terms("We couldn't find that student. Register it as unmatched and resolve it later."));
  }
  const centre = input.centres.find((c) => c.id === v.collectionCentreId);
  if (!centre) return fail("VALIDATION", "Choose a valid collection centre.");
  const policy = effectivePolicy(input, centre.id, ctx.now());
  // "Today" is the centre's local calendar day (Malaysia time by default), not the UTC date.
  const today = localDate(ctx.now(), policy.timeZone).date;
  if (centre.closedDates?.includes(today) || policy.closures.some((c) => c.date === today)) return fail("VALIDATION", `${centre.shortName} is closed today. Choose the next operating day.`);
  if (v.size === "L" && centre.acceptsOversized === false) return fail("VALIDATION", `${centre.shortName} does not accept oversized parcels.`);
  const intake = intakeProblem(policy, v.size as ParcelSize, v.category);
  if (intake) return fail("POLICY_VIOLATION", intake);

  const data = clone(input);
  const now = ctx.now().toISOString();
  const parcel: Parcel = {
    id: ctx.id("p"),
    trackingNumber: normaliseTracking(v.trackingNumber),
    courier: v.courier as Courier,
    size: v.size as ParcelSize,
    studentId: v.studentId,
    labelName: v.labelName,
    collectionCentreId: centre.id,
    universityId: centre.universityId,
    campusId: centre.campusId,
    status: "received",
    storageLocationId: null,
    notes: v.notes || undefined,
    category: v.category,
    receivedAt: now,
    updatedAt: now,
  };
  data.parcels.unshift(parcel);
  audit(data, ctx, "parcel.registered", `Registered ${parcel.trackingNumber} (${parcel.courier})${parcel.studentId ? "" : " — unmatched recipient"}`, parcel.id);
  notify(
    data,
    ctx,
    parcel,
    "received",
    "Parcel arrived at the centre",
    `${parcel.trackingNumber} (${parcel.courier}) has been registered at ${centre.shortName}. It isn't ready for collection yet.`,
  );

  if (v.storageLocationId) {
    const assigned = assignStorage(data, parcel.id, v.storageLocationId, ctx);
    if (!assigned.ok) return assigned;
    return ok({ data: assigned.value.data, parcel: findParcel(assigned.value.data, parcel.id)! });
  }
  return ok({ data, parcel });
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export function assignStorage(input: DemoData, parcelId: ID, locationId: ID, ctx: EngineContext): Result<{ data: DemoData }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  if (p.status === "collected" || p.status === "returned") return fail("INVALID_TRANSITION", "This parcel is no longer at the centre.");
  if (p.status === "ready") return fail("INVALID_TRANSITION", terms("Move a ready parcel by placing it on hold first, so the student isn't sent to the wrong shelf."));
  const loc = input.locations.find((l) => l.id === locationId);
  if (!loc) return fail("NOT_FOUND", "Storage location not found.");
  if (loc.collectionCentreId !== p.collectionCentreId) return fail("LOCATION_UNAVAILABLE", "That shelf belongs to a different collection centre.");
  const moving = p.storageLocationId !== locationId;
  if (moving && loc.disabled) return fail("LOCATION_UNAVAILABLE", `${storageCode(loc)} isn't taking new parcels.`);
  // Occupancy comes from the other active parcels' own records, so it can't drift.
  const others = occupancyByLocation(input.parcels.filter((x) => x.id !== p.id));
  const shared = storageKind(loc) === "shared_shelf";
  if (shared) {
    const a = availabilityOf(loc, others);
    if (a.used >= a.capacity) return fail("LOCATION_UNAVAILABLE", `${storageCode(loc)} is full (${a.used} of ${a.capacity} used).`);
  } else if ((loc.parcelId && loc.parcelId !== p.id) || (others.get(loc.id) ?? 0) > 0) {
    return fail("LOCATION_UNAVAILABLE", `${formatLocation(loc)} is already occupied.`);
  }
  if (!fits(loc, p.size)) return fail("LOCATION_UNAVAILABLE", `That ${shared ? "shelf" : "slot"} is too small for a ${p.size === "L" ? "large" : "medium"} parcel.`);
  const capacity = effectivePolicy(input, p.collectionCentreId, ctx.now()).shelfCapacity;
  if (capacity !== null && !p.storageLocationId) {
    const stored = [...occupancyByLocation(input.parcels.filter((x) => x.collectionCentreId === p.collectionCentreId)).values()].reduce((t, n) => t + n, 0);
    if (stored >= capacity) return fail("POLICY_VIOLATION", `This centre is at its policy shelf capacity (${capacity} parcels).`);
  }

  // One atomic change: leave the old place (if any) and take the new one.
  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  for (const l of data.locations) if (l.parcelId === parcel.id) l.parcelId = null;
  if (!shared) data.locations.find((l) => l.id === locationId)!.parcelId = parcel.id;
  const from = input.locations.find((l) => l.id === p.storageLocationId);
  parcel.storageLocationId = locationId;
  parcel.updatedAt = ctx.now().toISOString();
  audit(data, ctx, "parcel.storage_assigned", `${from && moving ? `Moved from ${storageDescription(from)} to` : "Stored at"} ${storageDescription(loc)}`, parcel.id);
  return ok({ data });
}

// ---------------------------------------------------------------------------
// Status changes
// ---------------------------------------------------------------------------

function setStatus(data: DemoData, parcel: Parcel, to: ParcelStatus, ctx: EngineContext) {
  const from = parcel.status;
  const now = ctx.now().toISOString();
  parcel.status = to;
  parcel.updatedAt = now;
  if (to === "processing") parcel.processingAt = now;
  if (to === "ready") parcel.readyAt = now;
  if (to === "collected") parcel.collectedAt = now;
  if (to === "returned") parcel.returnedAt = now;
  if (to !== "on_hold") {
    parcel.holdReason = undefined;
    parcel.holdNote = undefined;
  }
  audit(data, ctx, "parcel.status_changed", `${STATUS_LABEL[from]} → ${STATUS_LABEL[to]}`, parcel.id);
}

export function startProcessing(input: DemoData, parcelId: ID, ctx: EngineContext): Result<{ data: DemoData }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  if (!canTransition(p.status, "processing"))
    return fail("INVALID_TRANSITION", `A parcel that is ${STATUS_LABEL[p.status].toLowerCase()} can't move to processing.`);
  if (!p.studentId) return fail("UNKNOWN_STUDENT", terms("Match this parcel to a student before processing it."));

  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  setStatus(data, parcel, "processing", ctx);
  notify(
    data,
    ctx,
    parcel,
    "processing",
    "We're getting your parcel ready",
    `${parcel.trackingNumber} (${parcel.courier}) is being sorted at ${centreName(data, parcel.collectionCentreId)}. No need to visit yet — we'll email you when it's ready.`,
  );
  return ok({ data });
}

export const HOLD_REASON_LABEL: Record<HoldReason, string> = {
  missing_on_shelf: "Not found on shelf",
  wrong_recipient: "Wrong recipient",
  damaged: "Damaged parcel",
  unmatched_recipient: "Recipient not matched",
  other: "Other",
};

export function placeOnHold(input: DemoData, parcelId: ID, reason: HoldReason, note: string | undefined, ctx: EngineContext): Result<{ data: DemoData }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  if (!canTransition(p.status, "on_hold"))
    return fail("INVALID_TRANSITION", `A parcel that is ${STATUS_LABEL[p.status].toLowerCase()} can't be placed on hold.`);

  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  const wasReady = parcel.status === "ready";
  setStatus(data, parcel, "on_hold", ctx);
  parcel.holdReason = reason;
  parcel.holdNote = note || undefined;
  // A ready parcel's QR must stop working the moment it goes on hold.
  const cred = activeCredential(data, parcel.id);
  if (cred) cred.revokedAt = ctx.now().toISOString();
  if (wasReady) {
    notify(
      data,
      ctx,
      parcel,
      "on_hold",
      "Please don't visit yet",
      `${parcel.trackingNumber} needs a quick check by the parcel centre (${HOLD_REASON_LABEL[reason].toLowerCase()}). Your pickup QR is paused — we'll update you soon.`,
    );
  }
  return ok({ data });
}

export function releaseHold(input: DemoData, parcelId: ID, ctx: EngineContext): Result<{ data: DemoData }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  if (p.status !== "on_hold") return fail("INVALID_TRANSITION", "Only parcels on hold can be released.");
  if (!p.studentId) return fail("UNKNOWN_STUDENT", terms("Match this parcel to a student before releasing the hold."));
  const data = clone(input);
  setStatus(data, findParcel(data, parcelId)!, "processing", ctx);
  return ok({ data });
}

export function assignRecipient(input: DemoData, parcelId: ID, studentId: ID, ctx: EngineContext): Result<{ data: DemoData }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  if (p.status === "ready" || p.status === "collected")
    return fail("INVALID_TRANSITION", p.status === "ready" ? "Place the parcel on hold before changing its recipient." : "This parcel has already been collected.");
  const student = input.students.find((s) => s.id === studentId);
  if (!student) return fail("UNKNOWN_STUDENT", terms("We couldn't find that student."));

  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  const before = parcel.studentId;
  parcel.studentId = studentId;
  parcel.updatedAt = ctx.now().toISOString();
  if (parcel.holdReason === "wrong_recipient" || parcel.holdReason === "unmatched_recipient") parcel.holdNote = `Recipient corrected to ${student.name}`;
  audit(data, ctx, "parcel.recipient_changed", `${before ? "Recipient changed" : "Matched"} to ${student.name} (${student.studentNumber})`, parcel.id);
  notify(data, ctx, parcel, "received", "Parcel arrived at the centre", `${parcel.trackingNumber} (${parcel.courier}) has been registered for you. It isn't ready for collection yet.`);
  return ok({ data });
}

// ---------------------------------------------------------------------------
// Verified readiness — the golden rule lives here.
// ---------------------------------------------------------------------------

export function readinessProblems(data: DemoData, parcel: Parcel, c: ReadyConfirmations): string[] {
  const problems: string[] = [];
  if (parcel.status !== "processing") problems.push(`Parcel must be processing (currently ${STATUS_LABEL[parcel.status].toLowerCase()}).`);
  if (!parcel.studentId) problems.push(terms("Parcel is not matched to a student."));
  if (!parcel.storageLocationId) problems.push("Parcel has no storage location.");
  if (!c.studentConfirmed) problems.push(terms("Confirm the student assignment."));
  if (!c.locationConfirmed) problems.push("Confirm the physical shelf location.");
  if (!c.physicallyPresent) problems.push("Confirm the parcel is physically on the shelf.");
  return problems;
}

export function markReady(input: DemoData, parcelId: ID, confirmations: ReadyConfirmations, ctx: EngineContext): Result<{ data: DemoData; credential: PickupCredential }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  const problems = readinessProblems(input, p, confirmations);
  if (problems.length) return fail(p.status === "processing" ? "READINESS_INCOMPLETE" : "INVALID_TRANSITION", problems.join(" "));

  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  setStatus(data, parcel, "ready", ctx);
  const loc = data.locations.find((l) => l.id === parcel.storageLocationId)!;
  // Any older credential for this parcel is superseded.
  const old = activeCredential(data, parcel.id);
  if (old) old.revokedAt = ctx.now().toISOString();
  const credential = issueCredential(data, parcel, ctx);
  const student = data.students.find((s) => s.id === parcel.studentId)!;
  const centre = centreName(data, parcel.collectionCentreId);
  audit(data, ctx, "parcel.ready", `Verified ready at ${formatLocation(loc)}; pickup credential issued`, parcel.id);
  notify(
    data,
    ctx,
    parcel,
    "ready",
    "Your parcel is ready for collection",
    tt`${parcel.trackingNumber} is ready at ${centre}. Show your pickup QR and student ID at the counter.`,
    {
      subject: `Your parcel is ready for collection — ${parcel.trackingNumber}`,
      body: tt`Hi ${student.preferredName}, your ${parcel.courier} parcel ${parcel.trackingNumber} has been checked in and is ready at ${centre}. Open UniMail to show your pickup QR, and bring your student ID.`,
    },
  );
  return ok({ data, credential });
}

/** Student-initiated: replace an expired (or soon-expiring) pickup QR for their own ready parcel. */
export function refreshCredential(input: DemoData, parcelId: ID, studentId: ID, ctx: EngineContext): Result<{ data: DemoData; credential: PickupCredential }> {
  const p = findParcel(input, parcelId);
  if (!p || p.studentId !== studentId) return fail("NOT_FOUND", "Parcel not found.");
  if (p.status !== "ready") return fail("NOT_READY", "A pickup QR is only available once the parcel is ready.");
  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  const old = activeCredential(data, parcel.id);
  if (old) old.revokedAt = ctx.now().toISOString();
  const credential = issueCredential(data, parcel, ctx);
  audit(data, ctx, "parcel.ready", "Pickup credential refreshed by student", parcel.id);
  return ok({ data, credential });
}

export function sendReminder(input: DemoData, parcelId: ID, ctx: EngineContext): Result<{ data: DemoData }> {
  const p = findParcel(input, parcelId);
  if (!p) return fail("NOT_FOUND", "Parcel not found.");
  if (p.status !== "ready") return fail("NOT_READY", "Reminders are only sent for parcels that are ready.");
  const data = clone(input);
  const parcel = findParcel(data, parcelId)!;
  const centre = centreName(data, parcel.collectionCentreId);
  notify(data, ctx, parcel, "reminder", "Reminder: your parcel is waiting", `${parcel.trackingNumber} is still waiting at ${centre}. Uncollected parcels are returned to sender after 14 days.`, {
    subject: `Reminder: ${parcel.trackingNumber} is waiting for you`,
    body: `Your parcel is still waiting at ${centre}. Parcels uncollected after 14 days are returned to sender.`,
  });
  audit(data, ctx, "notification.reminder", "Collection reminder generated (demo email)", parcel.id);
  return ok({ data });
}

// ---------------------------------------------------------------------------
// Pickup
// ---------------------------------------------------------------------------

export interface PickupVerification {
  credential: PickupCredential;
  parcel: Parcel;
  student: Student;
  location: StorageLocation | null;
  /** Approved collector for "someone else" handovers (name and expiry only — never the code). */
  proxy: { name: string; expiresAt: ISODate } | null;
}

/** QR payload format. Demo only: an unsigned code. Production: server-signed, short-lived token. */
export const QR_PREFIX = "UNIMAIL-DEMO-PICKUP:";

export function qrPayload(code: string) {
  return `${QR_PREFIX}${code}`;
}

export function codeFromScan(raw: string): string {
  const s = raw.trim();
  return normaliseCode(s.startsWith(QR_PREFIX) ? s.slice(QR_PREFIX.length) : s);
}

export function verifyPickup(data: DemoData, rawCode: string, now: Date = new Date()): Result<PickupVerification> {
  const code = codeFromScan(rawCode);
  const credential = data.credentials.find((c) => c.code === code);
  if (!credential) return fail("CREDENTIAL_UNKNOWN", terms("We don't recognise this pickup code. Ask the student to refresh their QR in UniMail."));
  const parcel = findParcel(data, credential.parcelId);
  const student = data.students.find((s) => s.id === credential.studentId);
  if (!parcel || !student) return fail("NOT_FOUND", "The parcel for this code no longer exists.");
  if (credential.redeemedAt || parcel.status === "collected") return fail("ALREADY_COLLECTED", "This parcel has already been collected.");
  if (credential.revokedAt) return fail("CREDENTIAL_REVOKED", "This pickup code is no longer valid (the parcel was put on hold or re-issued).");
  if (parcel.status !== "ready") return fail("NOT_READY", "This parcel isn't ready for collection.");
  if (isCredentialExpired(credential, now)) return fail("CREDENTIAL_EXPIRED", terms("This pickup QR has expired. Ask the student to refresh it in UniMail."));
  const location = data.locations.find((l) => l.id === parcel.storageLocationId) ?? null;
  const permission = activeProxyPermission(data, parcel.id, now);
  return ok({ credential, parcel, student, location, proxy: permission ? { name: permission.proxyName, expiresAt: permission.expiresAt } : null });
}

export interface HandoverInput {
  code: string;
  identityConfirmed: boolean;
  identityMethod: IdentityMethod;
  proxyName?: string;
  proxyAuthorizationRef?: string;
  /** Last 4 digits read from the card by staff: compared with the record, never stored. */
  idLast4?: string;
  /** Required for manual attestation: which approved procedure was used and why. */
  attestationReason?: string;
}

const last4Matches = (student: Student, digits?: string) => !!digits && /^\d{4}$/.test(digits.trim()) && student.studentNumber.endsWith(digits.trim());

/** Policy, permission and identity checks shared by QR and no-QR handovers. */
function identityProblem(data: DemoData, parcel: Parcel, student: Student, h: Pick<HandoverInput, "identityConfirmed" | "identityMethod" | "idLast4" | "attestationReason">, ctx: EngineContext): { ok: false; error: DomainError } | { ok: true; verification: Omit<VerificationRecord, "credentialPresented"> } {
  if (!h.identityConfirmed) return fail("VALIDATION", terms("Confirm the student's identity before handing over the parcel."));
  const policy = effectivePolicy(data, parcel.collectionCentreId, ctx.now());
  if (!identityMethodAllowed(policy, h.identityMethod)) return fail("POLICY_VIOLATION", "That identification method isn't accepted at this centre.");
  if ((data.returns ?? []).some((r) => r.parcelId === parcel.id && r.status === "authorized")) return fail("INVALID_TRANSITION", "A return to sender is in progress for this parcel. Cancel the return first.");
  const verification: Omit<VerificationRecord, "credentialPresented"> = {};
  if (h.identityMethod === "student_id_card" || h.identityMethod === "mobile_student_id") {
    if (h.idLast4 !== undefined && h.idLast4 !== "") {
      if (!last4Matches(student, h.idLast4)) return fail("VALIDATION", terms("The last 4 digits don't match this student's ID. Check the card again."));
      verification.idLast4Matched = true;
    } else if (policy.identification.requireIdLast4) {
      return fail("VALIDATION", terms("Enter the last 4 digits of the student ID to confirm it matches."));
    }
  }
  if (h.identityMethod === "manual_attestation") {
    if (!ctx.can?.("pickup.manual_attestation", parcel.collectionCentreId)) return fail("FORBIDDEN", "Only staff authorised for manual identity attestation can use this method.");
    const reason = h.attestationReason?.trim() ?? "";
    if (reason.length < 10) return fail("VALIDATION", "Describe how identity was confirmed (at least 10 characters).");
    verification.exceptionReason = reason.slice(0, 280);
    verification.attestedBy = ctx.actorId;
  }
  return { ok: true, verification };
}

export function confirmHandover(input: DemoData, h: HandoverInput, ctx: EngineContext): Result<{ data: DemoData; record: CollectionRecord }> {
  const v = verifyPickup(input, h.code, ctx.now());
  if (!v.ok) return v;
  const identity = identityProblem(input, v.value.parcel, v.value.student, h, ctx);
  if (!identity.ok) return identity;
  // "Someone else" collecting: needs an approved, unexpired, unused permission for THIS parcel,
  // the approval code the student shared, and the approved collector's name.
  let permission: ProxyRequest | undefined;
  if (h.identityMethod === "authorized_proxy") {
    if (!h.proxyName?.trim()) return fail("VALIDATION", "Enter the name of the authorised person collecting.");
    if (!h.proxyAuthorizationRef?.trim()) return fail("VALIDATION", "Enter the approval code the collector was given.");
    permission = activeProxyPermission(input, v.value.parcel.id, ctx.now());
    if (!permission) return fail("VALIDATION", "There is no approved, unexpired collection permission for this parcel.");
    if (!permission.authorizationCode || normaliseApproval(permission.authorizationCode) !== normaliseApproval(h.proxyAuthorizationRef)) {
      return fail("VALIDATION", "That approval code doesn't match the approved permission.");
    }
    if (normaliseName(permission.proxyName) !== normaliseName(h.proxyName)) {
      return fail("VALIDATION", `The name doesn't match the approved collector (${permission.proxyName}).`);
    }
  }

  const data = clone(input);
  const now = ctx.now().toISOString();
  const parcel = findParcel(data, v.value.parcel.id)!;
  const cred = data.credentials.find((c) => c.id === v.value.credential.id)!;
  const loc = data.locations.find((l) => l.id === parcel.storageLocationId);
  cred.redeemedAt = now;
  setStatus(data, parcel, "collected", ctx);
  if (loc) loc.parcelId = null;
  parcel.storageLocationId = null;

  const record: CollectionRecord = {
    id: ctx.id("col"),
    parcelId: parcel.id,
    credentialId: cred.id,
    studentId: cred.studentId,
    staffId: ctx.actorId,
    identityMethod: h.identityMethod,
    // Record the approved collector's name exactly as approved (the typed name only had to match it).
    proxyName: h.identityMethod === "authorized_proxy" ? (permission?.proxyName ?? h.proxyName?.trim()) : undefined,
    proxyAuthorizationRef: h.identityMethod === "authorized_proxy" ? h.proxyAuthorizationRef?.trim() : undefined,
    collectedAt: now,
    storageLocationLabel: loc ? formatLocation(loc) : "—",
    verification: { credentialPresented: true, ...identity.verification },
  };
  data.collections.unshift(record);
  if (permission) {
    // Consumed in the same atomic operation as the handover: it can never be used twice.
    const used = data.proxyRequests.find((r) => r.id === permission!.id)!;
    used.status = "used";
    used.usedAt = now;
    used.collectionId = record.id;
    audit(data, ctx, "proxy.used", `Collection permission used by ${used.proxyName}`, parcel.id);
  }
  audit(data, ctx, "pickup.collected", `Handed over${record.proxyName ? ` to authorised proxy ${record.proxyName}` : ""}; ${record.storageLocationLabel} freed`, parcel.id);
  notify(data, ctx, parcel, "collected", "Parcel collected", tt`${parcel.trackingNumber} was collected at ${centreName(data, parcel.collectionCentreId)}. Thanks for using UniMail!`);
  return ok({ data, record });
}

export function markNotificationsRead(input: DemoData, studentId: ID): DemoData {
  const data = clone(input);
  for (const n of data.notifications) if (n.studentId === studentId) n.read = true;
  return data;
}

export interface ExceptionHandoverInput {
  parcelId: ID;
  identityConfirmed: boolean;
  /** No QR: only a photo ID check is acceptable (no proxy, no manual attestation). */
  identityMethod: "student_id_card" | "mobile_student_id";
  idLast4: string;
  reason: string;
}

/**
 * Controlled "no phone / no QR" handover. Restricted to staff with the
 * `pickup.exception` permission at this centre, only if the centre policy allows
 * it, and always requires the last 4 ID digits to match. The parcel's live pickup
 * code is consumed in the same operation so it can't be replayed later.
 */
export function confirmExceptionHandover(input: DemoData, h: ExceptionHandoverInput, ctx: EngineContext): Result<{ data: DemoData; record: CollectionRecord }> {
  const parcel = findParcel(input, h.parcelId);
  if (!parcel) return fail("NOT_FOUND", "Parcel not found.");
  if (!ctx.can?.("pickup.exception", parcel.collectionCentreId)) return fail("FORBIDDEN", "Your account isn't authorised for no-QR exception handovers.");
  if (parcel.status === "collected") return fail("ALREADY_COLLECTED", "This parcel has already been collected.");
  if (parcel.status !== "ready") return fail("NOT_READY", "This parcel isn't ready for collection.");
  if (!effectivePolicy(input, parcel.collectionCentreId, ctx.now()).identification.allowQrUnavailableException) return fail("POLICY_VIOLATION", "This centre doesn't allow handovers without a pickup QR.");
  if (h.identityMethod !== "student_id_card" && h.identityMethod !== "mobile_student_id") return fail("VALIDATION", terms("Without a QR, only a student ID check is accepted."));
  const student = input.students.find((s) => s.id === parcel.studentId);
  if (!student) return fail("UNKNOWN_STUDENT", terms("This parcel isn't matched to a student."));
  if (!last4Matches(student, h.idLast4)) return fail("VALIDATION", terms("The last 4 digits don't match this student's ID. Check the card again."));
  const reason = h.reason?.trim() ?? "";
  if (reason.length < 10) return fail("VALIDATION", "Explain why the QR isn't available (at least 10 characters).");
  const identity = identityProblem(input, parcel, student, { ...h, idLast4: h.idLast4 }, ctx);
  if (!identity.ok) return identity;
  const credential = activeCredential(input, parcel.id);
  if (!credential) return fail("CREDENTIAL_UNKNOWN", "This parcel has no active pickup record. Mark it ready again first.");

  const data = clone(input);
  const now = ctx.now().toISOString();
  const p = findParcel(data, parcel.id)!;
  const cred = data.credentials.find((c) => c.id === credential.id)!;
  const loc = data.locations.find((l) => l.id === p.storageLocationId);
  cred.redeemedAt = now;
  setStatus(data, p, "collected", ctx);
  if (loc) loc.parcelId = null;
  p.storageLocationId = null;
  const record: CollectionRecord = {
    id: ctx.id("col"),
    parcelId: p.id,
    credentialId: cred.id,
    studentId: cred.studentId,
    staffId: ctx.actorId,
    identityMethod: h.identityMethod,
    collectedAt: now,
    storageLocationLabel: loc ? formatLocation(loc) : "—",
    verification: { credentialPresented: false, idLast4Matched: true, exceptionReason: reason.slice(0, 280), attestedBy: ctx.actorId },
  };
  data.collections.unshift(record);
  for (const r of data.proxyRequests) if (r.parcelId === p.id && (r.status === "pending" || r.status === "approved")) Object.assign(r, { status: "cancelled", cancelledAt: now });
  audit(data, ctx, "pickup.exception_collected", `Handed over without QR (ID last 4 matched): ${record.verification!.exceptionReason}; ${record.storageLocationLabel} freed`, p.id);
  notify(data, ctx, p, "collected", "Parcel collected", tt`${p.trackingNumber} was collected at ${centreName(data, p.collectionCentreId)} after a student ID check. Contact the centre if this wasn't you.`);
  return ok({ data, record });
}
