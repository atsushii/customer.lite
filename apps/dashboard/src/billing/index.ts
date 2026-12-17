// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkspacesClient } from "../workspaces/workspaces-client";
import { createApiBillingClient } from "./api-billing-client";
import type { BillingClient } from "./billing-client";
import { BILLING_META_NAME } from "./billing-meta";
import { BillingError, createFakeBillingClient } from "./fake-billing-client";
import type { SignInClient } from "../auth/sign-in-client";

// The one place that chooses how the dashboard reads billing, as workspaces/index.ts does:
// `vite` development uses the fake, over the workspaces client's organizations; a production
// build calls the API on its own origin.

export function createBillingClient(
  workspaces: WorkspacesClient,
  signIn: SignInClient,
): BillingClient {
  return import.meta.env.DEV
    ? createFakeBillingClient({
        listOrganizations: () => workspaces.listOrganizations(),
        currentUser: async () => {
          const user = (await signIn.getSession())?.user;
          if (user === undefined) throw new BillingError("unauthorized");
          return user;
        },
      })
    : createApiBillingClient();
}

/**
 * In `vite` development, says in the page that the installation enforces billing, as the Worker
 * does in cloud mode: the fake sells plans, so the sidebar offers Billing as the managed service's
 * does. A production build leaves it to the page the Worker serves.
 */
export function markBillingOnInDevelopment(): void {
  if (!import.meta.env.DEV) return;
  const meta = document.createElement("meta");
  meta.name = BILLING_META_NAME;
  meta.content = "true";
  document.head.append(meta);
}
