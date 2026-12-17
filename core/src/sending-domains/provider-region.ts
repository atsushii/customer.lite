// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError } from "../actions/define";
import type { ProviderRegions } from "../records";

// The provider Region of a workspace (ADR 0037): where its provider tenant and
// sending domains are. The installation configures which Regions it allows and
// which one is the default; the operator records one of them with the tenant.

/** Refuses a Region the operator asked for that the installation does not allow, before any write. */
export function assertRequestedRegion(regions: ProviderRegions | null, requested: string): void {
  const problem =
    regions === null
      ? "no provider Regions are configured"
      : regions.allowedRegions.includes(requested)
        ? null
        : "is not an allowed Region";
  if (problem !== null) {
    throw new ActionError("validation_error", "invalid input", [
      { path: "providerRegion", message: problem },
    ]);
  }
}
