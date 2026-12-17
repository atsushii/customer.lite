// SPDX-License-Identifier: AGPL-3.0-only
import { createD1OrganizationBillingStore } from "@customer-lite/adapter-cloudflare";
import type { SubscriptionPlan } from "@customer-lite/core";
import { env } from "cloudflare:test";
import { subscriptionLendingWindow } from "./worker";

// An organization in a paid period for workspaces the isolation fixture made, which have none, so
// their project keys reach them in cloud mode (ADR 0076): one subscription on an annual plan whose
// first year, paid, started at the beginning of the current UTC month, as reconciliation records
// it. Placeholder references only.

/** Puts the workspaces in a new organization in a paid period; its ID. */
export async function inPaidOrganization(...workspaceIds: string[]): Promise<string> {
  const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const organizationId = `org_paid_${run}`;
  const now = Date.now();
  const today = new Date(now);
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1);
  const end = Date.UTC(today.getUTCFullYear() + 1, today.getUTCMonth(), 1);
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare("INSERT INTO organizations (id, created_at) VALUES (?, ?)").bind(
      organizationId,
      start,
    ),
    ...workspaceIds.map((workspaceId) =>
      env.CONTROL_DB.prepare(
        "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
      ).bind(workspaceId, organizationId),
    ),
  ]);
  const store = createD1OrganizationBillingStore(env.CONTROL_DB);
  const plan: SubscriptionPlan = {
    priceId: `price_fixture_${run}`,
    emailsPerMonth: 20_000,
    interval: "year",
    amountCents: 20_000,
    currency: "usd",
  };
  await store.recordPrice(plan, start);
  const recorded = await store.recordSubscriptionState(
    {
      organizationId,
      customerId: `cus_${run}`,
      subscriptionId: `sub_${run}`,
      status: "active",
      collectionHalted: false,
      priceId: plan.priceId,
      billingCycleAnchor: start,
      startedAt: start,
      renewsAt: end,
      endsAtRenewal: false,
      endedAt: null,
      invoices: [
        {
          invoiceId: `in_${run}`,
          priceId: plan.priceId,
          status: "paid",
          paidAt: start,
          markedUncollectibleAt: null,
          voidedAt: null,
          paymentFailed: false,
          reversedAt: null,
          subscriptionLine: { start, end },
        },
      ],
    },
    { readAt: now, lendingWindow: subscriptionLendingWindow },
  );
  if (recorded.outcome !== "recorded") throw new Error(`not recorded: ${recorded.outcome}`);
  return organizationId;
}
