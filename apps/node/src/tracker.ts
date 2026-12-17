// SPDX-License-Identifier: AGPL-3.0-only
import {
  CLASSIFIER_LIST_DATA,
  type Clock,
  type EngagementDedupe,
  type TrackingQueue,
} from "@customer-lite/core";
import {
  compileAtStart,
  createTrackerFetch,
  type CompiledLists,
  type Defer,
} from "@customer-lite/composition/tracker";
import type { Settings } from "@customer-lite/composition";
import { CLIENT_ADDRESS_HEADER, withClientAddress, type Forwarding } from "./client-address";
import type { Environment } from "./environment";
import { healthAnswer, type ServiceFetch } from "./http-service";

// The `tracker` service (ADR 0020; ADR 0079, decisions 17 and 19): `composition`'s tracker on
// `TRACKER_PORT`, for the separate tracking domain, behind the client address this root reads,
// with `/healthz` answered before any routing. It records through the `tracking` queue, which
// `delivery` consumes. Node knows no network number, so open classification reads the address
// lists only (ADR 0046).

let compiled: CompiledLists | null = null;

/**
 * The classifier's lists, compiled once, when `tracker` starts, so no click waits for them and a
 * process that runs no tracker never compiles them.
 */
export function trackerLists(): CompiledLists {
  return (compiled ??= compileAtStart(CLASSIFIER_LIST_DATA));
}

export interface TrackerHandlerOptions {
  /** The settings of the request: one object for as long as they hold. */
  environment: () => Environment;
  /** Who names the client, and where, or null: the socket's address. */
  forwarding: Forwarding | null;
  clock: Clock;
  lists: CompiledLists;
  trackingQueue: TrackingQueue;
  engagementDedupe: EngagementDedupe;
  /** Whether the database answers, within its short timeout. */
  healthy: () => Promise<boolean>;
  /** Where a click's or open's recording runs after the answer. */
  defer: Defer;
}

/** The request's address, which `withClientAddress` wrote; no network number on Node. */
function networkOf(request: Request): { ip: string; asn: number | null } {
  return { ip: request.headers.get(CLIENT_ADDRESS_HEADER) ?? "", asn: null };
}

export function createTrackerHandler(options: TrackerHandlerOptions): ServiceFetch {
  const trackerFetch = createTrackerFetch({
    clock: options.clock,
    lists: options.lists,
    networkOf,
  });
  return async (request, socketAddress) => {
    const health = await healthAnswer(request, options.healthy);
    if (health !== null) return health;
    return trackerFetch(
      withClientAddress(request, socketAddress, options.forwarding),
      {
        settings: options.environment() as Settings,
        trackingQueue: options.trackingQueue,
        engagementDedupe: options.engagementDedupe,
      },
      options.defer,
    );
  };
}
