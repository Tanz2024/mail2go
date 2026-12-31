import type { Store } from "./store";
import { log } from "./security-log";

/**
 * Observability: request metrics, health assessment and alerting.
 *
 * Request metrics are per process (each instance reports its own). Alert rules
 * that must be consistent across instances read shared state instead: the
 * outbox, security events, worker heartbeats and backup status in the database.
 */

const BUCKETS_MS = [25, 50, 100, 250, 500, 1000, 2500, 5000];

export class Metrics {
  readonly startedAt = Date.now();
  private requests = new Map<string, { count: number; errors5xx: number; errors4xx: number; buckets: number[]; totalMs: number }>();
  private counters = new Map<string, number>();
  private recent5xx: number[] = [];

  /** Route templates only (ids replaced) so cardinality stays bounded and no identifiers leak. */
  static routeKey(method: string, path: string) {
    const p = path.split("?")[0].replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "/:id").replace(/\/(p|ret|proxy|grant|hold|mem|acct)-[A-Za-z0-9-]+/g, "/:id").replace(/\/[A-Z0-9]{8,}/g, "/:tracking");
    return `${method} ${p}`;
  }

  observe(method: string, path: string, status: number, ms: number) {
    const key = Metrics.routeKey(method, path);
    const m = this.requests.get(key) ?? { count: 0, errors5xx: 0, errors4xx: 0, buckets: BUCKETS_MS.map(() => 0), totalMs: 0 };
    m.count++;
    m.totalMs += ms;
    if (status >= 500) {
      m.errors5xx++;
      this.recent5xx.push(Date.now());
    } else if (status >= 400) m.errors4xx++;
    const i = BUCKETS_MS.findIndex((b) => ms <= b);
    if (i >= 0) m.buckets[i]++;
    this.requests.set(key, m);
    if (this.recent5xx.length > 5000) this.recent5xx = this.recent5xx.slice(-1000);
  }

  inc(name: string, by = 1) {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  serverErrorsSince(ms: number) {
    const since = Date.now() - ms;
    return this.recent5xx.filter((t) => t >= since).length;
  }

  snapshot() {
    const routes = [...this.requests.entries()].map(([route, m]) => {
      const p = (q: number) => {
        let seen = 0;
        for (let i = 0; i < BUCKETS_MS.length; i++) {
          seen += m.buckets[i];
          if (seen >= m.count * q) return BUCKETS_MS[i];
        }
        return null;
      };
      return { route, count: m.count, errors5xx: m.errors5xx, errors4xx: m.errors4xx, avgMs: Math.round(m.totalMs / m.count), p95Ms: p(0.95) };
    });
    return { scope: "this-process" as const, uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000), routes: routes.sort((a, b) => b.count - a.count).slice(0, 100), counters: Object.fromEntries(this.counters) };
  }
}

// ------------------------------------------------------------------ health

export interface HealthReport {
  status: "ok" | "degraded" | "down";
  checks: { name: string; status: "ok" | "warn" | "fail"; detail: string }[];
}

export function assessHealth(store: Store, now = Date.now()): HealthReport {
  const checks: HealthReport["checks"] = [];
  let db = false;
  try {
    db = store.healthy();
  } catch {
    db = false;
  }
  checks.push({ name: "database", status: db ? "ok" : "fail", detail: db ? "SQLite reachable" : "Database query failed" });
  if (db) {
    const o = store.outboxStats();
    const ageMin = o.oldestPendingAt ? Math.round((now - Date.parse(o.oldestPendingAt)) / 60000) : 0;
    checks.push({ name: "email_outbox", status: o.failed > 0 || ageMin > 60 ? "warn" : "ok", detail: `${o.pending} pending (oldest ${ageMin} min), ${o.failed} failed` });
    for (const hb of store.institution.heartbeats()) {
      const age = Math.round((now - Date.parse(hb.at)) / 1000);
      checks.push({ name: `worker:${hb.name}`, status: !hb.ok ? "warn" : age > 15 * 60 ? "warn" : "ok", detail: `last run ${age}s ago${hb.ok ? "" : " (failed)"}` });
    }
  }
  const status = checks.some((c) => c.status === "fail") ? "down" : checks.some((c) => c.status === "warn") ? "degraded" : "ok";
  return { status, checks };
}

// ------------------------------------------------------------------ alerts

export interface AlertRule {
  id: string;
  description: string;
  /** Fires when the measured value is >= threshold. */
  threshold: number;
  enabled: boolean;
  /** Re-notify a still-firing alert at most this often. */
  repeatAfterMs: number;
  measure: (ctx: { store: Store; metrics: Metrics; now: number }) => number;
}

export interface AlertNotification {
  ruleId: string;
  state: "firing" | "resolved";
  value: number;
  threshold: number;
  description: string;
  at: string;
}

/** Provider-neutral delivery. External services (pager, chat, email) plug in here once approved. */
export interface AlertTransport {
  readonly name: string;
  send(n: AlertNotification): Promise<void>;
}

export class LogAlertTransport implements AlertTransport {
  readonly name = "log";
  async send(n: AlertNotification) {
    log(n.state === "firing" ? "error" : "info", `alert.${n.state}`, { rule: n.ruleId, value: n.value, threshold: n.threshold, description: n.description });
  }
}

/** In-memory transport for tests and the admin UI's "recent deliveries" view. */
export class MemoryAlertTransport implements AlertTransport {
  readonly name = "memory";
  readonly sent: AlertNotification[] = [];
  failNext = 0;
  async send(n: AlertNotification) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("transport unavailable");
    }
    this.sent.push(n);
    if (this.sent.length > 200) this.sent.shift();
  }
}

const minutesAgo = (now: number, m: number) => new Date(now - m * 60_000).toISOString();

export function defaultAlertRules(): AlertRule[] {
  const hour = 60 * 60_000;
  return [
    { id: "database_down", description: "Database health check failing", threshold: 1, enabled: true, repeatAfterMs: 15 * 60_000, measure: ({ store }) => { try { return store.healthy() ? 0 : 1; } catch { return 1; } } },
    { id: "server_errors", description: "HTTP 5xx responses in the last 5 minutes (this instance)", threshold: 10, enabled: true, repeatAfterMs: 30 * 60_000, measure: ({ metrics }) => metrics.serverErrorsSince(5 * 60_000) },
    { id: "email_failures", description: "Emails that exhausted all delivery attempts", threshold: 1, enabled: true, repeatAfterMs: 6 * hour, measure: ({ store }) => store.outboxStats().failed },
    { id: "outbox_backlog", description: "Emails waiting for delivery", threshold: 100, enabled: true, repeatAfterMs: hour, measure: ({ store }) => store.outboxStats().pending },
    {
      id: "worker_inactive",
      description: "Minutes since the slowest background worker last ran",
      threshold: 30,
      enabled: true,
      repeatAfterMs: hour,
      measure: ({ store, now }) => Math.max(0, ...store.institution.heartbeats().map((h) => (now - Date.parse(h.at)) / 60_000)),
    },
    { id: "auth_failures", description: "Failed sign-ins in the last 15 minutes (all instances)", threshold: 50, enabled: true, repeatAfterMs: hour, measure: ({ store, now }) => store.institution.countEvents("auth.login_failed", minutesAgo(now, 15)) },
    { id: "qr_failures", description: "Rejected pickup codes in the last 15 minutes (all instances)", threshold: 40, enabled: true, repeatAfterMs: hour, measure: ({ store, now }) => store.institution.countEvents("pickup.verify_failed", minutesAgo(now, 15)) },
    { id: "workflow_failures", description: "Unexpected parcel-workflow errors in the last hour", threshold: 5, enabled: true, repeatAfterMs: hour, measure: ({ store, now }) => store.institution.countEvents("workflow.error", minutesAgo(now, 60)) },
    { id: "rate_limited", description: "Requests refused by rate limits in the last 15 minutes", threshold: 100, enabled: true, repeatAfterMs: hour, measure: ({ store, now }) => store.institution.countEvents("security.rate_limited", minutesAgo(now, 15)) },
    { id: "security_anomalies", description: "Denied cross-scope or privileged actions in the last hour", threshold: 20, enabled: true, repeatAfterMs: hour, measure: ({ store, now }) => store.institution.countEvents("security.denied", minutesAgo(now, 60)) },
    {
      id: "backup_stale",
      description: "Hours since the last successful backup (or a failure newer than the last success)",
      threshold: 26,
      enabled: true,
      repeatAfterMs: 6 * hour,
      measure: ({ store, now }) => {
        const ok = store.meta("backup.last_success");
        const failed = store.meta("backup.last_failure");
        if (failed && (!ok || failed > ok)) return 9999;
        return ok ? (now - Date.parse(ok)) / hour : 9999;
      },
    },
  ];
}

export class AlertEngine {
  readonly rules: AlertRule[];

  constructor(private readonly store: Store, private readonly metrics: Metrics, readonly transport: AlertTransport, rules = defaultAlertRules()) {
    this.rules = rules;
  }

  /** Rules with admin overrides (threshold / enabled) applied. */
  effectiveRules(): AlertRule[] {
    const overrides = new Map(this.store.institution.alertRuleOverrides().map((o) => [o.ruleId, o]));
    return this.rules.map((r) => {
      const o = overrides.get(r.id);
      return o ? { ...r, enabled: o.enabled, threshold: o.threshold } : r;
    });
  }

  /**
   * Evaluates every rule. Notifies on transitions (ok→firing, firing→resolved) and
   * re-notifies a firing alert only after its repeat interval: duplicates are
   * suppressed even if several instances evaluate at once, because state lives in
   * the shared database and is written before delivery.
   */
  async evaluate(now = Date.now()): Promise<AlertNotification[]> {
    const states = new Map(this.store.institution.alertStates().map((s) => [s.ruleId, s]));
    const out: AlertNotification[] = [];
    for (const rule of this.effectiveRules()) {
      let value: number;
      try {
        value = rule.measure({ store: this.store, metrics: this.metrics, now });
      } catch {
        value = rule.id === "database_down" ? 1 : NaN;
      }
      if (Number.isNaN(value)) continue;
      const firing = rule.enabled && value >= rule.threshold;
      const prev = states.get(rule.id);
      const iso = new Date(now).toISOString();
      let notify: AlertNotification["state"] | null = null;
      if (firing && prev?.state !== "firing") notify = "firing";
      else if (firing && prev && (!prev.lastNotifiedAt || now - Date.parse(prev.lastNotifiedAt) >= rule.repeatAfterMs)) notify = "firing";
      else if (!firing && prev?.state === "firing") notify = "resolved";
      const since = prev && prev.state === (firing ? "firing" : "ok") ? prev.since : iso;
      this.store.institution.setAlertState(rule.id, firing ? "firing" : "ok", since, notify ? iso : (prev?.lastNotifiedAt ?? null), value);
      if (!notify) continue;
      const n: AlertNotification = { ruleId: rule.id, state: notify, value: Math.round(value * 100) / 100, threshold: rule.threshold, description: rule.description, at: iso };
      try {
        await this.transport.send(n);
        out.push(n);
      } catch (e) {
        // Delivery failed: clear lastNotifiedAt so the next evaluation retries.
        this.store.institution.setAlertState(rule.id, firing ? "firing" : "ok", since, null, value);
        if (notify === "resolved") this.store.institution.setAlertState(rule.id, "firing", prev!.since, null, value);
        log("warn", "alert.delivery_failed", { rule: rule.id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }
}
