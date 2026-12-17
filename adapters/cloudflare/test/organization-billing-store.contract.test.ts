// SPDX-License-Identifier: AGPL-3.0-only
import { describeOrganizationBillingStore } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createD1BudgetSourceStore, createD1OrganizationBillingStore } from "../src/index";

const db = env.CONTROL_DB;
const uniqueId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

async function seedOrganization() {
  const organizationId = uniqueId("org");
  const workspaceId = uniqueId("wsp");
  const userId = uniqueId("usr");
  const iso = new Date(0).toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
         VALUES (?, '', ?, 1, ?, ?)`,
      )
      .bind(userId, `${userId}@example.test`, iso, iso),
    db.prepare("INSERT INTO organizations (id, created_at) VALUES (?, 0)").bind(organizationId),
    db.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(workspaceId),
    db
      .prepare("INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)")
      .bind(workspaceId, organizationId),
    db
      .prepare(
        "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, 0)",
      )
      .bind(organizationId, userId),
  ]);
  return { organizationId, workspaceId, userId };
}

describeOrganizationBillingStore("D1", () => ({
  store: createD1OrganizationBillingStore(db),
  budgetSources: createD1BudgetSourceStore(db),
  seedOrganization,
}));

const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 20, 9);

describe("the D1 organization billing store, across migration 0026", () => {
  it("reads a subscription an older Worker wrote without a start by its anchor, still refusing a second one", async () => {
    const store = createD1OrganizationBillingStore(db);
    const { organizationId } = await seedOrganization();
    const plan = {
      priceId: uniqueId("price"),
      emailsPerMonth: 20_000,
      interval: "month" as const,
      amountCents: 1_500,
      currency: "usd" as const,
    };
    await store.recordPrice(plan, T0);
    // As the Worker before the migration inserts it: every column but the start.
    await db
      .prepare(
        `INSERT INTO organization_subscriptions
           (subscription_id, organization_id, customer_id, second_subscription, status, price_id,
            billing_cycle_anchor, renews_at, ends_at_renewal, ended_at, read_at)
         VALUES (?, ?, ?, 0, 'active', ?, ?, ?, 0, NULL, ?)`,
      )
      .bind(uniqueId("sub"), organizationId, uniqueId("cus"), plan.priceId, T0, T0 + 31 * DAY, T0)
      .run();
    const second = {
      organizationId,
      customerId: uniqueId("cus"),
      subscriptionId: uniqueId("sub"),
      status: "ended" as const,
      collectionHalted: false,
      priceId: plan.priceId,
      billingCycleAnchor: T0 + DAY,
      startedAt: T0 + DAY,
      renewsAt: null,
      endsAtRenewal: false,
      endedAt: T0 + 2 * DAY,
      invoices: [],
    };
    expect(
      await store.recordSubscriptionState(second, { readAt: T0 + 3 * DAY, lendingWindow: DAY }),
    ).toEqual({
      outcome: "second_subscription",
    });
  });
});
