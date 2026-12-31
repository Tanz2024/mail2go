import type { PostgresConnection } from "./connection";
import { decide, type RateLimitDecision, type RateLimitRule } from "../rate-limit";

/**
 * Central rate limiter on PostgreSQL (migration 0006). Each hit is one atomic
 * conditional upsert, so independent API instances sharing the database can't
 * exceed the limit between them. Staging/test only until a runtime cutover is
 * separately approved — the SQLite runtime does not use this adapter.
 */
export class PostgresRateLimitStore {
  readonly kind = "postgres";
  readonly sharedAcrossInstances = "multi-host";

  constructor(private readonly db: PostgresConnection) {}

  async hit(key: string, rule: RateLimitRule, now = Date.now()): Promise<RateLimitDecision> {
    const ws = Math.floor(now / rule.windowMs) * rule.windowMs;
    return this.db.transaction(async (tx) => {
      // Serialise per key so the read of the previous window and the increment are consistent.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      const rows = await tx.query<{ window_start: string; count: number }>("SELECT window_start, count FROM rate_limit_counters WHERE key = $1 AND window_start IN ($2, $3)", [key, ws, ws - rule.windowMs]);
      const current = Number(rows.rows.find((r) => Number(r.window_start) === ws)?.count ?? 0);
      const previous = Number(rows.rows.find((r) => Number(r.window_start) === ws - rule.windowMs)?.count ?? 0);
      const d = decide(rule, now, current, previous, true);
      if (d.allowed) {
        await tx.query("INSERT INTO rate_limit_counters (key, window_start, count, updated_at) VALUES ($1, $2, 1, now()) ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_counters.count + 1, updated_at = now()", [key, ws]);
      }
      return d;
    });
  }

  /** Gives back one attempt counted at `at` (an attempt that turned out not to be a failure). */
  async refund(key: string, rule: RateLimitRule, at: number) {
    await this.db.query("UPDATE rate_limit_counters SET count = count - 1, updated_at = now() WHERE key = $1 AND window_start = $2 AND count > 0", [key, Math.floor(at / rule.windowMs) * rule.windowMs]);
  }

  async peek(key: string, rule: RateLimitRule, now = Date.now()): Promise<RateLimitDecision> {
    const ws = Math.floor(now / rule.windowMs) * rule.windowMs;
    const rows = await this.db.query<{ window_start: string; count: number }>("SELECT window_start, count FROM rate_limit_counters WHERE key = $1 AND window_start IN ($2, $3)", [key, ws, ws - rule.windowMs]);
    const current = Number(rows.rows.find((r) => Number(r.window_start) === ws)?.count ?? 0);
    const previous = Number(rows.rows.find((r) => Number(r.window_start) === ws - rule.windowMs)?.count ?? 0);
    return decide(rule, now, current, previous, false);
  }

  async prune(olderThanMs: number, now = Date.now()) {
    await this.db.query("DELETE FROM rate_limit_counters WHERE window_start < $1", [now - olderThanMs]);
  }
}
