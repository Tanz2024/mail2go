import { createSeedData } from "@/lib/demo/seed";
import { HISTORY_MAX_PAGE_SIZE, pageActivity, pageCollections } from "@/lib/domain/history";
import type { DemoData } from "@/lib/types";

const data = (): DemoData => createSeedData(new Date("2026-03-01T08:00:00Z"));

function withManyCollections(n: number) {
  const d = data();
  const parcel = d.parcels.find((p) => p.collectionCentreId === "centre-angsana")!;
  for (let i = 0; i < n; i++) {
    d.collections.push({ id: `col-x${i}`, parcelId: parcel.id, credentialId: "c", studentId: parcel.studentId!, staffId: "staff-rahman", identityMethod: i % 2 ? "authorized_proxy" : "student_id_card", proxyName: i % 2 ? "Friend" : undefined, collectedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), storageLocationLabel: "A-01-01" });
  }
  return d;
}

describe("pageCollections", () => {
  it("pages newest first with exact totals", () => {
    const p1 = pageCollections(withManyCollections(60), "centre-angsana", { page: 1 });
    expect(p1.pageSize).toBe(25);
    expect(p1.items).toHaveLength(25);
    expect(p1.pageCount).toBe(Math.ceil(p1.total / 25));
    const times = p1.items.map((r) => r.record.collectedAt);
    expect([...times].sort().reverse()).toEqual(times);
    const last = pageCollections(withManyCollections(60), "centre-angsana", { page: p1.pageCount });
    expect(last.items.length).toBe(p1.total - (p1.pageCount - 1) * 25);
  });

  it("filters before paging, clamps out-of-range pages and caps page size", () => {
    const d = withManyCollections(60);
    const proxies = pageCollections(d, "centre-angsana", { method: "authorized_proxy", pageSize: 100 });
    expect(proxies.items.every((r) => r.record.identityMethod === "authorized_proxy")).toBe(true);
    expect(pageCollections(d, "centre-angsana", { page: 999 }).page).toBe(pageCollections(d, "centre-angsana", { page: 999 }).pageCount);
    expect(pageCollections(d, "centre-angsana", { pageSize: 10_000 }).pageSize).toBe(HISTORY_MAX_PAGE_SIZE);
    expect(pageCollections(d, "centre-angsana", { q: "zzzz-no-match" }).total).toBe(0);
  });

  it("never returns another centre's handovers", () => {
    const d = data();
    const other = d.parcels.find((p) => p.collectionCentreId !== "centre-angsana")!;
    d.collections.push({ id: "col-other", parcelId: other.id, credentialId: "c", studentId: other.studentId ?? "stu-aina", staffId: "staff-x", identityMethod: "student_id_card", collectedAt: new Date().toISOString(), storageLocationLabel: "M-01-01" });
    const rows = pageCollections(d, "centre-angsana", { pageSize: 100 }).items;
    expect(rows.some((r) => r.record.id === "col-other")).toBe(false);
  });
});

describe("pageActivity", () => {
  it("is centre-scoped and filterable by action and tracking number", () => {
    const d = data();
    const angsanaParcels = new Set(d.parcels.filter((p) => p.collectionCentreId === "centre-angsana").map((p) => p.id));
    const all = pageActivity(d, "centre-angsana", { pageSize: 100 });
    expect(all.items.every((r) => !r.event.parcelId || angsanaParcels.has(r.event.parcelId))).toBe(true);
    const registered = pageActivity(d, "centre-angsana", { action: "parcel.registered", pageSize: 100 });
    expect(registered.items.every((r) => r.event.action === "parcel.registered")).toBe(true);
    const some = all.items.find((r) => r.trackingNumber)!;
    const byTracking = pageActivity(d, "centre-angsana", { q: some.trackingNumber!.toLowerCase() });
    expect(byTracking.items.every((r) => r.trackingNumber === some.trackingNumber)).toBe(true);
  });
});
