// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresPool } from "@customer-lite/adapter-postgres";
import { createApiHandler, type ApiFetch } from "../src/api";
import type { Forwarding } from "../src/client-address";
import type { Environment } from "../src/environment";
import { createBackgroundWork, nodePortsFor } from "../src/ports";

/** A pool that has no database behind it: whatever borrows a session fails. */
export const noDatabase: PostgresPool = {
  connect: () => Promise.reject(new Error("this test has no database")),
};

/**
 * The `api` service's handler over the Node root's own ports, with no database behind them: for
 * what `api` answers without one, such as the dashboard and `/healthz`.
 */
export function apiWithoutDatabase(
  env: () => Environment,
  options: {
    dashboardDirectory?: string | null;
    forwarding?: Forwarding | null;
    healthy?: () => Promise<boolean>;
  } = {},
): ApiFetch {
  const portsOf = nodePortsFor(
    {
      clock: { now: () => Date.now() },
      pools: { control: noDatabase, executor: noDatabase, purge: noDatabase, queues: noDatabase },
      dashboardDirectory: options.dashboardDirectory ?? null,
    },
    createBackgroundWork(),
  );
  return createApiHandler({
    environment: env,
    forwarding: options.forwarding ?? null,
    portsOf,
    healthy: options.healthy ?? (async () => true),
  });
}
