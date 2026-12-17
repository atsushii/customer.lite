// SPDX-License-Identifier: AGPL-3.0-only
// The `tracker` Worker (ADR 0020, ADR 0046, ADR 0055): deployed apart from the
// `api` Worker, on a host of its own, so an API deploy cannot break sent links.
// It verifies a token with its keys, redirects or serves the open pixel, and
// then records the click or open through its `TRACKING` queue, which the `api`
// Worker consumes. Its fetch is composition's (`createTrackerFetch`), the same on every target;
// this root hands it the queue, the Cache API's dedupe, and Cloudflare's view of the client.

import { CLASSIFIER_LIST_DATA, type Clock, type TrackingJob } from "@customer-lite/core";
import {
  createCacheEngagementDedupe,
  createQueueTrackingQueue,
} from "@customer-lite/adapter-cloudflare";
// The tracker alone, so the tracker Worker bundles none of the API's adapters.
import {
  compileAtStart,
  createTrackerFetch,
  type CompiledLists,
} from "@customer-lite/composition/tracker";

export { compileAtStart, type CompiledLists } from "@customer-lite/composition/tracker";

export interface TrackerEnv {
  /** A secret, the same list format as the API's: every key verifies (ADR 0055). */
  TRACKING_SIGNING_KEYS?: string;
  /** Comma-separated project IDs whose links answer 404; empty by default (ADR 0055). */
  TRACKER_BLOCKED_PROJECTS?: string;
  /** The `tracking` queue the `api` Worker consumes (ADR 0046); unbound, nothing is recorded. */
  TRACKING?: Queue<TrackingJob>;
  /** Seconds in which this location drops a repeat of a click or open (ADR 0046); 10 when unset. */
  TRACKER_DEDUPE_WINDOW?: string;
}

/** The request's address and network as Cloudflare gives them; the address stays in memory. */
function networkOf(request: Request): { ip: string; asn: number | null } {
  const asn = (request as { cf?: { asn?: unknown } }).cf?.asn;
  return {
    ip: request.headers.get("cf-connecting-ip") ?? "",
    asn: typeof asn === "number" ? asn : null,
  };
}

const systemClock: Clock = { now: () => Date.now() };

// The lists are compiled when the Worker starts, not on the first click: about
// 14,000 Private Relay ranges took 45 to 210 ms to compile on a loaded machine
// (Node, 2026-11-23), and the whole startup 72 ms in `wrangler check startup`
// (workerd, 2026-11-24). That counts against the startup limit (1 s) rather than a
// request's CPU time (10 ms on the Workers Free plan). An isolate's first
// request still waits for it, so a cold start's redirect is that much slower.
const compiledAtStart = compileAtStart(CLASSIFIER_LIST_DATA);

export function createTrackerWorker(
  options: { clock?: Clock; lists?: CompiledLists } = {},
): ExportedHandler<TrackerEnv> {
  const trackerFetch = createTrackerFetch({
    clock: options.clock ?? systemClock,
    lists: options.lists ?? compiledAtStart,
    networkOf,
  });
  return {
    fetch(request, env, ctx) {
      return trackerFetch(
        request as unknown as Request,
        {
          settings: env,
          trackingQueue: env.TRACKING === undefined ? null : createQueueTrackingQueue(env.TRACKING),
          engagementDedupe: createCacheEngagementDedupe(caches.default),
        },
        (work) => ctx.waitUntil(work),
      );
    },
  };
}

export default createTrackerWorker();
