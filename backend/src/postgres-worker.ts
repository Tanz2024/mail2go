import { config } from "./config";
import { assertSettings } from "./settings";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createPostgresMailTransport } from "./mailer";
import { createPostgresConnection, verifyPostgresSchema } from "./postgres/connection";
import { PostgresOutboxWorker } from "./postgres/outbox";
import { reminderPolicy, scheduleReminders } from "./postgres/notifications";
import { purgeClaimEvidence } from "./postgres/claims";
import { deletionMode, housekeeping, runDeletion } from "./postgres/deletion";
import { beat } from "./postgres/status";
import { readRuntimePersistenceConfig } from "./persistence/runtime-config";
import { releaseSha } from "./release";

const intervalMs = Number(process.env.UNIMAIL_POSTGRES_WORKER_INTERVAL_MS ?? config.mail.intervalMs);

async function main() {
  const currentReleaseSha = releaseSha();
  console.log(JSON.stringify({ level: "info", msg: "worker.starting", releaseSha: currentReleaseSha }));
  assertSettings();
  const marker = process.env.UNIMAIL_WORKER_MARKER?.trim();
  if (marker) {
    try {
      mkdirSync(dirname(marker), { recursive: true });
      const temporary = `${marker}.tmp-${process.pid}`;
      writeFileSync(temporary, `${currentReleaseSha}\n`, { mode: 0o640 });
      renameSync(temporary, marker);
    } catch (error) {
      console.warn(JSON.stringify({ level: "warn", msg: "worker.release_marker_unavailable", error: error instanceof Error ? error.message : String(error) }));
    }
  }
  const runtime = readRuntimePersistenceConfig();
  if (runtime.provider !== "postgres") throw new Error("PostgreSQL worker requires UNIMAIL_RUNTIME_PROVIDER=postgres.");
  const db = createPostgresConnection(process.env.POSTGRES_RUNTIME_URL);
  await db.connect();
  await verifyPostgresSchema(db);
  const worker = new PostgresOutboxWorker(db, createPostgresMailTransport());
  let running = false;
  const tick = async () => { if (running) return; running = true; try { await worker.processOne(); } finally { running = false; } };
  const timer = setInterval(() => { void tick().catch((error) => console.error(JSON.stringify({ level: "error", msg: "postgres-outbox-worker.failed", error: error instanceof Error ? error.message : String(error) }))); }, intervalMs);
  timer.unref();
  // Reminder scheduling shares this process (and its shutdown); disabled unless configured.
  const policy = reminderPolicy();
  const reminderMs = Number(process.env.UNIMAIL_REMINDER_SCAN_MS ?? 60_000);
  let scanning = false;
  const scan = async () => { if (scanning) return; scanning = true; try { const n = await scheduleReminders(db, policy); if (n) console.log(JSON.stringify({ level: "info", msg: "postgres-reminders.queued", count: n })); } finally { scanning = false; } };
  const reminderTimer = policy.enabled ? setInterval(() => { void scan().catch((error) => console.error(JSON.stringify({ level: "error", msg: "postgres-reminders.failed", error: error instanceof Error ? error.message : String(error) }))); }, reminderMs) : undefined;
  reminderTimer?.unref();
  // Retention: decided ownership-claim evidence is erased after the retention period (hourly check).
  const purgeTimer = setInterval(() => { void purgeClaimEvidence(db).then((n) => { if (n) console.log(JSON.stringify({ level: "info", msg: "claim-evidence.purged", count: n })); }, (error) => console.error(JSON.stringify({ level: "error", msg: "claim-evidence.purge_failed", error: error instanceof Error ? error.message : String(error) }))); }, 60 * 60_000);
  purgeTimer.unref();
  const log = (level: "info" | "error", msg: string, extra: Record<string, unknown>) => console[level === "error" ? "error" : "log"](JSON.stringify({ level, msg, ...extra }));
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const alive = () => void beat(db).catch((error) => log("error", "worker.heartbeat_failed", { error: message(error) }));
  alive();
  const heartbeatTimer = setInterval(alive, 60_000);
  heartbeatTimer.unref();
  // Expired sessions, links and counters; and, only when the operator chose "automatic", records past their approved period.
  let tidying = false;
  const tidy = async () => {
    if (tidying) return;
    tidying = true;
    try {
      const n = await housekeeping(db);
      if (n) log("info", "housekeeping.removed", { count: n });
      if (deletionMode() === "automatic") {
        const deleted = await runDeletion(db, null);
        if (Object.values(deleted).some(Boolean)) log("info", "retention.deleted", deleted);
      }
    } catch (error) { log("error", "housekeeping.failed", { error: message(error) }); } finally { tidying = false; }
  };
  void tidy();
  const tidyTimer = setInterval(() => void tidy(), 60 * 60_000);
  tidyTimer.unref();
  let stopping: Promise<void> | undefined;
  const stop = () => {
    if (stopping) return;
    stopping = (async () => { clearInterval(timer); clearInterval(purgeTimer); clearInterval(heartbeatTimer); clearInterval(tidyTimer); if (reminderTimer) clearInterval(reminderTimer); worker.stop(); while (running || scanning || tidying) await new Promise((resolve) => setTimeout(resolve, 10)); await worker.close(); })();
    void stopping.then(() => process.exit(0), (error) => { console.error(JSON.stringify({ level: "error", msg: "postgres-outbox-worker.shutdown_failed", error: error instanceof Error ? error.message : String(error) })); process.exit(1); });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  console.log(`PostgreSQL outbox worker started (interval ${intervalMs}ms; reminders ${policy.enabled ? `at ${policy.stagesHours.join(",")} h` : "disabled"})`);
}

main().catch((error) => { console.error(JSON.stringify({ level: "fatal", msg: "postgres-outbox-worker.start_failed", error: error instanceof Error ? error.message : String(error) })); process.exit(1); });
