import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * Rate limiting for sensitive endpoints.
 *
 * Sliding-window counter (current fixed window + weighted previous window).
 * Keys are hashed, so emails, IPs, tokens or codes never appear in storage or logs.
 *
 * - MemoryRateLimitStore: per process only. NOT distributed protection.
 * - SqliteRateLimitStore: atomic (BEGIN IMMEDIATE) and shared by every API process
 *   that uses the same SQLite file — i.e. instances on one host.
 * - PostgresRateLimitStore (postgres/rate-limit.ts): atomic, serialised per key in a
 *   central database, shared across hosts. Staging only until a runtime cutover is approved.
 */

export interface RateLimitRule {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Weighted count after this decision. */
  count: number;
  remaining: number;
  retryAfterMs: number;
}

export interface RateLimitStore {
  readonly kind: "memory" | "sqlite" | "postgres";
  /** Which instances see the same counters. */
  readonly sharedAcrossInstances: "none" | "same-host" | "multi-host";
  /** Counts an attempt; refused attempts are not counted. */
  hit(key: string, rule: RateLimitRule, now?: number): RateLimitDecision;
  /** Reads without counting. */
  peek(key: string, rule: RateLimitRule, now?: number): RateLimitDecision;
}

export const hashKey = (rule: RateLimitRule, ...parts: (string | number | undefined | null)[]) =>
  `${rule.name}:${createHash("sha256").update(parts.map((p) => String(p ?? "")).join("\u0000")).digest("hex").slice(0, 40)}`;

export function decide(rule: RateLimitRule, now: number, current: number, previous: number, counting: boolean): RateLimitDecision {
  const windowStart = Math.floor(now / rule.windowMs) * rule.windowMs;
  const weight = 1 - (now - windowStart) / rule.windowMs;
  const estimate = previous * weight + current;
  const allowed = counting ? estimate + 1 <= rule.limit : estimate < rule.limit;
  const count = counting && allowed ? estimate + 1 : estimate;
  return { allowed, count, remaining: Math.max(0, Math.floor(rule.limit - count)), retryAfterMs: allowed ? 0 : Math.max(1000, windowStart + rule.windowMs - now) };
}

export class MemoryRateLimitStore implements RateLimitStore {
  readonly kind = "memory";
  readonly sharedAcrossInstances = "none";
  private readonly counts = new Map<string, number>();

  private read(key: string, rule: RateLimitRule, now: number) {
    const ws = Math.floor(now / rule.windowMs) * rule.windowMs;
    return { ws, current: this.counts.get(`${key}@${ws}`) ?? 0, previous: this.counts.get(`${key}@${ws - rule.windowMs}`) ?? 0 };
  }

  hit(key: string, rule: RateLimitRule, now = Date.now()) {
    const { ws, current, previous } = this.read(key, rule, now);
    const d = decide(rule, now, current, previous, true);
    if (d.allowed) this.counts.set(`${key}@${ws}`, current + 1);
    if (this.counts.size > 20_000) for (const k of this.counts.keys()) if (Number(k.split("@").pop()) < ws - rule.windowMs) this.counts.delete(k);
    return d;
  }

  peek(key: string, rule: RateLimitRule, now = Date.now()) {
    const { current, previous } = this.read(key, rule, now);
    return decide(rule, now, current, previous, false);
  }
}

export class SqliteRateLimitStore implements RateLimitStore {
  readonly kind = "sqlite";
  readonly sharedAcrossInstances = "same-host";
  private hits = 0;

  constructor(private readonly db: DatabaseSync) {
    db.exec("CREATE TABLE IF NOT EXISTS rate_limit_counters (key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (key, window_start))");
  }

  private read(key: string, rule: RateLimitRule, now: number) {
    const ws = Math.floor(now / rule.windowMs) * rule.windowMs;
    const rows = this.db.prepare("SELECT window_start AS ws, count FROM rate_limit_counters WHERE key = ? AND window_start IN (?, ?)").all(key, ws, ws - rule.windowMs) as { ws: number; count: number }[];
    return { ws, current: Number(rows.find((r) => Number(r.ws) === ws)?.count ?? 0), previous: Number(rows.find((r) => Number(r.ws) === ws - rule.windowMs)?.count ?? 0) };
  }

  hit(key: string, rule: RateLimitRule, now = Date.now()) {
    // IMMEDIATE takes the write lock first, so concurrent processes serialise here.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { ws, current, previous } = this.read(key, rule, now);
      const d = decide(rule, now, current, previous, true);
      if (d.allowed) this.db.prepare("INSERT INTO rate_limit_counters (key,window_start,count) VALUES (?,?,1) ON CONFLICT(key,window_start) DO UPDATE SET count = count + 1").run(key, ws);
      if (++this.hits % 500 === 0) this.db.prepare("DELETE FROM rate_limit_counters WHERE window_start < ?").run(now - 2 * 24 * 60 * 60_000);
      this.db.exec("COMMIT");
      return d;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  peek(key: string, rule: RateLimitRule, now = Date.now()) {
    const { current, previous } = this.read(key, rule, now);
    return decide(rule, now, current, previous, false);
  }
}

/** Thresholds (overridable with UNIMAIL_RATE_LIMITS='{"login.account":{"limit":5}}'). */
const DEFAULTS = {
  "login.account": { limit: 5, windowMs: 15 * 60_000 },
  // Generous: many students share one campus NAT address. Per-account limits are the main control.
  "login.source": { limit: 300, windowMs: 15 * 60_000 },
  "reset.account": { limit: 3, windowMs: 15 * 60_000 },
  "reset.source": { limit: 10, windowMs: 15 * 60_000 },
  "reset.confirm.source": { limit: 20, windowMs: 15 * 60_000 },
  "sso.source": { limit: 30, windowMs: 10 * 60_000 },
  "register.source": { limit: 20, windowMs: 15 * 60_000 },
  "register.account": { limit: 3, windowMs: 15 * 60_000 },
  // Mail2Go ID
  "id.enroll.source": { limit: 20, windowMs: 15 * 60_000 },
  "id.enroll.account": { limit: 3, windowMs: 15 * 60_000 },
  "id.passkey.source": { limit: 60, windowMs: 10 * 60_000 },
  "id.link.source": { limit: 30, windowMs: 15 * 60_000 },
  // Email sign-in code checks per source (campus NAT); attempts per code and identity are limited in the database.
  "otp.verify.source": { limit: 300, windowMs: 15 * 60_000 },
  // Parcel ownership claims: per student per day, and per source (campus NAT is shared).
  "claim.account": { limit: 5, windowMs: 24 * 60 * 60_000 },
  "claim.source": { limit: 60, windowMs: 15 * 60_000 },
  "reference.rotate": { limit: 2, windowMs: 24 * 60 * 60_000 },
  "pickup.verify.failures": { limit: 30, windowMs: 10 * 60_000 },
  "pickup.verify.source": { limit: 120, windowMs: 10 * 60_000 },
  "pickup.confirm.failures": { limit: 20, windowMs: 10 * 60_000 },
  "credential.reissue": { limit: 10, windowMs: 10 * 60_000 },
  "admin.write": { limit: 60, windowMs: 10 * 60_000 },
  "admin.export": { limit: 10, windowMs: 10 * 60_000 },
  "import.account": { limit: 20, windowMs: 10 * 60_000 },
  "search.account": { limit: 300, windowMs: 10 * 60_000 },
  "tracking.source": { limit: 60, windowMs: 10 * 60_000 },
} satisfies Record<string, Omit<RateLimitRule, "name">>;

export type RuleName = keyof typeof DEFAULTS;

export function rule(name: RuleName, env: Record<string, string | undefined> = process.env): RateLimitRule {
  let override: Partial<RateLimitRule> = {};
  try {
    override = (JSON.parse(env.UNIMAIL_RATE_LIMITS ?? "{}") as Record<string, Partial<RateLimitRule>>)[name] ?? {};
  } catch {
    /* invalid JSON: defaults apply */
  }
  const d = DEFAULTS[name];
  const limit = Number.isInteger(override.limit) && override.limit! > 0 ? override.limit! : d.limit;
  const windowMs = Number.isInteger(override.windowMs) && override.windowMs! >= 1000 ? override.windowMs! : d.windowMs;
  return { name, limit, windowMs };
}
