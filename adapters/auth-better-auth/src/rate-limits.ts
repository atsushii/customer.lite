// SPDX-License-Identifier: AGPL-3.0-only
import { hmacSha256Hex } from "@customer-lite/adapter-webcrypto";
import { sql, type Kysely } from "kysely";

/** One fixed-window limit: at most `max` requests per `window` seconds. */
export interface RateLimitRule {
  window: number;
  max: number;
}

/** Better Auth's `customStorage` (its `BetterAuthRateLimitStorage`); the per-email limits use it too. */
export interface RateLimitStore {
  consume(
    key: string,
    rule: RateLimitRule,
  ): Promise<{ allowed: boolean; retryAfter: number | null }>;
}

/**
 * Fixed-window counters in `auth_rate_limits`, one atomic upsert per check
 * (ADR 0040). A key past its limit is not counted further: one past it is
 * enough to refuse. Keys are stored as an HMAC with the `rl:` purpose, so no IP
 * address or email address is at rest. Times are milliseconds since the epoch.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createRateLimitStore(db: Kysely<any>, secret: string): RateLimitStore {
  return {
    async consume(key, rule) {
      const keyHash = await hmacSha256Hex(secret, `rl:${key}`);
      const now = Date.now();
      const windowMs = rule.window * 1000;
      const { rows } = await sql<{ count: number; window_start: number }>`
        INSERT INTO auth_rate_limits (key_hash, window_start, count, expires_at)
        VALUES (${keyHash}, ${now}, 1, ${now + windowMs})
        ON CONFLICT (key_hash) DO UPDATE SET
          count = CASE WHEN ${now} - auth_rate_limits.window_start >= ${windowMs}
            THEN 1 WHEN auth_rate_limits.count > ${rule.max} THEN auth_rate_limits.count
            ELSE auth_rate_limits.count + 1 END,
          window_start = CASE WHEN ${now} - auth_rate_limits.window_start >= ${windowMs}
            THEN ${now} ELSE auth_rate_limits.window_start END,
          expires_at = CASE WHEN ${now} - auth_rate_limits.window_start >= ${windowMs}
            THEN ${now + windowMs} ELSE auth_rate_limits.expires_at END
        RETURNING count, window_start`.execute(db);
      const row = rows[0];
      if (row === undefined) throw new Error("the rate limit upsert returned no row");
      if (row.count <= rule.max) return { allowed: true, retryAfter: null };
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil((row.window_start + windowMs - now) / 1000)),
      };
    },
  };
}

/** Consumes each key's limit in turn; the seconds to wait for the first one past it, or null. */
export async function retryAfterLimits(
  store: RateLimitStore,
  limits: ReadonlyArray<readonly [string, RateLimitRule]>,
): Promise<number | null> {
  for (const [key, rule] of limits) {
    const { allowed, retryAfter } = await store.consume(key, rule);
    if (!allowed) return retryAfter ?? 60;
  }
  return null;
}
