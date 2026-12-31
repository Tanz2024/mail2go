"use client";

import { create } from "zustand";
import { fetchSnapshot, fetchSyncVersion, getSession, reportSignedOut, SESSION_STORAGE_KEY, type Scoped } from "./api-client";
import { useDemoStore } from "@/lib/demo/store";

/**
 * The single refresh loop for API-backed routes (/student, /staff).
 *
 * - polls on an interval only while the tab is visible and online
 * - refreshes immediately on tab return and on reconnect
 * - never runs two requests at once (in-flight requests are shared)
 * - tabs share fresh snapshots over BroadcastChannel, so several open tabs
 *   don't each hit the server
 * - identical snapshots are not re-applied, so nothing re-renders needlessly
 */

export type SyncStatus = "idle" | "refreshing" | "error";

interface SyncState {
  status: SyncStatus;
  /** Time of the last snapshot successfully returned by the server. */
  lastUpdatedAt: number | null;
  /** Message from the last failed refresh. */
  error: string | null;
}

export const useLiveSync = create<SyncState>(() => ({ status: "idle", lastUpdatedAt: null, error: null }));

const CHANNEL = "unimail-live-sync";
/** Returning to a tab whose data is fresher than this (e.g. another tab just refreshed) doesn't refetch. */
const FRESH_MS = 10_000;
/**
 * A tab that receives fresh data from another tab waits this much longer than
 * the tab that fetched it. Otherwise every tab resets to the same due time and
 * they all poll together on the next cycle; with the offset, the fetching tab
 * stays ahead, polls alone and keeps the others' countdowns reset.
 */
const PEER_DEFER_MS = 5_000;
/** Small random spread on self-scheduled polls once other tabs exist (always below PEER_DEFER_MS), so tabs that fetched at the same moment drift apart. */
const JITTER_MS = 3_000;
/** Where the API offers a change marker, it is checked this often and the full snapshot is fetched only on change. */
const VERSION_POLL_MS = 5_000;
let lastPeerAt = 0;

/** One channel per tab, created on first use so even the first snapshot of a new tab reaches the others. */
function getChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(CHANNEL);
  return channel;
}
let inflight: Promise<boolean> | null = null;
let lastJson = "";
let channel: BroadcastChannel | null = null;
let onFresh: ((fromPeer: boolean) => void) | null = null;

function commit(scoped: Scoped, at: number, fromPeer = false) {
  const json = JSON.stringify(scoped.snapshot);
  if (json !== lastJson) {
    lastJson = json;
    useDemoStore.getState().setRemote(scoped.snapshot, scoped.viewer);
  }
  useLiveSync.setState({ status: "idle", lastUpdatedAt: at, error: null });
  onFresh?.(fromPeer);
}

/** Records a snapshot loaded elsewhere (initial load, mutations) as fresh. */
export function markFresh(scoped: Scoped) {
  const at = Date.now();
  commit(scoped, at);
  // Other tabs treat it like a poll result, so a page load or mutation in one tab also resets theirs.
  getChannel()?.postMessage({ at, scoped });
}

/** Fetches the caller's snapshot now. Concurrent callers share one request. */
export function refreshNow(): Promise<boolean> {
  if (inflight) return inflight;
  if (!getSession()) return Promise.resolve(false);
  useLiveSync.setState({ status: "refreshing" });
  inflight = fetchSnapshot()
    .then((scoped) => {
      const at = Date.now();
      commit(scoped, at);
      getChannel()?.postMessage({ at, scoped });
      return true;
    })
    .catch((e: unknown) => {
      // Existing data stays on screen; auth failures are handled by onAuthFailure.
      useLiveSync.setState({ status: "error", error: e instanceof Error ? e.message : "Something went wrong." });
      return false;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Starts the loop. Returns a stop function (call on unmount / sign-out). */
export function startLiveSync(intervalMs = 30_000): () => void {
  let timer: number | undefined;
  // null until the first check; false once the API has shown it has no change marker.
  let versioned: boolean | null = null;
  let lastVersion: string | null = null;
  let lastFullAt = 0;
  const active = () => document.visibilityState === "visible" && navigator.onLine !== false;

  const schedule = (fromPeer = false) => {
    window.clearTimeout(timer);
    const base = versioned === false ? intervalMs : VERSION_POLL_MS;
    if (active()) timer = window.setTimeout(tick, base + (fromPeer ? PEER_DEFER_MS : lastPeerAt ? Math.random() * JITTER_MS : 0));
  };
  /** True when the full snapshot is needed: the marker changed, is unavailable, or the regular interval has passed. */
  const changed = async () => {
    if (versioned === false) return true;
    try {
      const version = await fetchSyncVersion();
      if (version === null) { versioned = false; return true; }
      versioned = true;
      const same = version === lastVersion;
      lastVersion = version;
      return !same || Date.now() - lastFullAt >= intervalMs;
    } catch {
      return true; // let the snapshot request surface the error / auth failure
    }
  };
  const tick = async () => {
    // Another tab already found the session gone: don't keep showing this account's data.
    if (!getSession()) return reportSignedOut();
    // Another tab refreshed moments ago: its data is already here.
    if (Date.now() - lastPeerAt < PEER_DEFER_MS) return schedule(true);
    if (active() && (await changed()) && (await refreshNow())) lastFullAt = Date.now();
    schedule();
  };
  // Any fresh data (ours, another tab's, a mutation) restarts the countdown.
  onFresh = (fromPeer) => schedule(fromPeer);

  const onVisibility = () => {
    if (document.visibilityState !== "visible") return window.clearTimeout(timer);
    const last = useLiveSync.getState().lastUpdatedAt;
    if (last && Date.now() - last < FRESH_MS) schedule();
    else void tick();
  };
  const onOnline = () => void tick();
  // Signed out (or the session dropped) in another tab: end this tab's view at once.
  const onStorage = (e: StorageEvent) => {
    if ((e.key === SESSION_STORAGE_KEY || e.key === null) && !getSession()) reportSignedOut();
  };
  const onOffline = () => {
    window.clearTimeout(timer);
    useLiveSync.setState({ status: "error" });
  };

  const ch = getChannel();
  if (ch) {
    ch.onmessage = (e: MessageEvent<{ at: number; scoped: Scoped }>) => {
      const mine = getSession()?.viewer;
      // Only accept data for the same signed-in user.
      if (mine && e.data?.scoped?.viewer?.subjectId === mine.subjectId && e.data.scoped.viewer.role === mine.role) {
        lastPeerAt = Date.now();
        commit(e.data.scoped, e.data.at, true);
      }
    };
  }
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  window.addEventListener("storage", onStorage);
  schedule();

  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("offline", onOffline);
    channel?.close();
    channel = null;
    onFresh = null;
    lastJson = "";
    lastPeerAt = 0;
    useLiveSync.setState({ status: "idle", lastUpdatedAt: null, error: null });
  };
}
