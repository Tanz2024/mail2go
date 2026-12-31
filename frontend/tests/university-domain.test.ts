// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as engine from "@/lib/domain/engine";
import { ANGSANA, createSeedData, DEMO_STAFF_ID, locationId } from "@/lib/demo/seed";
import type { DemoData, Parcel } from "@/lib/types";
import { buildPolicyVersion, collectionDeadline, DEFAULT_POLICY, effectivePolicy, isOpenAt, localDate, openDaysBetween, zonedStartOfDay, type CentrePolicy } from "@/lib/domain/policy";
import { authorizeReturn, cancelReturn, completeReturn, requestReturnReview, runUnclaimedSweep, studentDeadline, unclaimedQueue } from "@/lib/domain/unclaimed";
import { canAtCentre, centresFor, resolveCentreScope, type PermissionGrant } from "@/lib/domain/permissions";
import { bucketOf, operationalReport, operationsTable } from "@/lib/domain/analytics";
import { auditExportCsv, buildAuditExport, csvCell, pageAudit, redactDetail, unifyAudit, AUDIT_EXPORT_MAX_ROWS } from "@/lib/domain/audit-export";
import { previewRetention, PURGE_ENABLED, retentionItems, validateRetentionInput, type LegalHold, type RetentionPolicy } from "@/lib/domain/retention";

const MELATI = "centre-melati";
const OVERFLOW = "centre-overflow";

function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`Expected ok, got: ${r.error.message}`);
  return r.value;
}

/** Context whose clock can be moved, with an explicit permission set. */
function clockCtx(start: string, actorId = DEMO_STAFF_ID, perms: string[] = []) {
  let now = new Date(start);
  let n = 0;
  const ctx: engine.EngineContext & { set(iso: string): void } = {
    now: () => now,
    id: (p) => `${p}-u${++n}`,
    code: () => `UM-UNIT-${String(++n).padStart(4, "0")}`,
    actorId,
    can: (perm) => perms.includes(perm),
    set: (iso) => {
      now = new Date(iso);
    },
  };
  return ctx;
}

const withPolicy = (data: DemoData, centreId: string, patch: Partial<CentrePolicy>, effectiveFrom = "2026-01-01T00:00:00.000Z", version = 1): DemoData => ({
  ...data,
  policies: [...(data.policies ?? []), { id: `pol-${centreId}-${version}`, centreId, version, effectiveFrom, createdAt: effectiveFrom, createdBy: "admin", changeNote: "test", policy: { ...DEFAULT_POLICY, ...patch } }],
});

/** Registers, shelves, processes and readies a parcel at `at` (MYT business time). */
function readyParcel(data: DemoData, at: string, tracking = "UNI000000001"): { data: DemoData; parcel: Parcel; code: string } {
  const ctx = clockCtx(at);
  let d = unwrap(engine.registerParcel(data, { trackingNumber: tracking, courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Aina Sofea", collectionCentreId: ANGSANA }, ctx)).data;
  const parcel = d.parcels[0];
  const free = d.locations.find((l) => l.collectionCentreId === ANGSANA && !l.parcelId && l.size === "S")!;
  d = unwrap(engine.assignStorage(d, parcel.id, free.id, ctx)).data;
  d = unwrap(engine.startProcessing(d, parcel.id, ctx)).data;
  const r = unwrap(engine.markReady(d, parcel.id, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true }, ctx));
  return { data: r.data, parcel: r.data.parcels.find((p) => p.id === parcel.id)!, code: r.credential.code };
}

const base = () => createSeedData(new Date("2026-10-11T10:00:00.000Z"));

// ------------------------------------------------------------------ policies & calendar

describe("centre policies and Malaysia-local calendar", () => {
  it("uses the Malaysia local date, not the UTC date, near midnight", () => {
    // 2026-10-12T16:30Z is 00:30 on 13 Oct in Kuala Lumpur.
    expect(localDate(new Date("2026-10-12T16:30:00Z"), "Asia/Kuala_Lumpur").date).toBe("2026-10-13");
    expect(zonedStartOfDay("2026-10-13", "Asia/Kuala_Lumpur").toISOString()).toBe("2026-10-12T16:00:00.000Z");
  });

  it("refuses registration on a policy closure day in local time even when the UTC date differs", () => {
    const data = withPolicy(base(), ANGSANA, { closures: [{ date: "2026-10-13", label: "Public holiday (synthetic)" }] });
    const r = engine.registerParcel(data, { trackingNumber: "CLOSED00001", courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: ANGSANA }, clockCtx("2026-10-12T16:30:00Z"));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.message).toMatch(/closed today/);
  });

  it("counts holding days in open days, skipping closed weekdays and holidays", () => {
    const policy: CentrePolicy = { ...DEFAULT_POLICY, holdingPeriodDays: 3, closures: [{ date: "2026-10-14", label: "Holiday" }] };
    // Ready Monday 12 Oct 10:00 MYT. Open days after: Tue 13, (Wed 14 holiday), Thu 15, Fri 16.
    const ready = new Date("2026-10-12T02:00:00Z");
    expect(collectionDeadline(policy, ready).toISOString()).toBe("2026-10-16T15:59:59.999Z");
    expect(openDaysBetween(policy, ready, new Date("2026-10-15T02:00:00Z"))).toBe(2);
    // Sunday is closed in the default calendar.
    expect(isOpenAt(policy, new Date("2026-10-18T03:00:00Z"))).toBe(false);
    expect(isOpenAt(policy, new Date("2026-10-13T03:00:00Z"))).toBe(true);
  });

  it("rejects invalid configurations", () => {
    const data = base();
    const bad = (policy: unknown) => buildPolicyVersion(data, { centreId: ANGSANA, changeNote: "Test change", policy }, "admin", new Date(), "id");
    expect(bad({ ...DEFAULT_POLICY, timeZone: "Mars/Olympus" }).ok).toBe(false);
    expect(bad({ ...DEFAULT_POLICY, holdingPeriodDays: 0 }).ok).toBe(false);
    expect(bad({ ...DEFAULT_POLICY, reminderDays: [30] }).ok).toBe(false);
    expect(bad({ ...DEFAULT_POLICY, returnToSender: { enabled: true, approvalReference: null } }).ok).toBe(false);
    expect(bad({ ...DEFAULT_POLICY, operatingHours: Array(7).fill(null) }).ok).toBe(false);
    expect(bad({ ...DEFAULT_POLICY, identification: { ...DEFAULT_POLICY.identification, allowedMethods: ["manual_attestation"] } }).ok).toBe(false);
    expect(bad({ ...DEFAULT_POLICY, operatingHours: [null, { open: "17:00", close: "09:00" }, null, null, null, null, null] }).ok).toBe(false);
    expect(bad(DEFAULT_POLICY).ok).toBe(true);
  });

  it("versions policies, refuses backdating and applies scheduled versions only when effective", () => {
    const now = new Date("2026-10-11T10:00:00Z");
    let data = base();
    expect(buildPolicyVersion(data, { centreId: ANGSANA, effectiveFrom: "2026-10-01T00:00:00Z", changeNote: "Backdated", policy: DEFAULT_POLICY }, "admin", now, "x").ok).toBe(false);
    const v1 = buildPolicyVersion(data, { centreId: ANGSANA, effectiveFrom: "2026-10-20T00:00:00Z", changeNote: "Longer holding", policy: { ...DEFAULT_POLICY, holdingPeriodDays: 21 } }, "admin", now, "v1");
    if (!v1.ok) throw new Error(v1.message);
    data = { ...data, policies: [v1.version] };
    expect(effectivePolicy(data, ANGSANA, now).holdingPeriodDays).toBe(14);
    expect(effectivePolicy(data, ANGSANA, new Date("2026-10-21T00:00:00Z")).holdingPeriodDays).toBe(21);
    // Isolation: another centre keeps defaults.
    expect(effectivePolicy(data, MELATI, new Date("2026-10-21T00:00:00Z")).holdingPeriodDays).toBe(14);
    expect(buildPolicyVersion(data, { centreId: "centre-nowhere", changeNote: "Unknown", policy: DEFAULT_POLICY }, "admin", now, "x").ok).toBe(false);
  });

  it("resolves overlapping versions with the same effective time by version number", () => {
    let data = withPolicy(base(), ANGSANA, { holdingPeriodDays: 10 }, "2026-01-01T00:00:00.000Z", 1);
    data = withPolicy(data, ANGSANA, { holdingPeriodDays: 12 }, "2026-01-01T00:00:00.000Z", 2);
    expect(effectivePolicy(data, ANGSANA).holdingPeriodDays).toBe(12);
  });

  it("enforces intake restrictions, shelf capacity and proxy rules", () => {
    let data = withPolicy(base(), ANGSANA, { maxParcelSize: "M", restrictedCategories: ["perishable"], shelfCapacity: 1, proxy: { enabled: false, maxValidityDays: 1 } });
    const ctx = clockCtx("2026-10-12T02:00:00Z");
    const input = { trackingNumber: "BIG000000001", courier: "Pos Laju" as const, size: "L" as const, studentId: "stu-aina", labelName: "Aina", collectionCentreId: ANGSANA };
    expect(engine.registerParcel(data, input, ctx)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
    expect(engine.registerParcel(data, { ...input, size: "S", category: "perishable" }, ctx)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
    // Seed already has stored parcels at Angsana, so capacity 1 is exceeded.
    const reg = unwrap(engine.registerParcel(data, { ...input, size: "S" }, ctx));
    data = reg.data;
    const slot = data.locations.find((l) => l.collectionCentreId === ANGSANA && !l.parcelId && l.size === "S")!;
    expect(engine.assignStorage(data, reg.parcel.id, slot.id, ctx)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
    const ready = base().parcels.find((p) => p.status === "ready" && p.studentId && p.collectionCentreId === ANGSANA)!;
    expect(engine.createProxyRequest(data, ready.id, ready.studentId!, "Friend", undefined, "2026-10-13T00:00:00Z", ctx)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
  });
});

// ------------------------------------------------------------------ pickup verification methods

describe("identity verification at handover", () => {
  const setup = (patch: Partial<CentrePolicy> = {}) => {
    const { data, parcel, code } = readyParcel(withPolicy(base(), ANGSANA, patch), "2026-10-12T02:00:00Z");
    const student = data.students.find((s) => s.id === parcel.studentId)!;
    return { data, parcel, code, last4: student.studentNumber.slice(-4) };
  };

  it("QR verification alone never collects", () => {
    const { data, code, parcel } = setup();
    const v = unwrap(engine.verifyPickup(data, code, new Date("2026-10-12T03:00:00Z")));
    expect(v.parcel.id).toBe(parcel.id);
    expect(data.parcels.find((p) => p.id === parcel.id)!.status).toBe("ready");
  });

  it("collects with a physical student ID and records minimal metadata only", () => {
    const { data, code, last4 } = setup();
    const r = unwrap(engine.confirmHandover(data, { code, identityConfirmed: true, identityMethod: "student_id_card", idLast4: last4 }, clockCtx("2026-10-12T03:00:00Z")));
    expect(r.record.verification).toEqual({ credentialPresented: true, idLast4Matched: true });
    expect(JSON.stringify(r.record)).not.toContain(last4 + '"');
  });

  it("accepts mobile student ID when policy allows and rejects it when not", () => {
    const ok = setup();
    expect(engine.confirmHandover(ok.data, { code: ok.code, identityConfirmed: true, identityMethod: "mobile_student_id" }, clockCtx("2026-10-12T03:00:00Z")).ok).toBe(true);
    const no = setup({ identification: { ...DEFAULT_POLICY.identification, allowedMethods: ["student_id_card"] } });
    expect(engine.confirmHandover(no.data, { code: no.code, identityConfirmed: true, identityMethod: "mobile_student_id" }, clockCtx("2026-10-12T03:00:00Z"))).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
  });

  it("rejects missing identity confirmation, wrong last-4 digits and required-but-missing digits", () => {
    const { data, code } = setup({ identification: { ...DEFAULT_POLICY.identification, requireIdLast4: true } });
    const ctx = clockCtx("2026-10-12T03:00:00Z");
    expect(engine.confirmHandover(data, { code, identityConfirmed: false, identityMethod: "student_id_card" }, ctx).ok).toBe(false);
    expect(engine.confirmHandover(data, { code, identityConfirmed: true, identityMethod: "student_id_card", idLast4: "0000" }, ctx).ok).toBe(false);
    expect(engine.confirmHandover(data, { code, identityConfirmed: true, identityMethod: "student_id_card" }, ctx).ok).toBe(false);
  });

  it("restricts manual attestation to explicitly permitted staff with a reason", () => {
    const allowed = { ...DEFAULT_POLICY.identification, allowedMethods: ["student_id_card", "manual_attestation"] as CentrePolicy["identification"]["allowedMethods"] };
    const { data, code } = setup({ identification: allowed });
    const input = { code, identityConfirmed: true, identityMethod: "manual_attestation" as const, attestationReason: "Verified against faculty letter (synthetic)" };
    expect(engine.confirmHandover(data, input, clockCtx("2026-10-12T03:00:00Z"))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(engine.confirmHandover(data, { ...input, attestationReason: "short" }, clockCtx("2026-10-12T03:00:00Z", DEMO_STAFF_ID, ["pickup.manual_attestation"])).ok).toBe(false);
    const r = unwrap(engine.confirmHandover(data, input, clockCtx("2026-10-12T03:00:00Z", DEMO_STAFF_ID, ["pickup.manual_attestation"])));
    expect(r.record.verification).toMatchObject({ credentialPresented: true, attestedBy: DEMO_STAFF_ID });
  });

  it("rejects reused credentials and double handover", () => {
    const { data, code } = setup();
    const ctx = clockCtx("2026-10-12T03:00:00Z");
    const first = unwrap(engine.confirmHandover(data, { code, identityConfirmed: true, identityMethod: "student_id_card" }, ctx));
    expect(engine.confirmHandover(first.data, { code, identityConfirmed: true, identityMethod: "student_id_card" }, ctx)).toMatchObject({ ok: false, error: { code: "ALREADY_COLLECTED" } });
    expect(engine.verifyPickup(first.data, code)).toMatchObject({ ok: false, error: { code: "ALREADY_COLLECTED" } });
  });

  it("supports the controlled no-QR exception only with permission, policy, matching ID and a reason, and voids the QR", () => {
    const { data, parcel, code, last4 } = setup();
    const input = { parcelId: parcel.id, identityConfirmed: true, identityMethod: "student_id_card" as const, idLast4: last4, reason: "Student's phone battery is flat (synthetic)" };
    expect(engine.confirmExceptionHandover(data, input, clockCtx("2026-10-12T03:00:00Z"))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    const ctx = clockCtx("2026-10-12T03:00:00Z", DEMO_STAFF_ID, ["pickup.exception"]);
    expect(engine.confirmExceptionHandover(data, { ...input, idLast4: "9999" }, ctx).ok).toBe(false);
    expect(engine.confirmExceptionHandover(data, { ...input, reason: "no" }, ctx).ok).toBe(false);
    expect(engine.confirmExceptionHandover(data, { ...input, identityMethod: "authorized_proxy" as never }, ctx).ok).toBe(false);
    const done = unwrap(engine.confirmExceptionHandover(data, input, ctx));
    expect(done.record.verification).toMatchObject({ credentialPresented: false, idLast4Matched: true });
    expect(done.data.parcels.find((p) => p.id === parcel.id)).toMatchObject({ status: "collected", storageLocationId: null });
    expect(done.data.audit.some((a) => a.action === "pickup.exception_collected")).toBe(true);
    expect(engine.verifyPickup(done.data, code)).toMatchObject({ ok: false, error: { code: "ALREADY_COLLECTED" } });
    const disabled = setup({ identification: { ...DEFAULT_POLICY.identification, allowQrUnavailableException: false } });
    expect(engine.confirmExceptionHandover(disabled.data, { ...input, parcelId: disabled.parcel.id }, ctx)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
  });
});

// ------------------------------------------------------------------ unclaimed parcels

describe("unclaimed parcels and returns", () => {
  const approved = { returnToSender: { enabled: true, approvalReference: "SYNTHETIC-APPROVAL-001" }, holdingPeriodDays: 3, reminderDays: [1, 2], escalationAfterDays: 3 };

  it("computes storage days on the centre calendar and flags overdue parcels", () => {
    const { data, parcel } = readyParcel(withPolicy(base(), ANGSANA, { holdingPeriodDays: 3 }), "2026-10-12T02:00:00Z");
    const before = unclaimedQueue(data, [ANGSANA], new Date("2026-10-14T02:00:00Z")).find((i) => i.parcelId === parcel.id)!;
    expect(before).toMatchObject({ openDaysInStorage: 2, overdue: false, hasRecipient: true });
    const after = unclaimedQueue(data, [ANGSANA], new Date("2026-10-15T16:30:00Z")).find((i) => i.parcelId === parcel.id)!;
    expect(after.overdue).toBe(true);
    expect(JSON.stringify(after)).not.toMatch(/Aina|@/);
    expect(studentDeadline(data, parcel, new Date("2026-10-13T02:00:00Z"))).toMatchObject({ deadline: "2026-10-15T15:59:59.999Z", openDaysLeft: 2 });
  });

  it("shows students no collection deadline when the centre has no saved policy", () => {
    const { data, parcel } = readyParcel(base(), "2026-10-12T02:00:00Z");
    expect(studentDeadline(data, parcel, new Date("2026-10-13T02:00:00Z"))).toBeNull();
  });

  it("shifts deadlines across holidays", () => {
    const { data, parcel } = readyParcel(withPolicy(base(), ANGSANA, { holdingPeriodDays: 3, closures: [{ date: "2026-10-14", label: "Holiday" }] }), "2026-10-12T02:00:00Z");
    expect(unclaimedQueue(data, [ANGSANA], new Date("2026-10-15T16:30:00Z")).find((i) => i.parcelId === parcel.id)!.overdue).toBe(false);
  });

  it("generates reminders and escalations exactly once across repeated sweeps", () => {
    const { data } = readyParcel(withPolicy(base(), ANGSANA, approved), "2026-10-12T02:00:00Z");
    const ctx = clockCtx("2026-10-16T02:00:00Z", "system");
    const first = unwrap(runUnclaimedSweep(data, [ANGSANA], ctx));
    expect(first.reminders).toBeGreaterThanOrEqual(2);
    expect(first.escalations).toBeGreaterThanOrEqual(1);
    const second = unwrap(runUnclaimedSweep(first.data, [ANGSANA], ctx));
    expect(second.reminders).toBe(0);
    expect(second.escalations).toBe(0);
    expect(second.data.notifications.length).toBe(first.data.notifications.length);
    // Sweeps never change parcel status.
    expect(second.data.parcels.map((p) => p.status)).toEqual(data.parcels.map((p) => p.status));
  });

  it("does not remind before the reminder's local day begins", () => {
    const { data, parcel } = readyParcel(withPolicy(base(), ANGSANA, approved), "2026-10-12T02:00:00Z");
    // 15:59Z on 12 Oct is 23:59 MYT, still the ready day.
    const r = unwrap(runUnclaimedSweep(data, [ANGSANA], clockCtx("2026-10-12T15:59:00Z", "system")));
    expect(r.data.scheduledActions!.filter((a) => a.parcelId === parcel.id)).toHaveLength(0);
  });

  it("requires review, a second authoriser and an approved policy before a return; never automatic", () => {
    const noPolicy = readyParcel(withPolicy(base(), ANGSANA, { holdingPeriodDays: 3 }), "2026-10-12T02:00:00Z");
    const early = clockCtx("2026-10-13T02:00:00Z");
    expect(requestReturnReview(noPolicy.data, noPolicy.parcel.id, "Uncollected", early)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });
    const late = clockCtx("2026-10-20T02:00:00Z");
    const opened = unwrap(requestReturnReview(noPolicy.data, noPolicy.parcel.id, "Uncollected after holding period", late));
    expect(requestReturnReview(opened.data, noPolicy.parcel.id, "Duplicate review", late).ok).toBe(false);
    const other = clockCtx("2026-10-20T03:00:00Z", "staff-supervisor");
    expect(authorizeReturn(opened.data, opened.returnCase.id, "", other)).toMatchObject({ ok: false, error: { code: "POLICY_VIOLATION" } });

    const { data, parcel, code } = readyParcel(withPolicy(base(), ANGSANA, approved), "2026-10-12T02:00:00Z", "UNI000000002");
    const review = unwrap(requestReturnReview(data, parcel.id, "Uncollected after holding period", late));
    expect(authorizeReturn(review.data, review.returnCase.id, "", late)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(completeReturn(review.data, review.returnCase.id, "RTS-123", other).ok).toBe(false);
    const auth = unwrap(authorizeReturn(review.data, review.returnCase.id, "Checked shelf", other));
    expect(auth.returnCase.approvalReference).toBe("SYNTHETIC-APPROVAL-001");
    // Handover can't race an authorised return.
    expect(engine.confirmHandover(auth.data, { code, identityConfirmed: true, identityMethod: "student_id_card" }, late).ok).toBe(false);
    expect(completeReturn(auth.data, review.returnCase.id, "", late).ok).toBe(false);
    const done = unwrap(completeReturn(auth.data, review.returnCase.id, "RTS-123", late));
    const returned = done.data.parcels.find((p) => p.id === parcel.id)!;
    expect(returned.status).toBe("returned");
    expect(returned.storageLocationId).toBeNull();
    expect(done.data.locations.some((l) => l.parcelId === parcel.id)).toBe(false);
    expect(engine.verifyPickup(done.data, code).ok).toBe(false);
    expect(done.data.audit.map((a) => a.action)).toEqual(expect.arrayContaining(["return.requested", "return.authorized", "return.completed"]));
    expect(cancelReturn(done.data, review.returnCase.id, "Too late", late).ok).toBe(false);
  });

  it("lets a cancelled return go back to normal collection", () => {
    const { data, parcel, code } = readyParcel(withPolicy(base(), ANGSANA, approved), "2026-10-12T02:00:00Z");
    const late = clockCtx("2026-10-20T02:00:00Z");
    const review = unwrap(requestReturnReview(data, parcel.id, "Uncollected after holding period", late));
    const auth = unwrap(authorizeReturn(review.data, review.returnCase.id, "", clockCtx("2026-10-20T02:00:00Z", "staff-supervisor")));
    const cancelled = unwrap(cancelReturn(auth.data, review.returnCase.id, "Student arrived", late));
    expect(engine.confirmHandover(cancelled.data, { code, identityConfirmed: true, identityMethod: "student_id_card" }, late).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ permissions

describe("central authorization scopes", () => {
  const data = base();
  const grant = (permission: PermissionGrant["permission"], scopeType: PermissionGrant["scopeType"], scopeId: string, revokedAt: string | null = null): PermissionGrant => ({ permission, scopeType, scopeId, revokedAt });

  it("never grants anything without an explicit grant", () => {
    expect(canAtCentre([], "analytics.view", data, ANGSANA)).toBe(false);
    expect(resolveCentreScope([], "analytics.view", data, {}).ok).toBe(false);
  });

  it("covers centres by centre, campus and university scope, and ignores revoked grants", () => {
    expect(centresFor([grant("analytics.view", "centre", ANGSANA)], "analytics.view", data)).toEqual([ANGSANA]);
    expect(centresFor([grant("analytics.view", "campus", "campus-main")], "analytics.view", data).sort()).toEqual([ANGSANA, MELATI].sort());
    expect(centresFor([grant("analytics.view", "university", "uni-demo")], "analytics.view", data)).toHaveLength(3);
    expect(centresFor([grant("analytics.view", "university", "uni-demo", "2026-01-01")], "analytics.view", data)).toHaveLength(0);
    expect(centresFor([grant("audit.view", "university", "uni-demo")], "analytics.view", data)).toHaveLength(0);
  });

  it("denies requests for centres or campuses outside the grant", () => {
    const g = [grant("analytics.view", "centre", ANGSANA)];
    expect(resolveCentreScope(g, "analytics.view", data, { centreId: OVERFLOW }).ok).toBe(false);
    expect(resolveCentreScope(g, "analytics.view", data, { campusId: "campus-main" }).ok).toBe(false);
    expect(resolveCentreScope(g, "analytics.view", data, { centreId: ANGSANA })).toEqual({ ok: true, centres: [ANGSANA] });
  });
});

// ------------------------------------------------------------------ analytics

describe("operational analytics", () => {
  it("calculates metrics against a known fixture and excludes other centres", () => {
    let data = base();
    data = { ...data, parcels: [], locations: data.locations, audit: [] };
    const mk = (id: string, centre: string, receivedAt: string, extra: Partial<Parcel> = {}): Parcel => ({ id, trackingNumber: id.toUpperCase(), courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "x", collectionCentreId: centre, status: "received", storageLocationId: null, receivedAt, updatedAt: receivedAt, ...extra });
    data.parcels = [
      mk("a1", ANGSANA, "2026-10-05T01:00:00Z", { status: "collected", processingAt: "2026-10-05T02:00:00Z", readyAt: "2026-10-05T03:00:00Z", collectedAt: "2026-10-05T05:00:00Z" }),
      mk("a2", ANGSANA, "2026-10-05T16:30:00Z", { status: "ready", processingAt: "2026-10-05T17:30:00Z", readyAt: "2026-10-05T18:00:00Z" }),
      mk("p1", OVERFLOW, "2026-10-05T01:00:00Z", { status: "collected", processingAt: "2026-10-05T01:30:00Z", readyAt: "2026-10-05T02:00:00Z", collectedAt: "2026-10-05T02:10:00Z" }),
    ];
    const q = { centres: [ANGSANA], from: new Date("2026-10-04T16:00:00Z"), to: new Date("2026-10-11T15:59:59Z"), granularity: "day" as const };
    const r = operationalReport(data, q, new Date("2026-10-08T00:00:00Z"), { failedQrVerifications: 2 });
    expect(r.totals).toMatchObject({ received: 2, processed: 2, readied: 2, collected: 1, readyNow: 1, failedQrVerifications: 2 });
    expect(r.averages.processingMinutes).toBe(60);
    expect(r.averages.collectionWaitMinutes).toBe(120);
    expect(r.averages.dwellMinutes).toBe(240);
    expect(r.centres.map((c) => c.centreId)).toEqual([ANGSANA]);
    expect(r.dataClassification).toBe("synthetic");
    // a2 arrived 16:30Z on 5 Oct = 00:30 on 6 Oct in Malaysia: bucketed on the 6th.
    expect(r.trend.find((t) => t.bucket === "2026-10-05")!.received).toBe(1);
    expect(r.trend.find((t) => t.bucket === "2026-10-06")!.received).toBe(1);
    expect(JSON.stringify(r)).not.toMatch(/stu-aina|Aina|@/);
  });

  it("buckets weeks from Monday and months in local time", () => {
    expect(bucketOf(new Date("2026-10-11T10:00:00Z"), "week", "Asia/Kuala_Lumpur")).toBe("2026-10-05");
    expect(bucketOf(new Date("2026-10-31T16:30:00Z"), "month", "Asia/Kuala_Lumpur")).toBe("2026-11");
  });

  it("paginates the de-identified operations table", () => {
    const data = base();
    const q = { centres: [ANGSANA], from: new Date("2020-01-01"), to: new Date("2030-01-01"), pageSize: 2 };
    const t = operationsTable(data, q, new Date());
    expect(t.items).toHaveLength(2);
    expect(t.pageCount).toBe(Math.ceil(t.total / 2));
    expect(t.items.every((i) => i.centreId === ANGSANA)).toBe(true);
    expect(JSON.stringify(t)).not.toMatch(/studentId|@/);
  });
});

// ------------------------------------------------------------------ audit export

describe("audit export", () => {
  it("redacts codes, emails, long numbers, tokens and proxy names", () => {
    expect(redactDetail("Code UM-AB12-CD34 sent to aina@student.campus.example for 2023456789")).toBe("Code [pickup-code] sent to [email] for [number]");
    expect(redactDetail("Proxy request for Siti Nur")).toBe("Proxy request for [name]");
    expect(redactDetail("Handed over to authorised proxy Ali Bin Abu; Rack A freed")).toBe("Handed over to authorised proxy [name]; Rack A freed");
    expect(redactDetail("reset token=abc123")).toBe("reset token=[redacted]");
    expect(redactDetail("x".repeat(40))).toBe("[token]");
  });

  it("neutralises CSV formula injection", () => {
    for (const evil of ["=HYPERLINK(\"http://x\")", "+1+1", "-2", "@SUM(A1)", "\tcmd", "|calc"]) expect(csvCell(evil).startsWith("\"'")).toBe(true);
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line1\nline2")).toBe('"line1 line2"');
  });

  it("scopes to permitted centres, excludes unscoped events and filters by type and date", () => {
    const data = base();
    const security = [
      { id: "s1", at: "2026-10-10T00:00:00Z", action: "auth.login_failed", actorId: null, centreId: ANGSANA, detail: "Failed sign-in for rahman@campus.example" },
      { id: "s2", at: "2026-10-10T00:00:00Z", action: "auth.login_failed", actorId: null, centreId: OVERFLOW, detail: "other" },
      { id: "s3", at: "2026-10-10T00:00:00Z", action: "system.boot", actorId: null, centreId: null, detail: "unscoped" },
    ];
    const all = unifyAudit(data, security);
    const page = pageAudit(all, { centres: [ANGSANA], source: "security" });
    expect(page.items.map((i) => i.id)).toEqual(["s1"]);
    expect(page.items[0].detail).toBe("Failed sign-in for [email]");
    const ops = pageAudit(all, { centres: [ANGSANA], actions: ["parcel."] });
    expect(ops.items.every((i) => i.action.startsWith("parcel.") && i.centreId === ANGSANA)).toBe(true);
    expect(pageAudit(all, { centres: [ANGSANA], from: new Date("2099-01-01") }).total).toBe(0);
  });

  it("bounds exports, reports truncation and writes metadata", () => {
    const data = base();
    const many = Array.from({ length: AUDIT_EXPORT_MAX_ROWS + 5 }, (_, i) => ({ id: `s${i}`, at: "2026-10-10T00:00:00Z", action: "auth.login_failed", actorId: null, centreId: ANGSANA, detail: "=cmd" }));
    const exp = buildAuditExport(unifyAudit(data, many), { centres: [ANGSANA], source: "security" }, { exportId: "exp-1", generatedAt: "2026-10-11T00:00:00Z", generatedBy: "admin" });
    expect(exp.metadata).toMatchObject({ rowCount: AUDIT_EXPORT_MAX_ROWS, truncated: true, redacted: true });
    const csv = auditExportCsv(exp);
    expect(csv.split("\r\n")[0]).toContain("TRUNCATED");
    expect(csv).not.toMatch(/,"=cmd"/);
  });
});

// ------------------------------------------------------------------ retention

describe("retention and legal holds", () => {
  const data = base();
  const policy = (category: RetentionPolicy["category"], retentionDays: number | null, approvalReference: string | null = null): RetentionPolicy => ({ category, retentionDays, approvalReference, updatedBy: "admin", updatedAt: "2026-10-01T00:00:00Z" });

  it("keeps everything when nothing is configured and never enables purge", () => {
    const rows = previewRetention(retentionItems(data, [ANGSANA]), [], [], new Date("2030-01-01"));
    expect(rows.every((r) => r.eligible === 0)).toBe(true);
    expect(rows.find((r) => r.category === "operational_audit")!.status).toBe("not_configured");
    expect(PURGE_ENABLED).toBe(false);
  });

  it("calculates eligibility and honours legal holds", () => {
    const items = retentionItems(data, [ANGSANA]);
    const parcelId = items.collections[0]?.parcelId ?? items.operational_audit[0].parcelId!;
    const hold: LegalHold = { id: "h1", scopeType: "parcel", scopeId: parcelId, reason: "Synthetic investigation", createdBy: "admin", createdAt: "2026-10-01T00:00:00Z" };
    const now = new Date("2030-01-01");
    const without = previewRetention(items, [policy("operational_audit", 30)], [], now).find((r) => r.category === "operational_audit")!;
    const withHold = previewRetention(items, [policy("operational_audit", 30)], [hold], now).find((r) => r.category === "operational_audit")!;
    expect(without.status).toBe("configured_pending_approval");
    expect(without.eligible).toBe(without.total);
    expect(withHold.protectedByHold).toBeGreaterThan(0);
    expect(withHold.eligible).toBe(without.eligible - withHold.protectedByHold);
    const released = previewRetention(items, [policy("operational_audit", 30, "SYN-REF")], [{ ...hold, releasedAt: "2026-10-02T00:00:00Z" }], now).find((r) => r.category === "operational_audit")!;
    expect(released).toMatchObject({ status: "approved_preview_only", protectedByHold: 0 });
  });

  it("never makes security audit deletable and validates inputs", () => {
    expect(validateRetentionInput({ category: "security_audit", retentionDays: 365 })).not.toBeNull();
    expect(validateRetentionInput({ category: "collections", retentionDays: 5 })).not.toBeNull();
    expect(validateRetentionInput({ category: "nope", retentionDays: null })).not.toBeNull();
    expect(validateRetentionInput({ category: "collections", retentionDays: 365, approvalReference: "SYN-1" })).toBeNull();
    const rows = previewRetention({ ...retentionItems(data, [ANGSANA]), security_audit: [{ id: "x", at: "2000-01-01T00:00:00Z" }] }, [policy("security_audit", 30)], [], new Date());
    expect(rows.find((r) => r.category === "security_audit")).toMatchObject({ status: "never_deletable", eligible: 0 });
  });

  it("scopes retention items to permitted centres", () => {
    const items = retentionItems(data, [OVERFLOW]);
    const angsana = new Set(data.parcels.filter((p) => p.collectionCentreId === ANGSANA).map((p) => p.id));
    expect(items.operational_audit.some((i) => angsana.has(i.parcelId!))).toBe(false);
  });
});

describe("seed sanity for fixtures used above", () => {
  it("has storage at Angsana", () => {
    expect(base().locations.some((l) => l.id === locationId(ANGSANA, "A", 4, 1))).toBe(true);
  });
});
