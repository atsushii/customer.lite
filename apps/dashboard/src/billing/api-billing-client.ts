// SPDX-License-Identifier: AGPL-3.0-only
import { createApiClient, type ClientOptions } from "@customer-lite/api-client";
import { ORGANIZATION_HEADER } from "../organization-header";
import type { BillingClient } from "./billing-client";

/**
 * The organization billing actions on the API of this origin, with the session cookie. `fetch`
 * replaces the browser's, for tests.
 */
export function createApiBillingClient({
  fetch,
}: Pick<ClientOptions, "fetch"> = {}): BillingClient {
  const inOrganization = (organizationId: string) =>
    createApiClient({ fetch, headers: () => ({ [ORGANIZATION_HEADER]: organizationId }) });

  return {
    getBilling(organizationId) {
      return inOrganization(organizationId).call("billing.get");
    },
    async listPlans(organizationId) {
      return (await inOrganization(organizationId).call("billing.plans")).plans;
    },
    startCheckout(organizationId, emailsPerMonth) {
      return inOrganization(organizationId).call("billing.checkout", { emailsPerMonth });
    },
    previewUpgrade(organizationId, emailsPerMonth) {
      return inOrganization(organizationId).call("billing.previewUpgrade", { emailsPerMonth });
    },
    confirmUpgrade(organizationId, quoteId) {
      return inOrganization(organizationId).call("billing.confirmUpgrade", { quoteId });
    },
    schedulePlanChange(organizationId, emailsPerMonth) {
      return inOrganization(organizationId).call("billing.schedulePlanChange", { emailsPerMonth });
    },
    cancelPlanChange(organizationId) {
      return inOrganization(organizationId).call("billing.cancelPlanChange", {});
    },
    openPortal(organizationId) {
      return inOrganization(organizationId).call("billing.portal", {});
    },
    async listHistory(organizationId) {
      return (await inOrganization(organizationId).call("billing.history")).entries;
    },
    startCreditCheckout(organizationId, packs) {
      return inOrganization(organizationId).call("credits.checkout", { packs });
    },
  };
}
