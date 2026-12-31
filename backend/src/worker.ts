import { runUnclaimedSweep } from "../../frontend/src/lib/domain/unclaimed";
import { config } from "./config";
import type { AlertEngine } from "./monitoring";
import { log } from "./security-log";
import type { Store } from "./store";

/**
 * Background jobs. Each run is idempotent (the sweep records a deterministic key
 * per reminder/escalation inside the same transaction as its effects), so
 * overlapping runs on several instances can't duplicate anything. Jobs only
 * identify and remind — they never change a parcel's status.
 */

export function sweepUnclaimed(store: Store) {
  try {
    const centres = store.read().centres.map((c) => c.id);
    const res = store.mutate("system", (d, ctx) => runUnclaimedSweep(d, centres, ctx));
    const detail = res.ok ? `${res.value.reminders} reminders, ${res.value.escalations} escalations` : res.error.message;
    store.institution.heartbeat("unclaimed-sweep", res.ok, detail);
    return res;
  } catch (e) {
    store.institution.heartbeat("unclaimed-sweep", false, e instanceof Error ? e.message : String(e));
    store.institution.recordEvent({ action: "workflow.error", detail: "Unclaimed sweep failed" });
    throw e;
  }
}

export function startWorkers(store: Store, alerts: AlertEngine) {
  const timers: ReturnType<typeof setInterval>[] = [];
  const every = (name: string, ms: number, job: () => Promise<unknown> | unknown) => {
    if (!ms) return;
    let running = false;
    const t = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await job();
      } catch (e) {
        log("error", "worker.failed", { worker: name, error: e instanceof Error ? e.message : String(e) });
      } finally {
        running = false;
      }
    }, ms);
    t.unref();
    timers.push(t);
  };
  every("unclaimed-sweep", config.workers.unclaimedSweepMs, () => sweepUnclaimed(store));
  every("alerts", config.workers.alertEvaluationMs, async () => {
    await alerts.evaluate();
    store.institution.heartbeat("alerts", true);
  });
  return () => timers.forEach(clearInterval);
}
