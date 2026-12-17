// SPDX-License-Identifier: AGPL-3.0-only
import { servingOneCall } from "@customer-lite/adapter-postgres";
import { handleRequest, type Ports } from "@customer-lite/composition";
import { withClientAddress, type Forwarding } from "./client-address";
import type { Environment } from "./environment";
import { healthAnswer, type ServiceFetch } from "./http-service";

// The `api` service (ADR 0079, decision 17): `composition`'s fetch handler on `PORT`, behind the
// client address this root reads (decision 19), with `/healthz` answered before any routing.

/** Serves a request as `api` does, from a client whose socket has `socketAddress`. */
export type ApiFetch = ServiceFetch;

export interface ApiHandlerOptions {
  /** The settings of the request: one object for as long as they hold. */
  environment: () => Environment;
  /** Who names the client, and where, or null: the socket's address. */
  forwarding: Forwarding | null;
  portsOf: (env: Environment) => Ports;
  /** Whether the database answers, within its short timeout. */
  healthy: () => Promise<boolean>;
}

export function createApiHandler(options: ApiHandlerOptions): ApiFetch {
  return async (request, socketAddress) => {
    const health = await healthAnswer(request, options.healthy);
    if (health !== null) return health;
    const env = options.environment();
    // One call per request: a store busy after the request committed a write answers
    // internal_error, not 503, since 503 says nothing was written (ADR 0079, decision 15).
    return servingOneCall(() =>
      handleRequest(
        withClientAddress(request, socketAddress, options.forwarding),
        options.portsOf(env),
      ),
    );
  };
}
