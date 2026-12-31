// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as engine from "@/lib/domain/engine";
import { ANGSANA, createSeedData, DEMO_STAFF_ID } from "@/lib/demo/seed";
import { availabilityOf, occupancyByLocation, recommendShelves } from "@/lib/domain/shelf";
import { createStorageLocation, storageInventory, updateStorageLocation } from "@/lib/domain/storage-admin";
import { authorizeReturn, completeReturn, requestReturnReview } from "@/lib/domain/unclaimed";
import { DEFAULT_POLICY } from "@/lib/domain/policy";
import type { DemoData, Parcel } from "@/lib/types";

const NOW = new Date("2026-10-12T02:00:00Z");
let n = 0; // shared across calls so every generated id is unique
function ctx(actorId = DEMO_STAFF_ID, at = NOW) {
  return { now: () => at, id: (p: string) => `${p}-s${++n}`, code: () => `UM-STOR-${String(++n).padStart(4, "0")}`, actorId, can: () => false } as engine.EngineContext;
}
function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
const base = () => createSeedData(NOW);
const shelf = (data: DemoData, capacity = 5, rack = "Z", level = 2) => unwrap(createStorageLocation(data, { centreId: ANGSANA, kind: "shared_shelf", rack, level, size: "L", capacity }, ctx("admin")));
function newParcel(data: DemoData, tracking: string): { data: DemoData; parcel: Parcel } {
  return unwrap(engine.registerParcel(data, { trackingNumber: tracking, courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: ANGSANA }, ctx()));
}
const used = (data: DemoData, id: string) => availabilityOf(data.locations.find((l) => l.id === id)!, occupancyByLocation(data.parcels)).used;

describe("existing locations stay individual slots", () => {
  it("defaults every seed location to an exclusive slot", () => {
    const data = base();
    expect(data.locations.every((l) => l.kind === undefined)).toBe(true);
    const occupied = data.locations.find((l) => l.parcelId && l.collectionCentreId === ANGSANA)!;
    const { data: d, parcel } = newParcel(data, "SLOTDUP0001");
    expect(engine.assignStorage(d, parcel.id, occupied.id, ctx())).toMatchObject({ ok: false, error: { code: "LOCATION_UNAVAILABLE" } });
    expect(availabilityOf(occupied, occupancyByLocation(d.parcels))).toMatchObject({ used: 1, capacity: 1, full: true });
  });
});

describe("shared shelves", () => {
  it("are created only with a valid capacity and unique place", () => {
    const data = base();
    expect(createStorageLocation(data, { centreId: ANGSANA, kind: "shared_shelf", rack: "Z", level: 2, size: "L" }, ctx()).ok).toBe(false);
    for (const capacity of [0, -1, 2.5, 1000]) expect(createStorageLocation(data, { centreId: ANGSANA, kind: "shared_shelf", rack: "Z", level: 2, size: "L", capacity }, ctx()).ok).toBe(false);
    const { data: d, location } = shelf(data);
    expect(location).toMatchObject({ kind: "shared_shelf", capacity: 5, parcelId: null, slot: 0 });
    expect(createStorageLocation(d, { centreId: ANGSANA, kind: "shared_shelf", rack: "Z", level: 2, size: "L", capacity: 3 }, ctx()).ok).toBe(false);
    expect(d.audit[0].action).toBe("storage.created");
  });

  it("accept parcels up to capacity, refuse the next, and free one place per handover", () => {
    const created = shelf(base(), 5);
    let data = created.data;
    const location = created.location;
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = newParcel(data, `SHARED00${i}0`);
      data = r.data;
      ids.push(r.parcel.id);
    }
    for (const id of ids.slice(0, 5)) data = unwrap(engine.assignStorage(data, id, location.id, ctx())).data;
    expect(used(data, location.id)).toBe(5);
    expect(engine.assignStorage(data, ids[5], location.id, ctx())).toMatchObject({ ok: false, error: { code: "LOCATION_UNAVAILABLE", message: expect.stringMatching(/full \(5 of 5/) } });
    // The shelf never claims a single occupant.
    expect(data.locations.find((l) => l.id === location.id)!.parcelId).toBeNull();

    // Ready + handover of one parcel releases exactly one place.
    const c = ctx();
    data = unwrap(engine.startProcessing(data, ids[0], c)).data;
    const ready = unwrap(engine.markReady(data, ids[0], { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true }, c));
    data = ready.data;
    const done = unwrap(engine.confirmHandover(data, { code: ready.credential.code, identityConfirmed: true, identityMethod: "student_id_card" }, c));
    data = done.data;
    expect(done.record.storageLocationLabel).toMatch(/Shared shelf/);
    expect(used(data, location.id)).toBe(4);
    expect(engine.confirmHandover(data, { code: ready.credential.code, identityConfirmed: true, identityMethod: "student_id_card" }, c)).toMatchObject({ ok: false, error: { code: "ALREADY_COLLECTED" } });
    expect(used(data, location.id)).toBe(4);
    data = unwrap(engine.assignStorage(data, ids[5], location.id, ctx())).data;
    expect(used(data, location.id)).toBe(5);
  });

  it("moves atomically between kinds and keeps the parcel in place when the target is full", () => {
    const created = shelf(base(), 1, "Y");
    let data = created.data;
    const small = created.location;
    let a = newParcel(data, "MOVE000001");
    data = a.data;
    const b = newParcel(data, "MOVE000002");
    data = b.data;
    const slot = data.locations.find((l) => l.collectionCentreId === ANGSANA && !l.parcelId && l.size === "S")!;
    data = unwrap(engine.assignStorage(data, a.parcel.id, slot.id, ctx())).data;
    data = unwrap(engine.assignStorage(data, b.parcel.id, small.id, ctx())).data;
    // Target full: nothing changes.
    expect(engine.assignStorage(data, a.parcel.id, small.id, ctx()).ok).toBe(false);
    expect(data.parcels.find((p) => p.id === a.parcel.id)!.storageLocationId).toBe(slot.id);
    // Make room, then move: the slot is released and the shelf acquired in one change.
    data = unwrap(updateStorageLocation(data, small.id, { capacity: 2 }, ctx("admin"))).data;
    const moved = unwrap(engine.assignStorage(data, a.parcel.id, small.id, ctx())).data;
    expect(moved.locations.find((l) => l.id === slot.id)!.parcelId).toBeNull();
    expect(used(moved, small.id)).toBe(2);
    expect(moved.audit[0].detail).toMatch(/^Moved from Rack .* Slot .* to Rack Y .* Shared shelf/);
    void (a = { ...a });
  });

  it("keep allocations on hold and release them only after an authorised return", () => {
    const { data: d0, location } = shelf(base(), 2, "X");
    const held = newParcel(d0, "HOLDRET001");
    const parcel = held.parcel;
    let data = held.data;
    data = unwrap(engine.assignStorage(data, parcel.id, location.id, ctx())).data;
    data = unwrap(engine.placeOnHold(data, parcel.id, "missing_on_shelf", undefined, ctx())).data;
    expect(used(data, location.id)).toBe(1);
    data = { ...data, policies: [{ id: "pol", centreId: ANGSANA, version: 1, effectiveFrom: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z", createdBy: "x", changeNote: "test", policy: { ...DEFAULT_POLICY, returnToSender: { enabled: true, approvalReference: "SYN-REF" } } }] };
    data = { ...data, parcels: data.parcels.map((p) => (p.id === parcel.id ? { ...p, holdReason: "unmatched_recipient" as const } : p)) };
    const review = unwrap(requestReturnReview(data, parcel.id, "Synthetic unmatched parcel", ctx()));
    const auth = unwrap(authorizeReturn(review.data, review.returnCase.id, "", ctx("staff-supervisor")));
    expect(used(auth.data, location.id)).toBe(1);
    const returned = unwrap(completeReturn(auth.data, review.returnCase.id, "RTS-SYN", ctx()));
    expect(used(returned.data, location.id)).toBe(0);
  });

  it("refuse new parcels when disabled but keep existing ones, and guard capacity reductions", () => {
    const created = shelf(base(), 3, "W");
    let data = created.data;
    const location = created.location;
    const p1 = newParcel(data, "DISABLE001");
    data = unwrap(engine.assignStorage(p1.data, p1.parcel.id, location.id, ctx())).data;
    const p2 = newParcel(data, "DISABLE002");
    data = unwrap(engine.assignStorage(p2.data, p2.parcel.id, location.id, ctx())).data;
    data = unwrap(updateStorageLocation(data, location.id, { disabled: true }, ctx("admin"))).data;
    const p3 = newParcel(data, "DISABLE003");
    expect(engine.assignStorage(p3.data, p3.parcel.id, location.id, ctx())).toMatchObject({ ok: false, error: { message: expect.stringMatching(/isn't taking new parcels/) } });
    expect(used(p3.data, location.id)).toBe(2);
    expect(updateStorageLocation(data, location.id, { capacity: 1 }, ctx("admin"))).toMatchObject({ ok: false, error: { code: "LOCATION_UNAVAILABLE" } });
    expect(updateStorageLocation(data, location.id, { capacity: 0 }, ctx("admin")).ok).toBe(false);
    const slot = data.locations.find((l) => l.collectionCentreId === ANGSANA && !l.kind)!;
    expect(updateStorageLocation(data, slot.id, { capacity: 3 }, ctx("admin"))).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    const enabled = unwrap(updateStorageLocation(data, location.id, { disabled: false, label: "Front shelf" }, ctx("admin")));
    expect(enabled.location).toMatchObject({ label: "Front shelf" });
    expect(enabled.location.disabled).toBeUndefined();
    expect(enabled.data.audit[0]).toMatchObject({ action: "storage.updated" });
  });
});

describe("recommendations and inventory", () => {
  it("recommends shared shelves by remaining capacity and never full or disabled places", () => {
    const created = shelf(base(), 2, "V");
    let data = created.data;
    const location = created.location;
    // Disable every individual slot so only the shelf can be recommended.
    data = { ...data, locations: data.locations.map((l) => (l.kind ? l : { ...l, disabled: true })) };
    const occ = () => occupancyByLocation(data.parcels);
    const recs = () => recommendShelves({ centreId: ANGSANA, parcelSize: "S", locations: data.locations, occupancy: occ() });
    expect(recs().map((r) => r.location.id)).toEqual([location.id]);
    expect(recs()[0].reasons).toEqual(expect.arrayContaining(["Shared shelf has space", "Shared shelf: 0 of 2 used"]));
    for (const t of ["RECSHELF01", "RECSHELF02"]) {
      const r = newParcel(data, t);
      data = unwrap(engine.assignStorage(r.data, r.parcel.id, location.id, ctx())).data;
    }
    expect(recs()).toEqual([]);
  });

  it("reports live occupancy and the parcels in each place, scoped to the requested centres", () => {
    const { data: d0, location } = shelf(base(), 4, "U");
    const r = newParcel(d0, "INVENT0001");
    const data = unwrap(engine.assignStorage(r.data, r.parcel.id, location.id, ctx())).data;
    const inv = storageInventory(data, [ANGSANA]);
    const row = inv.find((l) => l.id === location.id)!;
    expect(row).toMatchObject({ kind: "shared_shelf", code: "U-02", availability: { used: 1, capacity: 4, remaining: 3 }, parcels: [expect.objectContaining({ trackingNumber: "INVENT0001" })] });
    expect(inv.every((l) => l.collectionCentreId === ANGSANA)).toBe(true);
    expect(storageInventory(data, ["centre-overflow"]).some((l) => l.id === location.id)).toBe(false);
  });
});
