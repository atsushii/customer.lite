// SPDX-License-Identifier: AGPL-3.0-only
// The API access extension point (ADR 0076): whether a workspace may be reached with a project API
// key or an OAuth grant, and whether an organization may buy credit packs, which only top up a
// plan (ADR 0076, amendment of 2026-12-06). A self-hosted installation reaches every workspace and
// lets every organization buy (`unrestrictedApiAccess`, the default); the managed service requires
// the organization's paid period (`paidSubscriptionEntitlement`). Sessions are never checked, as
// the dashboard has its own paywall, except that `apiKeys.create` and `credits.checkout` need it
// too. Callers go through core's fail-closed `checkApiAccess` and `checkOrganizationApiAccess`.

/**
 * What an entitlement answers of a workspace at a time: its keys and grants may be used, or its
 * organization needs a paid subscription first; that organization is null when the workspace has
 * none.
 */
export type ApiAccessOutcome =
  { outcome: "entitled" } | { outcome: "subscription_required"; organizationId: string | null };

/** What an entitlement answers of an organization at a time. */
export type OrganizationApiAccessOutcome =
  { outcome: "entitled" } | { outcome: "subscription_required" };

/** Whether a workspace, or an organization, is entitled at `now`. Each method throws when it cannot tell. */
export interface ApiAccessEntitlement {
  check(workspaceId: string, now: number): Promise<ApiAccessOutcome>;
  /** Whether the organization is in the paid period the installation requires, for `credits.checkout`. */
  checkOrganization(organizationId: string, now: number): Promise<OrganizationApiAccessOutcome>;
}

/**
 * The default, for a self-hosted installation: every workspace and organization is entitled. A
 * value rather than an optional field, so a composition root states the choice and none can
 * forget it.
 */
export const unrestrictedApiAccess: ApiAccessEntitlement = {
  check: async () => ({ outcome: "entitled" }),
  checkOrganization: async () => ({ outcome: "entitled" }),
};
