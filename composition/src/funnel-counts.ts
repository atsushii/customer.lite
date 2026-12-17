// SPDX-License-Identifier: AGPL-3.0-only
// The root's sign-up funnel counts (ADR 0080), which sign-in, the actions, and the dashboard's
// sign-in page count into.
import { logError, noFunnelCounts, type FunnelCounts } from "@customer-lite/core";
import { extensionValue, type Ports } from "./ports";
import { ConfigurationError, type Settings } from "./settings";

/** The environments whose funnel counts failed to resolve and were logged; one per isolate on the platform. */
const refusedFunnelCountsEnvs = new WeakSet<Settings>();

/**
 * The sign-up funnel counts of the root (ADR 0080); none, logged once per environment by the
 * setting a `ConfigurationError` names, or else the error's name, when they cannot be built, so counting never stops sign-in, the API, or a payment.
 */
export function funnelCountsOf(ports: Pick<Ports, "settings" | "extensions">): FunnelCounts {
  try {
    return extensionValue(ports.extensions.funnelCounts);
  } catch (error) {
    if (!refusedFunnelCountsEnvs.has(ports.settings)) {
      refusedFunnelCountsEnvs.add(ports.settings);
      const why =
        error instanceof ConfigurationError
          ? error.message
          : error instanceof Error
            ? error.name
            : typeof error;
      logError(`counting no funnel step: ${why}`);
    }
    return noFunnelCounts;
  }
}
