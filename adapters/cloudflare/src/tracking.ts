// SPDX-License-Identifier: AGPL-3.0-only
import type { EngagementDedupe, TrackingJob, TrackingQueue } from "@customer-lite/core";

// The tracker's Cloudflare adapters (ADR 0046): the `tracking` queue, and the
// per-location edge deduplication through the Cache API.

export function createQueueTrackingQueue(queue: Queue<TrackingJob>): TrackingQueue {
  return {
    async send(job) {
      await queue.send(job);
    },
  };
}

/**
 * The host of the dedupe entries' cache keys: never served, so no request can
 * match an entry or an entry answer a request.
 */
const DEDUPE_KEY_ORIGIN = "https://tracker-dedupe.invalid";

/**
 * Edge deduplication in one Cloudflare location's cache. Best effort, as ADR
 * 0046 says: two requests at once can both pass, another location has its own
 * cache, and the store applies each click once anyway. Where the Cache API
 * keeps nothing (a `workers.dev` host), every click passes.
 */
export function createCacheEngagementDedupe(cache: Cache): EngagementDedupe {
  return {
    async claim(key, windowSeconds) {
      const entry = `${DEDUPE_KEY_ORIGIN}/${encodeURIComponent(key)}`;
      if ((await cache.match(entry)) !== undefined) return false;
      await cache.put(
        entry,
        new Response(null, { headers: { "cache-control": `max-age=${windowSeconds}` } }),
      );
      return true;
    },
  };
}
