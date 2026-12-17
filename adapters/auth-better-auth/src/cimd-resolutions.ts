// SPDX-License-Identifier: AGPL-3.0-only
import type { ClientDiscovery } from "@better-auth/oauth-provider";

type Resolve = ClientDiscovery["resolve"];

/**
 * How long a CIMD resolution may be in flight before it is taken as canceled:
 * three times cimd()'s 5-second fetch timeout, which leaves room for our
 * admission's and the client row's D1 queries. A running one taken as
 * canceled only costs the shared instance's cache and budget.
 */
export const STUCK_RESOLUTION_MS = 15_000;

/**
 * cimd()'s resolution (ADR 0051) such that none joins another request's.
 *
 * A cimd() instance (checked against @better-auth/cimd 1.7.25) hands a
 * client's resolution in flight to every later one of that client, and holds
 * a fetch permit until it ends; a canceled request ends neither, and on
 * Workers a request awaiting another's I/O waits forever. So, over
 * generations of instances made by `newResolve`:
 * - while a resolution of a client is in flight, a stored client is served as
 *   stored, and one not stored resolves on a generation of its own;
 * - a resolution in flight for `STUCK_RESOLUTION_MS` is taken as canceled, so
 *   the next resolution starts a new current generation, without its permits.
 * A new generation starts with an empty cache and cimd()'s budget unspent, and
 * concurrent first resolutions of one client each fetch; our admission still
 * limits every fetch of a client not stored.
 */
export function separateResolutions(newResolve: () => Resolve, now: () => number): Resolve {
  const newGeneration = () => ({ resolve: newResolve(), inFlight: new Map<string, number>() });
  let current = newGeneration();
  return async (ctx, clientId, existingClient) => {
    const startedAt = now();
    for (const started of current.inFlight.values()) {
      if (startedAt - started >= STUCK_RESOLUTION_MS) {
        current = newGeneration();
        break;
      }
    }
    let generation = current;
    if (generation.inFlight.has(clientId)) {
      if (existingClient) return existingClient;
      generation = newGeneration();
    }
    generation.inFlight.set(clientId, startedAt);
    try {
      return await generation.resolve(ctx, clientId, existingClient);
    } finally {
      generation.inFlight.delete(clientId);
    }
  };
}
