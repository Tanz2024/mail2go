import { describe, expect, it } from "vitest";
import * as engine from "@/lib/domain/engine";
import { recommendShelves } from "@/lib/domain/shelf";
import { canTransition } from "@/lib/domain/lifecycle";
import { ANGSANA, locationId } from "@/lib/demo/seed";
import { searchStudents } from "@/lib/services/mock";
import type { DemoData } from "@/lib/types";
import { ALL_CHECKS, seed, testCtx } from "./helpers";

function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`Expected ok, got: ${r.error.message}`);
  return r.value;
}

const baseInput = {
  trackingNumber: "NEW123456789",
  courier: "Pos Laju" as const,
  size: "S" as const,
  studentId: "stu-aina",
  labelName: "Aina Sofea",
  collectionCentreId: ANGSANA,
};

describe("parcel registration", () => {
  it("registers a parcel as received and notifies the student without an email", () => {
    const ctx = testCtx();
    const { data, parcel } = unwrap(engine.registerParcel(seed(), baseInput, ctx));
    expect(parcel.status).toBe("received");
    expect(data.parcels[0].trackingNumber).toBe("NEW123456789");
    const n = data.notifications.find((x) => x.parcelId === parcel.id)!;
    expect(n.kind).toBe("received");
    expect(n.email).toBeUndefined();
    expect(data.audit[0].action).toBe("parcel.registered");
  });

  it("normalises tracking numbers", () => {
    const { parcel } = unwrap(engine.registerParcel(seed(), { ...baseInput, trackingNumber: " new-1234 5678 " }, testCtx()));
    expect(parcel.trackingNumber).toBe("NEW12345678");
  });

  it("normalises scanner CR/LF suffixes before duplicate checks", () => {
    const { parcel } = unwrap(engine.registerParcel(seed(), { ...baseInput, trackingNumber: "scan-1234\r\n" }, testCtx()));
    expect(parcel.trackingNumber).toBe("SCAN1234");
  });

  it("prevents duplicate registration, regardless of case or spacing", () => {
    const r = engine.registerParcel(seed(), { ...baseInput, trackingNumber: "my 123456789" }, testCtx());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("DUPLICATE_TRACKING");
  });

  it("rejects unknown students", () => {
    const r = engine.registerParcel(seed(), { ...baseInput, studentId: "stu-nobody" }, testCtx());
    expect(!r.ok && r.error.code).toBe("UNKNOWN_STUDENT");
  });

  it("allows unmatched deliveries and blocks processing until matched", () => {
    const ctx = testCtx();
    const { data, parcel } = unwrap(engine.registerParcel(seed(), { ...baseInput, studentId: null, labelName: "J. Doe" }, ctx));
    const blocked = engine.startProcessing(data, parcel.id, ctx);
    expect(!blocked.ok && blocked.error.code).toBe("UNKNOWN_STUDENT");
    const matched = unwrap(engine.assignRecipient(data, parcel.id, "stu-arif", ctx)).data;
    expect(matched.parcels.find((p) => p.id === parcel.id)!.studentId).toBe("stu-arif");
    expect(engine.startProcessing(matched, parcel.id, ctx).ok).toBe(true);
  });

  it("validates input with helpful messages", () => {
    const r = engine.registerParcel(seed(), { ...baseInput, trackingNumber: "abc" }, testCtx());
    expect(!r.ok && r.error.code).toBe("VALIDATION");
  });
});

describe("student matching", () => {
  it("suggests students by name, preferred name and student ID", () => {
    const d = seed();
    expect(searchStudents(d.students, "aina")[0].id).toBe("stu-aina");
    expect(searchStudents(d.students, "2022123")[0].id).toBe("stu-haziq");
    expect(searchStudents(d.students, "lim")[0].id).toBe("stu-daniel");
    expect(searchStudents(d.students, "a")).toEqual([]);
  });
});

describe("shelf assignment & occupancy", () => {
  it("assigns a free shelf and marks it occupied, freeing the previous one", () => {
    const ctx = testCtx();
    let { data, parcel } = unwrap(engine.registerParcel(seed(), baseInput, ctx));
    const first = locationId(ANGSANA, "C", 4, 9);
    const second = locationId(ANGSANA, "C", 4, 10);
    data = unwrap(engine.assignStorage(data, parcel.id, first, ctx)).data;
    expect(data.locations.find((l) => l.id === first)!.parcelId).toBe(parcel.id);
    data = unwrap(engine.assignStorage(data, parcel.id, second, ctx)).data;
    expect(data.locations.find((l) => l.id === first)!.parcelId).toBeNull();
    expect(data.locations.find((l) => l.id === second)!.parcelId).toBe(parcel.id);
    parcel = data.parcels.find((p) => p.id === parcel.id)!;
    expect(parcel.storageLocationId).toBe(second);
  });

  it("refuses occupied slots and slots that are too small", () => {
    const ctx = testCtx();
    const { data, parcel } = unwrap(engine.registerParcel(seed(), { ...baseInput, size: "L" }, ctx));
    const occupied = engine.assignStorage(data, parcel.id, locationId(ANGSANA, "B", 4, 12), ctx);
    expect(!occupied.ok && occupied.error.code).toBe("LOCATION_UNAVAILABLE");
    const small = engine.assignStorage(data, parcel.id, locationId(ANGSANA, "C", 4, 11), ctx);
    expect(!small.ok && small.error.message).toMatch(/too small/);
  });

  it("registers directly onto a chosen shelf", () => {
    const loc = locationId(ANGSANA, "A", 4, 1);
    const { data, parcel } = unwrap(engine.registerParcel(seed(), { ...baseInput, storageLocationId: loc }, testCtx()));
    expect(parcel.storageLocationId).toBe(loc);
    expect(data.locations.find((l) => l.id === loc)!.parcelId).toBe(parcel.id);
  });
});

describe("smart shelf recommendation", () => {
  it("recommends only free, fitting slots with explanations", () => {
    const d = seed();
    const recs = recommendShelves({ centreId: ANGSANA, parcelSize: "M", locations: d.locations });
    expect(recs).toHaveLength(3);
    for (const r of recs) {
      expect(r.location.parcelId).toBeNull();
      expect(["M", "L"]).toContain(r.location.size);
      expect(r.reasons[0]).toBe("Slot is free");
    }
    expect(recs[0].location.size).toBe("M"); // exact fit preferred
  });

  it("prefers the rack holding the student's other waiting parcel", () => {
    const d = seed();
    const recs = recommendShelves({
      centreId: ANGSANA,
      parcelSize: "S",
      locations: d.locations,
      studentLocationIds: [locationId(ANGSANA, "B", 4, 12)],
    });
    expect(recs[0].location.rack).toBe("B");
    expect(recs[0].reasons.join(" ")).toMatch(/Same rack/);
  });

  it("is deterministic", () => {
    const d = seed();
    const a = recommendShelves({ centreId: ANGSANA, parcelSize: "S", locations: d.locations });
    const b = recommendShelves({ centreId: ANGSANA, parcelSize: "S", locations: d.locations });
    expect(a.map((r) => r.location.id)).toEqual(b.map((r) => r.location.id));
  });
});

describe("verified readiness", () => {
  it("cannot mark ready without all confirmations", () => {
    const d = seed();
    for (const missing of ["studentConfirmed", "locationConfirmed", "physicallyPresent"] as const) {
      const r = engine.markReady(d, "p-001", { ...ALL_CHECKS, [missing]: false }, testCtx());
      expect(!r.ok && r.error.code).toBe("READINESS_INCOMPLETE");
    }
  });

  it("cannot mark ready without a shelf", () => {
    const ctx = testCtx();
    let d: DemoData = unwrap(engine.startProcessing(seed(), "p-003", ctx)).data;
    const r = engine.markReady(d, "p-003", ALL_CHECKS, ctx);
    expect(!r.ok && r.error.message).toMatch(/storage location/);
    d = unwrap(engine.assignStorage(d, "p-003", locationId(ANGSANA, "C", 3, 3), ctx)).data;
    expect(engine.markReady(d, "p-003", ALL_CHECKS, ctx).ok).toBe(true);
  });

  it("cannot skip from received straight to ready", () => {
    const r = engine.markReady(seed(), "p-003", ALL_CHECKS, testCtx());
    expect(r.ok).toBe(false);
    expect(canTransition("received", "ready")).toBe(false);
    expect(canTransition("collected", "processing")).toBe(false);
  });

  it("generates a ready notification with a simulated email and a credential", () => {
    const { data, credential } = unwrap(engine.markReady(seed(), "p-001", ALL_CHECKS, testCtx()));
    expect(data.parcels.find((p) => p.id === "p-001")!.status).toBe("ready");
    expect(credential.code).toBe("UM-TEST-0001");
    const n = data.notifications[0];
    expect(n.kind).toBe("ready");
    expect(n.email?.to).toMatch(/2023456789@/);
    expect(n.email?.subject).toMatch(/ready for collection/);
    // Only readiness confirmation generates the collection-ready email.
    const nonReadyEmails = data.notifications.filter((x) => x.email && x.kind !== "ready" && x.kind !== "reminder");
    expect(nonReadyEmails).toHaveLength(0);
  });
});

describe("pickup", () => {
  it("has no usable credential before readiness", () => {
    const d = seed();
    expect(d.credentials.find((c) => c.parcelId === "p-001")).toBeUndefined();
  });

  it("verifies, requires identity confirmation, and completes handover", () => {
    const ctx = testCtx();
    const ready = unwrap(engine.markReady(seed(), "p-001", ALL_CHECKS, ctx));
    let data = ready.data;
    const credential = ready.credential;
    const v = unwrap(engine.verifyPickup(data, `UNIMAIL-DEMO-PICKUP:${credential.code}`));
    expect(v.location?.rack).toBe("B");
    // Scanning alone does not collect.
    expect(data.parcels.find((p) => p.id === "p-001")!.status).toBe("ready");

    const noId = engine.confirmHandover(data, { code: credential.code, identityConfirmed: false, identityMethod: "student_id_card" }, ctx);
    expect(noId.ok).toBe(false);

    const res = unwrap(engine.confirmHandover(data, { code: credential.code, identityConfirmed: true, identityMethod: "student_id_card" }, ctx));
    data = res.data;
    const p = data.parcels.find((x) => x.id === "p-001")!;
    expect(p.status).toBe("collected");
    expect(p.storageLocationId).toBeNull();
    expect(data.locations.find((l) => l.id === locationId(ANGSANA, "B", 4, 12))!.parcelId).toBeNull();
    expect(res.record.storageLocationLabel).toBe("Rack B · Level 04 · Slot 12");
  });

  it("rejects duplicate pickup of the same credential", () => {
    const ctx = testCtx();
    const { data, credential } = unwrap(engine.markReady(seed(), "p-001", ALL_CHECKS, ctx));
    const after = unwrap(engine.confirmHandover(data, { code: credential.code, identityConfirmed: true, identityMethod: "student_id_card" }, ctx)).data;
    const again = engine.verifyPickup(after, credential.code);
    expect(!again.ok && again.error.message).toBe("This parcel has already been collected.");
    const again2 = engine.confirmHandover(after, { code: credential.code, identityConfirmed: true, identityMethod: "student_id_card" }, ctx);
    expect(!again2.ok && again2.error.code).toBe("ALREADY_COLLECTED");
  });

  it("accepts codes without dashes and rejects unknown codes", () => {
    const d = seed();
    expect(engine.verifyPickup(d, "umh4zq9rmt").ok).toBe(true);
    const r = engine.verifyPickup(d, "UM-NOPE-NOPE");
    expect(!r.ok && r.error.code).toBe("CREDENTIAL_UNKNOWN");
  });

  it("trims scanner CR/LF suffixes from pickup credentials", () => {
    expect(engine.verifyPickup(seed(), "UM-H4ZQ-9RMT\r\n").ok).toBe(true);
  });

  it("requires a name for authorised proxy pickup", () => {
    const r = engine.confirmHandover(seed(), { code: "UM-H4ZQ-9RMT", identityConfirmed: true, identityMethod: "authorized_proxy" }, testCtx());
    expect(r.ok).toBe(false);
  });

  it("revokes the QR when a ready parcel is placed on hold", () => {
    const ctx = testCtx();
    const d = unwrap(engine.placeOnHold(seed(), "p-004", "missing_on_shelf", undefined, ctx)).data;
    const r = engine.verifyPickup(d, "UM-H4ZQ-9RMT");
    expect(!r.ok && r.error.code).toBe("CREDENTIAL_REVOKED");
  });
});
