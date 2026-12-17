// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1BudgetSourceStore,
  createD1OrganizationBillingStore,
} from "@customer-lite/adapter-cloudflare";
import {
  ORGANIZATION_HEADER,
  upgradeEmailsAt,
  type SubscriptionPlan,
  type SubscriptionState,
} from "@customer-lite/core";
import {
  createFakeSubscriptionProcessor,
  type FakeSubscriptionProcessor,
} from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudModeTestEnv, operator } from "./fixture";
import { addMembership, applySessionEnv, asUser, signInUser, type SessionUser } from "./session";
import { budgetBound, clock, envOverrides, subscriptions } from "./worker";

// An organization's subscription through the billing actions on the Worker (ADR 0068), with the
// D1 control plane and the fake subscription processor: only an admin of the organization, by
// session, reaches them, also with no workspace; a workspace admin never does, nor an admin of
// another organization. What the processor reports is recorded here as reconciliation will.

const DAY = 86_400_000;
const LENDING_WINDOW = 17 * DAY;
const store = createD1OrganizationBillingStore(env.CONTROL_DB);
const budgetSources = createD1BudgetSourceStore(env.CONTROL_DB);

const plan = (
  emailsPerMonth: number,
  interval: "month" | "year",
  amountCents: number,
): SubscriptionPlan => ({
  priceId: `price_${emailsPerMonth}_${interval}_${crypto.randomUUID().slice(0, 8)}`,
  emailsPerMonth,
  interval,
  amountCents,
  currency: "usd",
});

let plans: Record<"smallest" | "small" | "base" | "higher" | "annual", SubscriptionPlan>;
let fake: FakeSubscriptionProcessor;

// Tests move the shared clock; each starts from the time it had.
let clockAtStart: number;
afterEach(() => clock.set(clockAtStart));

beforeEach(() => {
  clockAtStart = clock.now();
  Object.assign(envOverrides, cloudModeTestEnv);
  applySessionEnv();
  plans = {
    smallest: plan(5_000, "month", 500),
    small: plan(10_000, "month", 1_000),
    base: plan(20_000, "month", 2_000),
    higher: plan(50_000, "month", 4_500),
    annual: plan(20_000, "year", 20_000),
  };
  fake = createFakeSubscriptionProcessor({ clock, plans: Object.values(plans) });
  subscriptions.current = fake.processor;
  budgetBound.current = true;
});

/** A new user with a workspace of their own, and so the only admin of its organization. */
async function organizationAdmin(name: string) {
  const user = await signInUser(name);
  const created = await asUser(user, "POST", "/api/workspaces", { body: { name: `${name}'s` } });
  expect(created.status).toBe(200);
  const listed = await asUser(user, "GET", "/api/organizations");
  const organization = listed.body.organizations.find((o: { workspaces: Array<{ id: string }> }) =>
    o.workspaces.some((w) => w.id === created.body.id),
  );
  return {
    user,
    workspaceId: created.body.id as string,
    organizationId: organization.id as string,
  };
}

/** The organization's whole billing history, oldest first. */
const oldestFirst = async (organizationId: string) =>
  (await store.billingHistoryOf(organizationId, 1_000)).reverse();

/** Calls a billing action of `organizationId` as `user`. */
const billing = (
  user: SessionUser,
  organizationId: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) =>
  asUser(user, method, `/api/organization/billing${path}`, {
    body,
    headers: { [ORGANIZATION_HEADER]: organizationId },
  });

/** Records the processor's state of the subscription, as reconciliation will. */
async function reconcile(state: SubscriptionState | null) {
  if (state === null) throw new Error("no state");
  await store.recordSubscriptionState(state, {
    readAt: clock.now(),
    lendingWindow: LENDING_WINDOW,
  });
}

/** Subscribes the organization to `p` through its Checkout, and records the subscription. */
async function subscribe(user: SessionUser, organizationId: string, p = plans.base) {
  const started = await billing(user, organizationId, "POST", "/checkout", {
    emailsPerMonth: p.emailsPerMonth,
  });
  expect(started.status).toBe(200);
  const checkoutId = new URL(started.body.url).pathname.slice(1);
  const state = fake.completeCheckout(checkoutId);
  await reconcile(state);
  return state;
}

/** Every billing action, with an input it accepts. */
const ACTIONS: Array<[method: "GET" | "POST", path: string, body?: unknown]> = [
  ["GET", ""],
  ["GET", "/history"],
  ["GET", "/plans"],
  ["POST", "/checkout", { emailsPerMonth: 20_000 }],
  ["POST", "/upgrade/preview", { emailsPerMonth: 50_000 }],
  ["POST", "/upgrade/confirm", { quoteId: "quo_any" }],
  ["POST", "/plan-change", { emailsPerMonth: 10_000 }],
  ["POST", "/plan-change/cancel", {}],
  ["POST", "/portal", {}],
];

const notFound = {
  status: 404,
  body: { error: { code: "not_found", message: "organization not found" } },
};

describe("who reaches an organization's billing", () => {
  it("lists the organizations a user is an admin of, with their workspaces", async () => {
    const ann = await organizationAdmin("org-list-ann");
    const listed = await asUser(ann.user, "GET", "/api/organizations");
    expect(listed).toEqual({
      status: 200,
      body: {
        organizations: [
          {
            id: ann.organizationId,
            name: "org-list-ann's",
            createdAt: expect.any(Number),
            workspaces: [{ id: ann.workspaceId, name: "org-list-ann's", closed: false }],
          },
        ],
      },
    });
  });

  it("lets a user who just signed up and created a workspace subscribe, its standing none until then and after it ended", async () => {
    const eve = await signInUser("paywall-eve");
    expect((await asUser(eve, "GET", "/api/organizations")).body).toEqual({ organizations: [] });
    const created = await asUser(eve, "POST", "/api/workspaces", { body: { name: "eve's" } });
    const [organization] = (await asUser(eve, "GET", "/api/organizations")).body.organizations;
    expect(organization.workspaces).toEqual([
      { id: created.body.id, name: "eve's", closed: false },
    ]);
    const standing = async () =>
      (await billing(eve, organization.id, "GET", "")).body.standing as string;
    expect(await billing(eve, organization.id, "GET", "")).toEqual({
      status: 200,
      body: {
        organizationId: organization.id,
        standing: "none",
        workspaces: 1,
        pendingCheckout: null,
        subscription: null,
        balance: { allowance: null, creditsLeft: 0 },
        creditPack: null,
      },
    });
    const started = await billing(eve, organization.id, "POST", "/checkout", {
      emailsPerMonth: 20_000,
    });
    expect(started.status).toBe(200);
    expect(await standing()).toBe("checkout_pending");
    // The page names the plan the open Checkout is for, so its admin can return to it.
    expect((await billing(eve, organization.id, "GET", "")).body.pendingCheckout).toEqual({
      expiresAt: started.body.expiresAt,
      plan: { emailsPerMonth: 20_000, amountCents: 2000, currency: "usd" },
    });
    const state = fake.completeCheckout(new URL(started.body.url).pathname.slice(1));
    await reconcile(state);
    expect(await standing()).toBe("subscribed");
    // Once it ended, the organization is billed nothing again until it subscribes.
    await fake.processor.cancelSecondSubscription(state.subscriptionId);
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect(await billing(eve, organization.id, "GET", "")).toMatchObject({
      body: { standing: "none", subscription: { status: "ended" } },
    });
  });

  it("refuses an admin of the organization's workspace every billing action, as not found", async () => {
    const ann = await organizationAdmin("ws-admin-ann");
    await subscribe(ann.user, ann.organizationId);
    const calls = fake.calls.length;
    const bob = await signInUser("ws-admin-bob");
    await addMembership(ann.workspaceId, bob.userId, "admin");
    expect(
      (await asUser(bob, "GET", "/api/workspace", { workspace: ann.workspaceId })).status,
    ).toBe(200);
    expect((await asUser(bob, "GET", "/api/organizations")).body).toEqual({ organizations: [] });
    for (const [method, path, body] of ACTIONS) {
      expect(await billing(bob, ann.organizationId, method, path, body), path).toEqual(notFound);
    }
    expect(fake.calls).toHaveLength(calls);
    expect((await oldestFirst(ann.organizationId)).map((e) => e.userId)).toEqual([ann.user.userId]);
  });

  it("never lets the admin of one organization read or change another's", async () => {
    const ann = await organizationAdmin("other-org-ann");
    const carol = await organizationAdmin("other-org-carol");
    await subscribe(ann.user, ann.organizationId);
    const before = await store.billingRecordOf(ann.organizationId);
    const calls = fake.calls.length;
    for (const [method, path, body] of ACTIONS) {
      expect(await billing(carol.user, ann.organizationId, method, path, body), path).toEqual(
        notFound,
      );
    }
    expect(fake.calls).toHaveLength(calls);
    expect(await store.billingRecordOf(ann.organizationId)).toEqual(before);
    expect(await oldestFirst(carol.organizationId)).toEqual([]);
  });

  it("needs the organization header", async () => {
    const ann = await organizationAdmin("no-header-ann");
    for (const [method, path, body] of ACTIONS) {
      const answer = await asUser(ann.user, method, `/api/organization/billing${path}`, { body });
      expect(answer.status, path).toBe(400);
      expect(answer.body.error.issues).toEqual([
        { path: ORGANIZATION_HEADER, message: "required" },
      ]);
    }
  });

  it("lets an organization admin with no workspace reach every billing action", async () => {
    const dave = await signInUser("no-workspace-dave");
    const organizationId = `org_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare(
        "INSERT INTO organizations (id, created_at, name) VALUES (?, 1, 'Dave''s')",
      ).bind(organizationId),
      env.CONTROL_DB.prepare(
        "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, 1)",
      ).bind(organizationId, dave.userId),
    ]);
    expect((await asUser(dave, "GET", "/api/organizations")).body).toEqual({
      organizations: [{ id: organizationId, name: "Dave's", createdAt: 1, workspaces: [] }],
    });
    expect(await billing(dave, organizationId, "GET", "")).toEqual({
      status: 200,
      body: {
        organizationId,
        standing: "none",
        workspaces: 0,
        pendingCheckout: null,
        subscription: null,
        balance: { allowance: null, creditsLeft: 0 },
        creditPack: null,
      },
    });
    await subscribe(dave, organizationId);
    expect((await billing(dave, organizationId, "GET", "")).body.subscription).toMatchObject({
      status: "active",
    });
    expect((await billing(dave, organizationId, "GET", "/plans")).status).toBe(200);
    expect(
      (await billing(dave, organizationId, "POST", "/upgrade/preview", { emailsPerMonth: 50_000 }))
        .status,
    ).toBe(200);
    expect(
      (
        await billing(dave, organizationId, "POST", "/plan-change", {
          emailsPerMonth: 10_000,
        })
      ).status,
    ).toBe(200);
    expect((await billing(dave, organizationId, "POST", "/plan-change/cancel", {})).status).toBe(
      200,
    );
    expect((await billing(dave, organizationId, "POST", "/portal", {})).status).toBe(200);
  });

  it("answers payments_unavailable where the installation sells no subscription", async () => {
    const ann = await organizationAdmin("unavailable-ann");
    subscriptions.current = null;
    for (const [method, path, body] of ACTIONS) {
      expect(
        (await billing(ann.user, ann.organizationId, method, path, body)).body,
        path,
      ).toMatchObject({
        error: { code: "payments_unavailable" },
      });
    }
  });

  it("sells no subscription where the root binds no send budget, to which it would entitle", async () => {
    const ann = await organizationAdmin("no-budget-ann");
    budgetBound.current = false;
    expect(await billing(ann.user, ann.organizationId, "GET", "")).toMatchObject({
      status: 503,
      body: { error: { code: "payments_unavailable" } },
    });
    expect(fake.calls).toEqual([]);
  });

  it("sells no subscription outside cloud mode, even with a processor", async () => {
    const ann = await organizationAdmin("self-hosted-ann");
    delete envOverrides.CUSTOMER_LITE_CLOUD;
    expect((await billing(ann.user, ann.organizationId, "GET", "")).status).toBe(503);
    expect(fake.calls).toEqual([]);
  });
});

describe("the first subscription's Checkout", () => {
  it("starts one Checkout per organization, and answers it again for the same plan", async () => {
    const ann = await organizationAdmin("checkout-ann");
    const input = { emailsPerMonth: 20_000 };
    const first = await billing(ann.user, ann.organizationId, "POST", "/checkout", input);
    expect(first).toEqual({
      status: 200,
      body: {
        url: expect.stringMatching(/^https:\/\/checkout\.fake\.test\//),
        expiresAt: clock.now() + 3_600_000,
      },
    });
    expect(await billing(ann.user, ann.organizationId, "POST", "/checkout", input)).toEqual(first);
    // The server chose the price; the return pages name the organization.
    const orders = fake.calls.filter((c) => c.method === "createSubscriptionCheckout");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.args[0]).toMatchObject({
      reservation: {
        organizationId: ann.organizationId,
        priceId: plans.base.priceId,
        userId: ann.user.userId,
      },
      successUrl: expect.stringContaining(`organization=${ann.organizationId}&checkout=completed`),
    });
    expect(await billing(ann.user, ann.organizationId, "GET", "")).toMatchObject({
      body: { pendingCheckout: { expiresAt: clock.now() + 3_600_000 }, subscription: null },
    });
    expect(await oldestFirst(ann.organizationId)).toEqual([
      expect.objectContaining({
        action: "checkout_started",
        userId: ann.user.userId,
        reference: new URL(first.body.url).pathname.slice(1),
      }),
    ]);
  });

  it("expires the open Checkout before it starts one for another plan, and only once it expired", async () => {
    const ann = await organizationAdmin("checkout-switch-ann");
    const first = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 20_000,
    });
    const firstId = new URL(first.body.url).pathname.slice(1);
    clock.set(clock.now() + 60_000);
    const other = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 50_000,
    });
    expect(other).toEqual({
      status: 200,
      body: {
        url: expect.stringMatching(/^https:\/\/checkout\.fake\.test\//),
        expiresAt: clock.now() + 3_600_000,
      },
    });
    expect(other.body.url).not.toBe(first.body.url);
    // The first can no longer be paid, so only the second can start a subscription.
    expect(await fake.processor.openCheckoutUrl(firstId)).toBeNull();
    expect(() => fake.completeCheckout(firstId)).toThrow();
    expect(fake.calls.map((c) => c.method)).toEqual([
      "plans",
      "createSubscriptionCheckout",
      "plans",
      "expireSubscriptionCheckout",
      "createSubscriptionCheckout",
    ]);
    expect(await billing(ann.user, ann.organizationId, "GET", "")).toMatchObject({
      body: {
        standing: "checkout_pending",
        pendingCheckout: { plan: { emailsPerMonth: 50_000 } },
      },
    });
    // The second plan's Checkout is the open one now: asked again, it answers it.
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/checkout", { emailsPerMonth: 50_000 }),
    ).toEqual(other);
    expect((await oldestFirst(ann.organizationId)).map((e) => [e.action, e.reference])).toEqual([
      ["checkout_started", firstId],
      ["checkout_started", new URL(other.body.url).pathname.slice(1)],
    ]);
  });

  it("starts no Checkout for another plan when the open one was paid before it could be expired", async () => {
    const ann = await organizationAdmin("checkout-switch-paid-ann");
    const first = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 20_000,
    });
    const state = fake.completeCheckout(new URL(first.body.url).pathname.slice(1));
    const other = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 50_000,
    });
    expect(other).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toHaveLength(1);
    // Still pending until its payment is reported, and then subscribed to the plan paid for.
    expect((await billing(ann.user, ann.organizationId, "GET", "")).body.standing).toBe(
      "checkout_pending",
    );
    await reconcile(state);
    expect(await billing(ann.user, ann.organizationId, "GET", "")).toMatchObject({
      body: { standing: "subscribed", subscription: { plan: { emailsPerMonth: 20_000 } } },
    });
  });

  it("switches on the next try when the expiry happened but its answer was lost", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ann = await organizationAdmin("checkout-switch-lost-expiry-ann");
    const first = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 20_000,
    });
    fake.failNext("expireSubscriptionCheckout", "lost");
    const other = { emailsPerMonth: 50_000 };
    expect(await billing(ann.user, ann.organizationId, "POST", "/checkout", other)).toMatchObject({
      status: 502,
      body: { error: { code: "payment_processor_failed" } },
    });
    // It did expire, though no one was told: it can no longer be paid, and nothing else started.
    expect(
      await fake.processor.openCheckoutUrl(new URL(first.body.url).pathname.slice(1)),
    ).toBeNull();
    expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toHaveLength(1);
    expect((await billing(ann.user, ann.organizationId, "POST", "/checkout", other)).status).toBe(
      200,
    );
    expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toHaveLength(2);
  });

  it.each(["unknown", "throw"] as const)(
    "starts nothing when whether the open Checkout expired is not known (%s), and keeps it",
    async (fault) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const ann = await organizationAdmin(`checkout-switch-${fault}-ann`);
      const input = { emailsPerMonth: 20_000 };
      const first = await billing(ann.user, ann.organizationId, "POST", "/checkout", input);
      fake.failNext("expireSubscriptionCheckout", fault);
      const other = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
        emailsPerMonth: 50_000,
      });
      expect(other).toMatchObject({
        status: 502,
        body: { error: { code: "payment_processor_failed" } },
      });
      expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toHaveLength(1);
      // The first stays pending, and its admin can still go back to it.
      expect(await billing(ann.user, ann.organizationId, "POST", "/checkout", input)).toEqual(
        first,
      );
      // Asked again, the expiry is tried again, and the other plan starts once it is confirmed.
      const again = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
        emailsPerMonth: 50_000,
      });
      expect(again.status).toBe(200);
      expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toHaveLength(2);
    },
  );

  it("refuses another plan while the open Checkout's creation has no known answer", async () => {
    const ann = await organizationAdmin("checkout-switch-lost-ann");
    fake.failNext("createSubscriptionCheckout", "lost");
    await billing(ann.user, ann.organizationId, "POST", "/checkout", { emailsPerMonth: 20_000 });
    const other = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 50_000,
    });
    expect(other).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(fake.calls.filter((c) => c.method === "expireSubscriptionCheckout")).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toHaveLength(1);
  });

  it("refuses a plan that is not offered, and a subscribed organization", async () => {
    const ann = await organizationAdmin("checkout-refused-ann");
    const unknown = await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 30_000,
    });
    expect(unknown).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error", issues: [{ path: "emailsPerMonth" }] } },
    });
    await subscribe(ann.user, ann.organizationId);
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/checkout", {
        emailsPerMonth: 20_000,
      }),
    ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
  });

  it("tries a Checkout whose answer was lost again with its attempt, creating only one", async () => {
    const ann = await organizationAdmin("checkout-lost-ann");
    fake.failNext("createSubscriptionCheckout", "lost");
    const input = { emailsPerMonth: 20_000 };
    expect((await billing(ann.user, ann.organizationId, "POST", "/checkout", input)).status).toBe(
      502,
    );
    const again = await billing(ann.user, ann.organizationId, "POST", "/checkout", input);
    expect(again.status).toBe(200);
    const orders = fake.calls.filter((c) => c.method === "createSubscriptionCheckout");
    const attempts = orders.map(
      (c) => (c.args[0] as { reservation: { attemptId: string } }).reservation.attemptId,
    );
    expect(new Set(attempts).size).toBe(1);
  });

  it("lets another Checkout start after the processor refused one", async () => {
    const ann = await organizationAdmin("checkout-refused-processor-ann");
    fake.failNext("createSubscriptionCheckout", "refused");
    const input = { emailsPerMonth: 20_000 };
    expect(await billing(ann.user, ann.organizationId, "POST", "/checkout", input)).toMatchObject({
      status: 502,
      body: { error: { code: "payment_processor_failed" } },
    });
    expect((await billing(ann.user, ann.organizationId, "POST", "/checkout", input)).status).toBe(
      200,
    );
  });

  it("logs no hosted page's URL and no address when the processor fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const ann = await organizationAdmin("checkout-log-ann");
    fake.failNext("createSubscriptionCheckout", "throw");
    await billing(ann.user, ann.organizationId, "POST", "/checkout", {
      emailsPerMonth: 20_000,
    });
    const text = JSON.stringify(logged.mock.calls);
    expect(text).not.toContain("https://");
    expect(text).not.toContain(ann.user.email);
    logged.mockRestore();
  });
});

describe("the billing record", () => {
  it("shows the subscription's plan and renewal, and a renewal whose payment fails", async () => {
    const ann = await organizationAdmin("record-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    expect(await billing(ann.user, ann.organizationId, "GET", "")).toEqual({
      status: 200,
      body: {
        organizationId: ann.organizationId,
        standing: "subscribed",
        workspaces: 1,
        pendingCheckout: null,
        subscription: {
          status: "active",
          plan: { emailsPerMonth: 20_000, amountCents: 2_000, currency: "usd" },
          renewsAt: state.renewsAt,
          endsAtRenewal: false,
          endedAt: null,
          scheduledChange: null,
          awaitingPayment: false,
          failingRenewal: null,
          unpaidInvoices: [],
        },
        // `reconcile` records the subscription only; its allowance is pushed by reconciliation.
        balance: { allowance: null, creditsLeft: 0 },
        creditPack: null,
      },
    });
    const renewal = {
      ...state.invoices[0]!,
      invoiceId: `in_renewal_${crypto.randomUUID().slice(0, 8)}`,
      status: "open" as const,
      paidAt: null,
      paymentFailed: true,
      subscriptionLine: { start: state.renewsAt!, end: state.renewsAt! + 31 * DAY },
    };
    await reconcile({ ...state, status: "payment_due", invoices: [...state.invoices, renewal] });
    expect(
      (await billing(ann.user, ann.organizationId, "GET", "")).body.subscription,
    ).toMatchObject({
      status: "payment_due",
      awaitingPayment: true,
      failingRenewal: { lendingEndsAt: state.renewsAt! + LENDING_WINDOW },
      unpaidInvoices: [
        { kind: "renewal", status: "open", paymentFailed: true, periodStart: state.renewsAt },
      ],
    });
    // Once the subscription ended, the invoice stays open and nothing awaits or lends.
    const endedAt = state.renewsAt! + 12 * DAY;
    await reconcile({
      ...state,
      status: "ended",
      renewsAt: null,
      endedAt,
      invoices: [...state.invoices, renewal],
    });
    expect((await billing(ann.user, ann.organizationId, "GET", "")).body).toMatchObject({
      standing: "none",
      subscription: {
        status: "ended",
        endedAt,
        awaitingPayment: false,
        failingRenewal: null,
        unpaidInvoices: [
          { kind: "renewal", status: "open", paymentFailed: true, periodStart: state.renewsAt },
        ],
      },
    });
  });

  it("lists the billing history newest first, with the acting admin, and no stored ID or processor reference", async () => {
    const ann = await organizationAdmin("history-ann");
    expect((await billing(ann.user, ann.organizationId, "GET", "/history")).body).toEqual({
      entries: [],
    });
    await subscribe(ann.user, ann.organizationId);
    clock.set(clock.now() + 1_000);
    expect(
      (
        await billing(ann.user, ann.organizationId, "POST", "/plan-change", {
          emailsPerMonth: 10_000,
        })
      ).status,
    ).toBe(200);
    clock.set(clock.now() + 1_000);
    expect((await billing(ann.user, ann.organizationId, "POST", "/portal", {})).status).toBe(200);
    const answer = (await billing(ann.user, ann.organizationId, "GET", "/history")).body;
    expect(answer.entries).toEqual([
      {
        action: "portal_opened",
        at: expect.any(Number),
        by: { userId: ann.user.userId, email: ann.user.email },
      },
      {
        action: "plan_change_scheduled",
        at: expect.any(Number),
        by: { userId: ann.user.userId, email: ann.user.email },
      },
      {
        action: "checkout_started",
        at: expect.any(Number),
        by: { userId: ann.user.userId, email: ann.user.email },
      },
    ]);
    // A stored entry's ID and reference are made of the processor's: neither is answered.
    const stored = await oldestFirst(ann.organizationId);
    const text = JSON.stringify(answer);
    for (const entry of stored) {
      expect(text).not.toContain(entry.id);
      if (entry.reference !== null) expect(text).not.toContain(entry.reference);
    }
  });

  it("answers what the send budget has left: the allowance period and the credits", async () => {
    const ann = await organizationAdmin("balance-ann");
    expect(
      (
        await operator("PUT", `/operator/organizations/${ann.organizationId}/email-allowance`, {
          allowance: 30,
        })
      ).body,
    ).toMatchObject({ push: "pushed" });
    expect(
      (
        await operator("POST", `/operator/organizations/${ann.organizationId}/credits`, {
          idempotencyKey: "balance-k",
          amount: 7,
        })
      ).body,
    ).toMatchObject({ push: "pushed" });
    expect((await billing(ann.user, ann.organizationId, "GET", "")).body.balance).toEqual({
      allowance: {
        source: "operator",
        emails: 30,
        left: 30,
        start: expect.any(Number),
        end: expect.any(Number),
      },
      creditsLeft: 7,
    });
  });

  it("lists the plans on offer by their terms, without the processor's price IDs", async () => {
    const ann = await organizationAdmin("plans-ann");
    const listed = await billing(ann.user, ann.organizationId, "GET", "/plans");
    expect(listed.body.plans).toContainEqual({
      emailsPerMonth: 50_000,
      amountCents: 4_500,
      currency: "usd",
    });
    expect(JSON.stringify(listed.body)).not.toContain("price_");
  });
});

describe("upgrades", () => {
  it("previews an upgrade with the emails the grant adds, then confirms it once", async () => {
    const ann = await organizationAdmin("upgrade-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    const third = Math.floor((state.renewsAt! - clock.now()) / 3);
    clock.advance(2 * third);
    const preview = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    expect(preview.status).toBe(200);
    const left = (state.renewsAt! - clock.now()) / (state.renewsAt! - state.invoices[0]!.paidAt!);
    expect(preview.body).toMatchObject({
      plan: { emailsPerMonth: 50_000 },
      currency: "usd",
      effectiveAt: clock.now(),
      expiresAt: clock.now() + 3_600_000,
    });
    // ADR 0068: the difference times the share of the period left, rounded down, as the grant's
    // own function computes it.
    const sources = await budgetSources.allowanceSourcesOf(ann.organizationId);
    expect(preview.body.emailsAdded).toBe(
      upgradeEmailsAt(sources!.subscription!, 50_000, clock.now()),
    );
    expect(Math.abs(preview.body.emailsAdded - 30_000 * left)).toBeLessThan(2);
    const confirm = () =>
      billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", {
        quoteId: preview.body.quoteId,
      });
    expect(await confirm()).toEqual({
      status: 200,
      body: { status: "submitted", paymentStatus: "paid", paymentUrl: null },
    });
    expect(await confirm()).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    const facts = (await budgetSources.allowanceSourcesOf(ann.organizationId))?.subscription;
    expect(facts?.invoices).toContainEqual(
      expect.objectContaining({ upgrade: expect.objectContaining({ prorationAt: clock.now() }) }),
    );
    expect(
      (await oldestFirst(ann.organizationId)).filter((e) => e.action === "upgrade_confirmed"),
    ).toEqual([
      expect.objectContaining({ userId: ann.user.userId, reference: expect.any(String) }),
    ]);
    expect(fake.calls.filter((c) => c.method === "confirmUpgrade").map((c) => c.args[0])).toEqual([
      expect.objectContaining({ quoteId: preview.body.quoteId }),
    ]);
  });

  /**
   * A subscribed organization with a quote to upgrade to 50,000 emails ten days in, and what a
   * verified event does once the upgrade is paid: the processor's state recorded, then the
   * allowance pushed, by a resync, whose answers are kept.
   */
  async function upgradeQuoted(name: string) {
    const ann = await organizationAdmin(name);
    const state = await subscribe(ann.user, ann.organizationId);
    const pushes: unknown[] = [];
    const recordStateAndPush = async () => {
      await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
      const resync = await operator("POST", "/operator/budget-sources/resync", {
        organizationId: ann.organizationId,
      });
      pushes.push(resync.body);
    };
    await recordStateAndPush();
    clock.advance(10 * DAY);
    const preview = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    expect(preview.status).toBe(200);
    const confirm = () =>
      billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", {
        quoteId: preview.body.quoteId,
      });
    /** The allowance the budget holds, which every push before was answered as pushed. */
    const allowance = async () => {
      for (const p of pushes) expect(p).toMatchObject({ results: [{ push: "pushed" }] });
      return (await billing(ann.user, ann.organizationId, "GET", "")).body.balance.allowance;
    };
    const upgraded = { source: "paid", emails: 20_000 + preview.body.emailsAdded };
    return { recordStateAndPush, confirm, allowance, upgraded };
  }

  it("pushes the upgraded allowance when the paid upgrade's event is reconciled before the confirmation records its invoice", async () => {
    const u = await upgradeQuoted("upgrade-event-first-ann");
    // The event is reconciled while the confirmation waits on the processor's answer.
    const confirmUpgrade = fake.processor.confirmUpgrade.bind(fake.processor);
    subscriptions.current = {
      ...fake.processor,
      confirmUpgrade: async (quote) => {
        const outcome = await confirmUpgrade(quote);
        await u.recordStateAndPush();
        return outcome;
      },
    };
    expect(await u.confirm()).toMatchObject({
      status: 200,
      body: { status: "submitted", paymentStatus: "paid" },
    });
    expect(await u.allowance()).toMatchObject(u.upgraded);
  });

  it("pushes the upgraded allowance when the paid upgrade's event is reconciled after the confirmation records its invoice", async () => {
    const u = await upgradeQuoted("upgrade-event-after-ann");
    expect(await u.confirm()).toMatchObject({ status: 200, body: { status: "submitted" } });
    await u.recordStateAndPush();
    expect(await u.allowance()).toMatchObject(u.upgraded);
  });

  it("pushes the upgraded allowance when a confirmation whose answer was lost is tried again after the event", async () => {
    const u = await upgradeQuoted("upgrade-event-lost-ann");
    fake.failNext("confirmUpgrade", "lost");
    expect((await u.confirm()).status).toBe(502);
    // The charge was paid at once, and its event reconciled before the admin tries again.
    await u.recordStateAndPush();
    expect(await u.allowance()).toMatchObject({ source: "paid", emails: 20_000 });
    expect(await u.confirm()).toMatchObject({ status: 200, body: { status: "submitted" } });
    expect(await u.allowance()).toMatchObject(u.upgraded);
  });

  it("records the upgrade's invoice when its confirmation is tried again after a lost answer", async () => {
    const ann = await organizationAdmin("upgrade-lost-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    fake.settings.upgradePayment = "pending";
    const preview = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    fake.failNext("confirmUpgrade", "lost");
    const body = { quoteId: preview.body.quoteId };
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", body),
    ).toMatchObject({ status: 502, body: { error: { code: "payment_processor_failed" } } });
    // Reconciliation reads its invoice awaiting payment before the admin tries again.
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    const again = await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", body);
    expect(again).toEqual({
      status: 200,
      body: {
        status: "submitted",
        paymentStatus: "pending",
        paymentUrl: expect.stringMatching(/^https:\/\/invoice\.fake\.test\//),
      },
    });
    const facts = (await budgetSources.allowanceSourcesOf(ann.organizationId))?.subscription;
    expect(facts?.invoices.filter((i) => i.upgrade !== null)).toHaveLength(1);
    // While that invoice awaits payment, another upgrade is refused.
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
        emailsPerMonth: 50_000,
      }),
    ).toMatchObject({ status: 409 });
  });

  it("records a paid upgrade's invoice when its lost confirmation is tried again after reconciliation moved the price", async () => {
    const ann = await organizationAdmin("upgrade-lost-paid-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    const preview = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    fake.failNext("confirmUpgrade", "lost");
    const body = { quoteId: preview.body.quoteId };
    expect(
      (await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", body)).status,
    ).toBe(502);
    // The charge was paid at once: reconciliation records the subscription on the new price.
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    // Past the quote's hour, the admin tries again and the processor answers as the first time.
    clock.advance(2 * 3_600_000);
    expect(await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", body)).toEqual({
      status: 200,
      body: { status: "submitted", paymentStatus: "paid", paymentUrl: null },
    });
    const facts = (await budgetSources.allowanceSourcesOf(ann.organizationId))?.subscription;
    expect(facts?.invoices.filter((i) => i.upgrade !== null)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "confirmUpgrade")).toHaveLength(2);
  });

  it("shows an upgrade whose payment failed as awaiting payment, not as a failing renewal", async () => {
    const ann = await organizationAdmin("upgrade-failed-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    fake.settings.upgradePayment = "pending";
    const preview = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", {
      quoteId: preview.body.quoteId,
    });
    const read = await fake.processor.subscriptionState(state.subscriptionId);
    await reconcile({
      ...read!,
      invoices: read!.invoices.map((i) =>
        i.status === "open" ? { ...i, paymentFailed: true } : i,
      ),
    });
    expect(
      (await billing(ann.user, ann.organizationId, "GET", "")).body.subscription,
    ).toMatchObject({
      awaitingPayment: true,
      failingRenewal: null,
      unpaidInvoices: [{ kind: "upgrade", status: "open", paymentFailed: true }],
    });
  });

  it("refuses an upgrade while a plan change is scheduled, and to a plan that is not higher", async () => {
    const ann = await organizationAdmin("upgrade-scheduled-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
        emailsPerMonth: 10_000,
      }),
    ).toMatchObject({ status: 400, body: { error: { code: "validation_error" } } });
    await billing(ann.user, ann.organizationId, "POST", "/plan-change", {
      emailsPerMonth: 10_000,
    });
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
        emailsPerMonth: 50_000,
      }),
    ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
  });

  it("refuses to confirm a quote whose allowance period has ended, or once a change is scheduled", async () => {
    const ann = await organizationAdmin("upgrade-period-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    // A quote priced ten minutes before the period ends expires with it.
    clock.set(state.renewsAt! - 10 * 60_000);
    const late = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    expect(late.body.expiresAt).toBe(state.renewsAt);
    clock.set(state.renewsAt!);
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", {
        quoteId: late.body.quoteId,
      }),
    ).toMatchObject({ status: 409 });
    // Back in the period: a change scheduled after the preview refuses the confirmation.
    clock.set(state.renewsAt! - DAY);
    const quote = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    await reconcile({
      ...state,
      scheduledChange: { priceId: plans.small.priceId, at: state.renewsAt! },
    });
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/upgrade/confirm", {
        quoteId: quote.body.quoteId,
      }),
    ).toMatchObject({ status: 409 });
    expect(fake.calls.filter((c) => c.method === "confirmUpgrade")).toEqual([]);
  });

  it("lets only the admin who asked for a quote confirm it", async () => {
    const ann = await organizationAdmin("upgrade-own-ann");
    await subscribe(ann.user, ann.organizationId);
    const erin = await signInUser("upgrade-own-erin");
    await env.CONTROL_DB.prepare(
      "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, 1)",
    )
      .bind(ann.organizationId, erin.userId)
      .run();
    const preview = await billing(ann.user, ann.organizationId, "POST", "/upgrade/preview", {
      emailsPerMonth: 50_000,
    });
    expect(
      await billing(erin, ann.organizationId, "POST", "/upgrade/confirm", {
        quoteId: preview.body.quoteId,
      }),
    ).toMatchObject({ status: 404 });
  });
});

describe("scheduled plan changes and the portal", () => {
  it("schedules a downgrade for the end of the period, answers it again, and cancels it", async () => {
    const ann = await organizationAdmin("schedule-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    const downgrade = { emailsPerMonth: 10_000 };
    const scheduled = await billing(
      ann.user,
      ann.organizationId,
      "POST",
      "/plan-change",
      downgrade,
    );
    expect(scheduled).toEqual({
      status: 200,
      body: {
        scheduledChange: {
          plan: { emailsPerMonth: 10_000, amountCents: 1_000, currency: "usd" },
          at: state.renewsAt,
        },
      },
    });
    await reconcile(await fake.processor.subscriptionState(state.subscriptionId));
    expect(await billing(ann.user, ann.organizationId, "POST", "/plan-change", downgrade)).toEqual(
      scheduled,
    );
    expect(
      (await billing(ann.user, ann.organizationId, "GET", "")).body.subscription,
    ).toMatchObject({
      plan: { emailsPerMonth: 20_000 },
      scheduledChange: { plan: { emailsPerMonth: 10_000 }, at: state.renewsAt },
    });
    // Another plan replaces it, as the processor does.
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/plan-change", {
        emailsPerMonth: 5_000,
      }),
    ).toMatchObject({
      status: 200,
      body: { scheduledChange: { plan: { emailsPerMonth: 5_000 } } },
    });
    const cancel = () => billing(ann.user, ann.organizationId, "POST", "/plan-change/cancel", {});
    expect(await cancel()).toEqual({ status: 200, body: { cancelled: true } });
    expect(await cancel()).toEqual({ status: 200, body: { cancelled: false } });
    // The test clock stands still, so the entries share their instant: compared in any order.
    // Scheduling the downgrade twice is recorded once; the one replacing it once more.
    const history = await oldestFirst(ann.organizationId);
    expect(history.map((e) => e.action).sort()).toEqual([
      "checkout_started",
      "plan_change_cancelled",
      "plan_change_scheduled",
      "plan_change_scheduled",
    ]);
    expect(new Set(history.map((e) => e.userId))).toEqual(new Set([ann.user.userId]));
  });

  it("offers, sells, and schedules monthly plans only, refusing the current plan and an upgrade", async () => {
    const ann = await organizationAdmin("monthly-only-ann");
    const listed = await billing(ann.user, ann.organizationId, "GET", "/plans");
    expect(
      listed.body.plans
        .map((p: { emailsPerMonth: number }) => p.emailsPerMonth)
        .sort((a: number, b: number) => a - b),
    ).toEqual([5_000, 10_000, 20_000, 50_000]);
    expect(listed.body.plans[0]).not.toHaveProperty("interval");
    // An interval is no input: the annual plan the processor also offers is not sold.
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/checkout", {
        emailsPerMonth: 20_000,
        interval: "year",
      }),
    ).toMatchObject({ status: 400 });
    await subscribe(ann.user, ann.organizationId);
    for (const emailsPerMonth of [20_000, 50_000]) {
      expect(
        await billing(ann.user, ann.organizationId, "POST", "/plan-change", { emailsPerMonth }),
      ).toMatchObject({ status: 400 });
    }
    expect(fake.calls.filter((c) => c.method === "schedulePlanChange")).toEqual([]);
  });

  it("opens the customer portal for a subscribed organization, back to its billing page", async () => {
    const ann = await organizationAdmin("portal-ann");
    expect(await billing(ann.user, ann.organizationId, "POST", "/portal", {})).toMatchObject({
      status: 409,
    });
    await subscribe(ann.user, ann.organizationId);
    const opened = await billing(ann.user, ann.organizationId, "POST", "/portal", {});
    expect(opened).toEqual({
      status: 200,
      body: { url: expect.stringMatching(/^https:\/\/portal\.fake\.test\//) },
    });
    const call = fake.calls.find((c) => c.method === "createPortalSession");
    expect(call?.args[1]).toEqual(
      expect.stringContaining(`/billing?organization=${ann.organizationId}`),
    );
    expect(await oldestFirst(ann.organizationId)).toContainEqual(
      expect.objectContaining({
        action: "portal_opened",
        userId: ann.user.userId,
        reference: expect.any(String),
      }),
    );
  });
});

describe("refusals and processor failures", () => {
  it("refuses a sale whose price the processor offers with terms other than the recorded ones", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const ann = await organizationAdmin("price-conflict-ann");
    await store.recordPrice({ ...plans.base, emailsPerMonth: 25_000 }, clock.now());
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/checkout", {
        emailsPerMonth: 20_000,
      }),
    ).toMatchObject({ status: 502, body: { error: { code: "payment_processor_failed" } } });
    expect(fake.calls.filter((c) => c.method === "createSubscriptionCheckout")).toEqual([]);
    expect(JSON.stringify(logged.mock.calls)).toContain(plans.base.priceId);
  });

  it("refuses to answer a Checkout that completed before its subscription is recorded, and drops an expired one", async () => {
    const ann = await organizationAdmin("checkout-completed-ann");
    const input = { emailsPerMonth: 20_000 };
    const started = await billing(ann.user, ann.organizationId, "POST", "/checkout", input);
    fake.completeCheckout(new URL(started.body.url).pathname.slice(1));
    expect(await billing(ann.user, ann.organizationId, "POST", "/checkout", input)).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    clock.set(started.body.expiresAt);
    expect(
      (await billing(ann.user, ann.organizationId, "GET", "")).body.pendingCheckout,
    ).toBeNull();
  });

  it("refuses to schedule a change of a subscription cancelled to end at renewal", async () => {
    const ann = await organizationAdmin("schedule-ending-ann");
    const state = await subscribe(ann.user, ann.organizationId);
    await reconcile({ ...state, endsAtRenewal: true });
    expect(
      await billing(ann.user, ann.organizationId, "POST", "/plan-change", {
        emailsPerMonth: 10_000,
      }),
    ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(fake.calls.filter((c) => c.method === "schedulePlanChange")).toEqual([]);
  });

  it("records no history when the processor refuses, fails, or does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ann = await organizationAdmin("failures-ann");
    await subscribe(ann.user, ann.organizationId);
    const before = await oldestFirst(ann.organizationId);
    const calls: Array<[Parameters<FakeSubscriptionProcessor["failNext"]>[0], string, unknown]> = [
      ["schedulePlanChange", "/plan-change", { emailsPerMonth: 10_000 }],
      ["cancelScheduledPlanChange", "/plan-change/cancel", {}],
      ["createPortalSession", "/portal", {}],
    ];
    for (const [method, path, body] of calls) {
      for (const fault of ["refused", "unknown", "throw"] as const) {
        fake.failNext(method, fault);
        expect(
          await billing(ann.user, ann.organizationId, "POST", path, body),
          `${path} ${fault}`,
        ).toMatchObject({ status: 502, body: { error: { code: "payment_processor_failed" } } });
      }
    }
    expect(await oldestFirst(ann.organizationId)).toEqual(before);
  });

  it("sells no subscription, and keeps the API up, when the root's subscription sales option throws", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const ann = await organizationAdmin("option-throws-ann");
    subscriptions.current = new Error("misconfigured");
    expect((await billing(ann.user, ann.organizationId, "GET", "")).body).toMatchObject({
      error: { code: "payments_unavailable" },
    });
    expect((await asUser(ann.user, "GET", "/api/organizations")).status).toBe(200);
    expect(JSON.stringify(logged.mock.calls)).toContain("subscription sales option threw");
  });
});
