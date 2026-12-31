import { createSeedData } from "@/lib/demo/seed";
import * as engine from "@/lib/domain/engine";
import type { EngineContext } from "@/lib/domain/engine";
import type { DemoData } from "@/lib/types";

let n = 0;
let clock = new Date("2026-03-01T09:00:00Z");
const ctx = (actorId = "staff-rahman"): EngineContext => ({ now: () => clock, id: (p) => `${p}-${++n}`, code: () => `UM-PRX${n}-CODE`, actorId });
const later = (hours: number) => new Date(clock.getTime() + hours * 3600_000).toISOString();

/** A ready parcel with an active pickup QR, owned by stu-aina. */
function readyParcel(): { data: DemoData; parcelId: string; qr: string } {
  clock = new Date("2026-03-01T09:00:00Z");
  let data = createSeedData(clock);
  const r = engine.markReady(data, "p-001", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true }, ctx());
  if (!r.ok) throw new Error(r.error.message);
  data = r.value.data;
  return { data, parcelId: "p-001", qr: r.value.credential.code };
}

function approved(name = "Siti Aminah") {
  const { data, parcelId, qr } = readyParcel();
  const req = engine.createProxyRequest(data, parcelId, "stu-aina", name, "IC ending 1234", later(24), ctx("stu-aina"));
  if (!req.ok) throw new Error(req.error.message);
  const rev = engine.reviewProxyRequest(req.value.data, req.value.request.id, "approved", undefined, ctx());
  if (!rev.ok) throw new Error(rev.error.message);
  return { data: rev.value.data, parcelId, qr, request: rev.value.request };
}

const handover = (data: DemoData, qr: string, name: string, code: string) =>
  engine.confirmHandover(data, { code: qr, identityConfirmed: true, identityMethod: "authorized_proxy", proxyName: name, proxyAuthorizationRef: code }, ctx());

describe("proxy collection permissions", () => {
  it("approval issues a code and notifies the student in-app and by email", () => {
    const { data, request } = approved();
    expect(request.status).toBe("approved");
    expect(request.authorizationCode).toMatch(/^UM-/);
    const note = data.notifications.find((x) => x.kind === "proxy_approved")!;
    expect(note).toMatchObject({ studentId: "stu-aina", read: false });
    expect(note.message).toContain(request.authorizationCode);
    expect(note.email?.subject).toMatch(/Collection permission approved/);
    expect(note.email?.body).toContain(request.authorizationCode!);
    expect(note.email?.body).toMatch(/photo ID/);
  });

  it("rejection needs a reason and tells the student why", () => {
    const { data, parcelId } = readyParcel();
    const req = engine.createProxyRequest(data, parcelId, "stu-aina", "Someone", undefined, later(24), ctx("stu-aina"));
    if (!req.ok) throw new Error();
    expect(engine.reviewProxyRequest(req.value.data, req.value.request.id, "rejected", "  ", ctx()).ok).toBe(false);
    const rev = engine.reviewProxyRequest(req.value.data, req.value.request.id, "rejected", "Name doesn't match our records", ctx());
    if (!rev.ok) throw new Error();
    expect(rev.value.request.authorizationCode).toBeUndefined();
    const note = rev.value.data.notifications.find((x) => x.kind === "proxy_rejected")!;
    expect(note.message).toContain("Name doesn't match our records");
    expect(note.email?.subject).toMatch(/not approved/);
  });

  it("the student can cancel a pending or approved permission, removing the code", () => {
    const { data, request } = approved();
    expect(engine.cancelProxyRequest(data, request.id, "stu-haziq", ctx("stu-haziq")).ok).toBe(false); // not theirs
    const c = engine.cancelProxyRequest(data, request.id, "stu-aina", ctx("stu-aina"));
    if (!c.ok) throw new Error();
    expect(c.value.request).toMatchObject({ status: "cancelled", authorizationCode: undefined });
    expect(engine.cancelProxyRequest(c.value.data, request.id, "stu-aina", ctx("stu-aina")).ok).toBe(false);
  });

  it("verification shows the approved collector's name but never the code", () => {
    const { data, qr, request } = approved();
    const v = engine.verifyPickup(data, qr, clock);
    expect(v.ok && v.value.proxy).toEqual({ name: request.proxyName, expiresAt: request.expiresAt });
    expect(JSON.stringify(v.ok && v.value.proxy)).not.toContain(request.authorizationCode!);
  });

  it("handover by someone else requires the matching approval code and name, then consumes the permission", () => {
    const { data, qr, request } = approved("Siti Aminah");
    const wrongCode = handover(data, qr, "Siti Aminah", "UM-WRONG-0000");
    expect(!wrongCode.ok && wrongCode.error.message).toMatch(/approval code doesn't match/);
    const wrongName = handover(data, qr, "Somebody Else", request.authorizationCode!);
    expect(!wrongName.ok && wrongName.error.message).toMatch(/doesn't match the approved collector/);

    // Case and spacing are forgiven for the code and the name.
    const ok = handover(data, qr, "  siti   AMINAH ", request.authorizationCode!.toLowerCase().replace(/-/g, ""));
    if (!ok.ok) throw new Error(ok.error.message);
    const used = ok.value.data.proxyRequests.find((r) => r.id === request.id)!;
    expect(used).toMatchObject({ status: "used", collectionId: ok.value.record.id });
    expect(ok.value.record).toMatchObject({ identityMethod: "authorized_proxy", proxyName: "Siti Aminah" });
    expect(ok.value.data.parcels.find((p) => p.id === "p-001")!.status).toBe("collected");

    // Same QR, same code: never twice.
    expect(handover(ok.value.data, qr, "Siti Aminah", request.authorizationCode!).ok).toBe(false);
  });

  it("is refused without a permission, after expiry, or after cancellation", () => {
    const { data, qr } = readyParcel();
    const none = handover(data, qr, "Anyone", "UM-ANY-CODE");
    expect(!none.ok && none.error.message).toMatch(/no approved, unexpired collection permission/);

    const a = approved();
    clock = new Date(Date.parse(a.request.expiresAt) + 1000);
    expect(engine.effectiveProxyStatus(a.request, clock)).toBe("expired");
    const expired = handover(a.data, a.qr, a.request.proxyName, a.request.authorizationCode!);
    expect(expired.ok).toBe(false);

    const b = approved();
    const c = engine.cancelProxyRequest(b.data, b.request.id, "stu-aina", ctx("stu-aina"));
    if (!c.ok) throw new Error();
    expect(handover(c.value.data, b.qr, b.request.proxyName, b.request.authorizationCode!).ok).toBe(false);
  });

  it("a student's own collection with ID still works while a proxy permission exists", () => {
    const { data, qr } = approved();
    const r = engine.confirmHandover(data, { code: qr, identityConfirmed: true, identityMethod: "student_id_card" }, ctx());
    expect(r.ok).toBe(true);
  });
});
