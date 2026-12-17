// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiAccessEntitlement } from "../extensions/api-access";
import { hasPaidAllowanceAt } from "../budget/allowance";
import type { BudgetSourceStore } from "../ports";

// The managed service's API access (ADR 0076): a project API key or an OAuth grant reaches a
// workspace only while its organization is in a paid period, by the same subscription facts its
// paid allowance is computed from (ADR 0068), and an organization buys credit packs only then
// (amendment of 2026-12-06). Only that organization's subscription counts: a user's other
// organizations, the operator's allowance, and credits do not.

/**
 * The entitlement that requires the organization, or the workspace's organization, to have its
 * paid allowance in effect (`hasPaidAllowanceAt`), read from the control plane at each check. A
 * read that throws is refused by `checkApiAccess` and `checkOrganizationApiAccess`.
 */
export function paidSubscriptionEntitlement(
  store: Pick<BudgetSourceStore, "organizationOf" | "allowanceSourcesOf">,
): ApiAccessEntitlement {
  const isPaidAt = async (organizationId: string, now: number) => {
    const subscription = (await store.allowanceSourcesOf(organizationId))?.subscription ?? null;
    return subscription !== null && hasPaidAllowanceAt(subscription, now);
  };
  return {
    async check(workspaceId, now) {
      const organizationId = await store.organizationOf(workspaceId);
      if (organizationId === null) return { outcome: "subscription_required", organizationId };
      return (await isPaidAt(organizationId, now))
        ? { outcome: "entitled" }
        : { outcome: "subscription_required", organizationId };
    },
    async checkOrganization(organizationId, now) {
      return (await isPaidAt(organizationId, now))
        ? { outcome: "entitled" }
        : { outcome: "subscription_required" };
    },
  };
}
