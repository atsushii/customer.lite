// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1BudgetSourceStore,
  createD1OrganizationBillingStore,
} from "@customer-lite/adapter-cloudflare";
import {
  ORGANIZATION_HEADER,
  type SubscriptionPlan,
  type SubscriptionState,
} from "@customer-lite/core";
import {
  createFakeSubscriptionProcessor,
  type FakeSubscriptionProcessor,
} from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, cloudModeTestEnv, mcp, seedIsolationFixture, type TestProject } from "./fixture";
import { applyGrantEnv, grantFor, refreshed } from "./grants";
import { asUser, signInUser, type SessionUser } from "./session";
import { budgetBound, clock, creditSales, envOverrides, subscriptions } from "./worker";

// ADR 0076 on the whole Worker in cloud mode: a project API key or an OAuth grant reaches a
// project only while its organization is in a paid period, by the subscription facts its paid
// allowance is computed from (ADR 0068), on REST and MCP alike; no key is created for an
// organization in none; keys and grants are still revoked after a lapse; and an organization in
// none buys no credit pack (amendment of 2026-12-06). Outside cloud mode, every other test file
// runs as before.

const DAY = 86_400_000;
const LENDING_WINDOW = 17 * DAY;
const store = createD1OrganizationBillingStore(env.CONTROL_DB);
const budgetSources = createD1BudgetSourceStore(env.CONTROL_DB);

let plan: SubscriptionPlan;
let fake: FakeSubscriptionProcessor;
let clockAtStart: number;
afterEach(() => clock.set(clockAtStart));

beforeEach(() => {
  clockAtStart = clock.now();
  applyGrantEnv();
  Object.assign(envOverrides, cloudModeTestEnv);
  plan = {
    priceId: `price_base_${crypto.randomUUID().slice(0, 8)}`,
    emailsPerMonth: 20_000,
    interval: "month",
    amountCents: 2_000,
    currency: "usd",
  };
  fake = createFakeSubscriptionProcessor({ clock, plans: [plan] });
  subscriptions.current = fake.processor;
  budgetBound.current = true;
});

interface Organization {
  organizationId: string;
  project: TestProject;
}

/** A workspace of `user`'s own, in a new organization they are the only admin of, with a key. */
async function organizationOf(user: SessionUser, name: string): Promise<Organization> {
  const created = await asUser(user, "POST", "/api/workspaces", { body: { name } });
  expect(created.status).toBe(200);
  const listed = await asUser(user, "GET", "/api/organizations");
  const organization = listed.body.organizations.find((o: { workspaces: Array<{ id: string }> }) =>
    o.workspaces.some((w) => w.id === created.body.id),
  );
  return {
    organizationId: organization.id,
    project: {
      workspaceId: created.body.id,
      projectId: created.body.projectId,
      apiKey: "",
      keyId: "",
    },
  };
}

/** Creates a key of the organization's project as its admin; the answer. */
const createKey = (user: SessionUser, o: Organization) =>
  asUser(user, "POST", "/api/api-keys", { project: o.project.projectId, body: {} });

/** The organization's project with a key, once it may have one. */
async function withKey(user: SessionUser, o: Organization): Promise<TestProject> {
  const created = await createKey(user, o);
  expect(created.status).toBe(200);
  return { ...o.project, apiKey: created.body.secret, keyId: created.body.key.id };
}

async function reconcile(state: SubscriptionState | null) {
  if (state === null) throw new Error("no state");
  await store.recordSubscriptionState(state, {
    readAt: clock.now(),
    lendingWindow: LENDING_WINDOW,
  });
}

/** Subscribes the organization through its Checkout, paid; the subscription's state. */
async function subscribe(user: SessionUser, o: Organization) {
  const started = await asUser(user, "POST", "/api/organization/billing/checkout", {
    body: { emailsPerMonth: plan.emailsPerMonth },
    headers: { [ORGANIZATION_HEADER]: o.organizationId },
  });
  expect(started.status).toBe(200);
  const state = fake.completeCheckout(new URL(started.body.url).pathname.slice(1));
  await reconcile(state);
  return state!;
}

const readCustomers = (holder: { apiKey: string }) => api(holder, "GET", "/api/customers");
const readByMcp = (holder: { apiKey: string }) =>
  mcp(holder, "tools/call", { name: "customers_list", arguments: {} });

const refused = { status: 402, body: { error: { code: "subscription_required" } } };

/** Whether an MCP tool call was refused as subscription_required. */
function refusedOnMcp(answer: Awaited<ReturnType<typeof mcp>>): boolean {
  return (
    answer.body.result?.isError === true &&
    JSON.stringify(answer.body.result.structuredContent ?? answer.body.result.content).includes(
      "subscription_required",
    )
  );
}

describe("one user in a paid organization and an unpaid one", () => {
  it("reaches only the paid one's project, by key and by grant, on REST and MCP", async () => {
    const ann = await signInUser("paid-access-ann");
    const paid = await organizationOf(ann, "Paid");
    const unpaid = await organizationOf(ann, "Unpaid");
    await subscribe(ann, paid);

    const paidKey = await withKey(ann, paid);
    expect((await readCustomers(paidKey)).status).toBe(200);
    expect((await readByMcp(paidKey)).body.result.isError).toBeFalsy();
    const grant = await grantFor(ann, paid.project, ["read", "write"]);
    expect((await readByMcp(grant)).body.result.isError).toBeFalsy();

    // No key for the unpaid organization, and no consent to a grant on it.
    expect(await createKey(ann, unpaid)).toMatchObject(refused);
    await expect(grantFor(ann, unpaid.project, ["read"])).rejects.toThrow(
      "consent refused: subscription_required",
    );
  });

  it("refuses a key the unpaid organization holds from before, on REST and MCP", async () => {
    const ann = await signInUser("paid-access-key");
    const o = await organizationOf(ann, "Lapsing");
    const state = await subscribe(ann, o);
    const key = await withKey(ann, o);
    fake.endNow(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect(await readCustomers(key)).toMatchObject(refused);
    expect(refusedOnMcp(await readByMcp(key))).toBe(true);
    // Revoking it still works.
    const revoked = await asUser(ann, "POST", `/api/api-keys/${key.keyId}/revoke`, {
      project: o.project.projectId,
    });
    expect(revoked.status).toBe(200);
    expect((await readCustomers(key)).status).toBe(401);
  });
});

describe("a pending first payment", () => {
  it("gives no key: a Checkout started and not paid is no paid period", async () => {
    const ann = await signInUser("paid-access-pending");
    const o = await organizationOf(ann, "Pending");
    const started = await asUser(ann, "POST", "/api/organization/billing/checkout", {
      body: { emailsPerMonth: plan.emailsPerMonth },
      headers: { [ORGANIZATION_HEADER]: o.organizationId },
    });
    expect(started.status).toBe(200);
    expect(await createKey(ann, o)).toMatchObject(refused);
  });
});

describe("an operator's allowance or credits alone", () => {
  it("give no API access", async () => {
    const ann = await signInUser("paid-access-operator");
    const o = await organizationOf(ann, "Operator");
    await budgetSources.setEmailAllowance(o.organizationId, 50_000, clock.now());
    expect(await createKey(ann, o)).toMatchObject(refused);
  });
});

describe("a period cancelled to end at renewal", () => {
  it("serves an existing grant until the period ends, then refuses it; it is still revoked", async () => {
    const ann = await signInUser("paid-access-cancel");
    const o = await organizationOf(ann, "Cancelling");
    const state = await subscribe(ann, o);
    const grant = await grantFor(ann, o.project, ["read"]);
    fake.cancelAtRenewal(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect((await readByMcp(grant)).body.result.isError).toBeFalsy();
    // The processor ends it at the period's end.
    const periodEnd = (await fake.processor.subscriptionState(state.subscriptionId))!.renewsAt!;
    clock.set(periodEnd);
    fake.endNow(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect(refusedOnMcp(await readByMcp(grant))).toBe(true);
    // Disconnecting it from the dashboard still works.
    const revoked = await asUser(ann, "POST", `/api/grants/${grant.grantId}/revoke`);
    expect(revoked.status).toBe(200);
    expect((await readByMcp(grant)).status).toBe(401);
  });
});

describe("a renewal awaiting payment", () => {
  it("keeps API access within its lending window, and not after it", async () => {
    const ann = await signInUser("paid-access-renewal");
    const o = await organizationOf(ann, "Renewing");
    const state = await subscribe(ann, o);
    const key = await withKey(ann, o);
    const renewsAt = (await fake.processor.subscriptionState(state.subscriptionId))!.renewsAt!;
    clock.set(renewsAt + 1);
    fake.openRenewal(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect((await readCustomers(key)).status).toBe(200);
    // The configured window (the processor's retry period plus three days, ADR 0068) runs from
    // the renewed period's start, and ends it.
    clock.set(renewsAt + LENDING_WINDOW - 1);
    expect((await readCustomers(key)).status).toBe(200);
    clock.set(renewsAt + LENDING_WINDOW);
    expect(await readCustomers(key)).toMatchObject(refused);
  });
});

describe("a grant whose organization's period ended", () => {
  it("is refused at refresh, and refreshes again once a new subscription is paid", async () => {
    const ann = await signInUser("paid-access-refresh");
    const o = await organizationOf(ann, "Refreshing");
    const state = await subscribe(ann, o);
    const grant = await grantFor(ann, o.project, ["read"]);
    fake.endNow(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    await expect(refreshed(grant)).rejects.toThrow("invalid_grant");
    await subscribe(ann, o);
    const again = await refreshed(grant);
    expect((await readByMcp(again)).body.result.isError).toBeFalsy();
  });
});

describe("outside cloud mode", () => {
  it("reaches a project whose workspace has no organization or subscription, as before", async () => {
    delete envOverrides.CUSTOMER_LITE_CLOUD;
    const { p1 } = await seedIsolationFixture();
    expect((await readCustomers(p1)).status).toBe(200);
    // The same project in cloud mode is refused: its workspace has no organization in a paid period.
    Object.assign(envOverrides, cloudModeTestEnv);
    expect(await readCustomers(p1)).toMatchObject(refused);
  });

  it("connects and serves a grant on a workspace in no paid period, as before", async () => {
    delete envOverrides.CUSTOMER_LITE_CLOUD;
    const ann = await signInUser("paid-access-self-hosted");
    const o = await organizationOf(ann, "Self-hosted");
    const grant = await grantFor(ann, o.project, ["read"]);
    expect((await readByMcp(grant)).body.result.isError).toBeFalsy();
    expect((await readByMcp(await refreshed(grant))).body.result.isError).toBeFalsy();
  });
});

describe("credit packs", () => {
  /** Sells packs through a processor that counts the checkouts it starts. */
  function sellPacks() {
    const reached = { checkouts: 0 };
    creditSales.current = {
      packCredits: 10_000,
      processor: {
        name: "fake_packs",
        createCheckout: async () => {
          reached.checkouts += 1;
          return {
            status: "created",
            url: "https://pay.example.test/c",
            checkoutId: `chk_${crypto.randomUUID()}`,
            expiresAt: clock.now() + 3_600_000,
          };
        },
        expireCheckout: async () => ({ status: "ended" }),
        readWebhook: async () => ({ kind: "ignored" }),
        paymentReversal: async () => null,
      },
    };
    return reached;
  }

  const buy = (user: SessionUser, o: Organization) =>
    asUser(user, "POST", "/api/organization/credits/checkout", {
      headers: { [ORGANIZATION_HEADER]: o.organizationId },
      body: { packs: 1 },
    });

  it("are sold to an organization in a paid period, and not once its subscription ended", async () => {
    const reached = sellPacks();
    const ann = await signInUser("paid-credits-ann");
    const o = await organizationOf(ann, "Topping up");
    const state = await subscribe(ann, o);
    expect(await buy(ann, o)).toMatchObject({ status: 200, body: { packs: 1 } });
    expect(reached.checkouts).toBe(1);
    fake.endNow(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect(await buy(ann, o)).toMatchObject(refused);
    expect(reached.checkouts).toBe(1);
  });

  it("are not sold, nor the processor asked, to an organization that never paid or whose first payment is pending", async () => {
    const reached = sellPacks();
    const ann = await signInUser("paid-credits-never");
    const o = await organizationOf(ann, "Never paid");
    expect(await buy(ann, o)).toMatchObject(refused);
    const started = await asUser(ann, "POST", "/api/organization/billing/checkout", {
      body: { emailsPerMonth: plan.emailsPerMonth },
      headers: { [ORGANIZATION_HEADER]: o.organizationId },
    });
    expect(started.status).toBe(200);
    expect(await buy(ann, o)).toMatchObject(refused);
    expect(reached.checkouts).toBe(0);
  });
});
