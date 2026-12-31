import { beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEY, hydrateDemoStore, setEngineContextFactory, useDemoStore } from "@/lib/demo/store";
import { DEMO_DATA_VERSION, createSeedData } from "@/lib/demo/seed";
import { services } from "@/lib/services";
import { ALL_CHECKS, NOW, testCtx } from "./helpers";
import { STAFF_NAV } from "@/components/staff/staff-nav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/demo/student",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  setEngineContextFactory(testCtx);
  useDemoStore.setState({ data: createSeedData(NOW), role: "student", hydrated: true });
});

describe("central demo store", () => {
  it("runs the full Scenario A→D lifecycle through the services layer", async () => {
    const before = await services.parcels.getById("p-001");
    expect(before?.status).toBe("processing");
    expect(await services.pickup.credentialForParcel("p-001")).toBeNull();

    const ready = await services.parcels.markReady("p-001", ALL_CHECKS);
    expect(ready.ok).toBe(true);
    const code = ready.ok ? ready.value.credential.code : "";
    const notes = await services.notifications.listForStudent("stu-aina");
    expect(notes[0].kind).toBe("ready");

    const verified = await services.pickup.verify(code);
    expect(verified.ok).toBe(true);
    const done = await services.pickup.confirmHandover({ code, identityConfirmed: true, identityMethod: "student_id_card" });
    expect(done.ok).toBe(true);
    expect((await services.parcels.getById("p-001"))?.status).toBe("collected");

    const again = await services.pickup.verify(code);
    expect(!again.ok && again.error.message).toBe("This parcel has already been collected.");
  });

  it("updates storage occupancy when registering onto a recommended shelf", async () => {
    const reg = await services.parcels.register({
      trackingNumber: "ZZ99887766",
      courier: "Ninja Van",
      size: "S",
      studentId: "stu-aina",
      labelName: "Aina",
      collectionCentreId: "centre-angsana",
    });
    if (!reg.ok) throw new Error(reg.error.message);
    const [rec] = await services.storage.recommend(reg.value.parcel.id);
    expect(rec.location.rack).toBe("B"); // same rack as Aina's other waiting parcel
    expect((await services.storage.assign(reg.value.parcel.id, rec.location.id)).ok).toBe(true);
    const locs = await services.storage.listLocations("centre-angsana");
    expect(locs.find((l) => l.id === rec.location.id)?.parcelId).toBe(reg.value.parcel.id);
  });

  it("resets the demo to the original records", async () => {
    await services.parcels.markReady("p-001", ALL_CHECKS);
    expect(useDemoStore.getState().data.parcels.find((p) => p.id === "p-001")?.status).toBe("ready");
    useDemoStore.getState().reset();
    expect(useDemoStore.getState().data.parcels.find((p) => p.id === "p-001")?.status).toBe("processing");
    expect(useDemoStore.getState().data.credentials.find((c) => c.parcelId === "p-001")).toBeUndefined();
  });

  it("persists to localStorage under one versioned key and rehydrates", async () => {
    await services.parcels.markReady("p-001", ALL_CHECKS);
    const saved = window.localStorage.getItem(STORAGE_KEY)!;
    const raw = JSON.parse(saved);
    expect(raw.version).toBe(DEMO_DATA_VERSION);
    expect(raw.state.data.parcels.find((p: { id: string }) => p.id === "p-001").status).toBe("ready");

    // Simulate a fresh page load: in-memory state is the seed, storage holds the saved session.
    useDemoStore.setState({ data: createSeedData(NOW) });
    window.localStorage.setItem(STORAGE_KEY, saved);
    await hydrateDemoStore();
    expect(useDemoStore.getState().data.parcels.find((p) => p.id === "p-001")?.status).toBe("ready");
  });

  it("discards persisted data from an older demo version", async () => {
    const stale = createSeedData(NOW);
    stale.version = DEMO_DATA_VERSION - 1;
    stale.parcels = [];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { data: stale, role: "staff" }, version: DEMO_DATA_VERSION }));
    await hydrateDemoStore();
    expect(useDemoStore.getState().data.parcels.length).toBeGreaterThan(0);
  });
});

describe("role-specific navigation", () => {
  it("staff navigation exposes operational tools only", () => {
    expect(STAFF_NAV.map((n) => n.href)).toEqual([
      "/staff",
      "/staff/register",
      "/staff/scan",
      "/staff/parcels",
      "/staff/collections",
      "/staff/activity",
      "/staff/import",
      "/staff/bulk-scan",
      "/staff/proxy-requests",
    ]);
    expect(STAFF_NAV.every((n) => n.href.startsWith("/staff"))).toBe(true);
  });
});
