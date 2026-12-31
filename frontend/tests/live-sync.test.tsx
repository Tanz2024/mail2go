import { act } from "@testing-library/react";
import { createSeedData } from "@/lib/demo/seed";
import { useDemoStore } from "@/lib/demo/store";
import type { Scoped } from "@/lib/services/api-client";

let signedIn = true;
const fetchSnapshot = vi.fn<() => Promise<Scoped>>();
/** null = the API has no change marker (SQLite runtime): plain interval polling. */
const fetchSyncVersion = vi.fn<() => Promise<string | null>>();
vi.mock("@/lib/services/api-client", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/api-client")>()),
  fetchSnapshot: () => fetchSnapshot(),
  fetchSyncVersion: () => fetchSyncVersion(),
  getSession: () => (signedIn ? { token: "t", viewer } : null),
}));

const viewer = { role: "student" as const, subjectId: "stu-aina", email: "a@x", name: "Aina", expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
const scoped = (status: "processing" | "ready" = "processing"): Scoped => {
  const snapshot = createSeedData(new Date("2026-01-01T00:00:00Z"));
  snapshot.parcels = snapshot.parcels.map((p) => (p.id === "p-001" ? { ...p, status } : p));
  return { viewer, snapshot };
};

const { refreshNow, startLiveSync, useLiveSync } = await import("@/lib/services/live-sync");

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  fetchSnapshot.mockReset();
  fetchSyncVersion.mockReset();
  fetchSyncVersion.mockResolvedValue(null);
  signedIn = true;
  setVisibility("visible");
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

describe("live sync", () => {
  it("a tab whose session vanished (another tab signed out) reports the sign-out instead of showing stale data", async () => {
    const { onAuthFailure } = await import("@/lib/services/api-client");
    const signedOut = vi.fn();
    const off = onAuthFailure(signedOut);
    fetchSnapshot.mockResolvedValue(scoped());
    stop = startLiveSync(30_000);
    signedIn = false;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(signedOut).toHaveBeenCalledWith("UNAUTHORIZED");
    signedOut.mockClear();
    window.dispatchEvent(new StorageEvent("storage", { key: "unimail-session", newValue: null }));
    expect(signedOut).toHaveBeenCalledTimes(1);
    off();
  });

  it("with a change marker, checks every 5 s and fetches the snapshot only when it changes", async () => {
    fetchSnapshot.mockResolvedValue(scoped());
    fetchSyncVersion.mockResolvedValue("v1");
    stop = startLiveSync(30_000);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);           // first marker seen
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);           // unchanged: no snapshot
    expect(fetchSyncVersion.mock.calls.length).toBeGreaterThanOrEqual(3);
    fetchSyncVersion.mockResolvedValue("v2");
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);           // changed: fetched within one check
  });

  it("shares one in-flight request between concurrent refreshes", async () => {
    fetchSnapshot.mockResolvedValue(scoped());
    await Promise.all([refreshNow(), refreshNow(), refreshNow()]);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
  });

  it("only sets the timestamp after a successful response, and keeps data on failure", async () => {
    fetchSnapshot.mockResolvedValueOnce(scoped("ready"));
    await refreshNow();
    const at = useLiveSync.getState().lastUpdatedAt;
    expect(at).not.toBeNull();
    expect(useDemoStore.getState().data.parcels.find((p) => p.id === "p-001")?.status).toBe("ready");

    fetchSnapshot.mockRejectedValueOnce(new Error("offline"));
    await refreshNow();
    expect(useLiveSync.getState()).toMatchObject({ status: "error", lastUpdatedAt: at });
    expect(useDemoStore.getState().data.parcels.find((p) => p.id === "p-001")?.status).toBe("ready");
  });

  it("does not re-render when the server returns identical data", async () => {
    stop = startLiveSync(30_000);
    fetchSnapshot.mockResolvedValue(scoped());
    await refreshNow();
    const listener = vi.fn();
    const off = useDemoStore.subscribe(listener);
    await refreshNow();
    off();
    expect(listener).not.toHaveBeenCalled();
  });

  it("polls on the interval while visible, stops while hidden, and refreshes on return", async () => {
    fetchSnapshot.mockResolvedValue(scoped());
    stop = startLiveSync(30_000);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    setVisibility("hidden");
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it("marks offline as an error and refreshes as soon as the network returns", async () => {
    fetchSnapshot.mockResolvedValue(scoped());
    stop = startLiveSync(30_000);
    window.dispatchEvent(new Event("offline"));
    expect(useLiveSync.getState().status).toBe("error");
    window.dispatchEvent(new Event("online"));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(useLiveSync.getState().status).toBe("idle");
  });

  it("stops polling after stop() (unmount / sign-out)", async () => {
    fetchSnapshot.mockResolvedValue(scoped());
    stop = startLiveSync(30_000);
    stop();
    stop = undefined;
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(fetchSnapshot).not.toHaveBeenCalled();
  });
});
