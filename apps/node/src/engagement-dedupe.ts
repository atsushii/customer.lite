// SPDX-License-Identifier: AGPL-3.0-only
import type { Clock, EngagementDedupe } from "@customer-lite/core";

// The tracker's dedupe on Node (ADR 0079, decision 19): an in-process map with expiry. Best effort
// per process, as ADR 0046 allows: another process, or a restart, has its own, and the project
// store applies each click or open once anyway.

/** The most keys a process holds: a burst past it drops the oldest, which only lets a repeat pass. */
export const ENGAGEMENT_DEDUPE_MAX_KEYS = 100_000;

export function createInProcessEngagementDedupe(
  clock: Clock,
  maxKeys: number = ENGAGEMENT_DEDUPE_MAX_KEYS,
): EngagementDedupe {
  // Each key's expiry, oldest claim first. With one window per process (TRACKER_DEDUPE_WINDOW),
  // the first expire first, so sweeping from the front finds every expired key; best effort if the
  // window changes.
  const expiries = new Map<string, number>();
  return {
    async claim(key, windowSeconds) {
      const now = clock.now();
      const expiry = expiries.get(key);
      if (expiry !== undefined && expiry > now) return false;
      expiries.delete(key);
      for (const [held, heldExpiry] of expiries) {
        if (heldExpiry > now && expiries.size < maxKeys) break;
        expiries.delete(held);
      }
      expiries.set(key, now + windowSeconds * 1000);
      return true;
    },
  };
}
