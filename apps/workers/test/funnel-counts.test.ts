// SPDX-License-Identifier: AGPL-3.0-only
import { ORGANIZATION_HEADER, type PaymentWebhook } from "@customer-lite/core";
import {
  createFakeSubscriptionProcessor,
  type FakeSubscriptionProcessor,
} from "@customer-lite/testing-contracts";
import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudModeTestEnv, postJson } from "./fixture";
import { applySessionEnv, asUser, newEmail, signInUser, type SessionUser } from "./session";
import {
  budgetBound,
  clock,
  envOverrides,
  funnelCounts,
  isolateEnv,
  subscriptions,
} from "./worker";

// The sign-up funnel counts on the managed service's Worker (ADR 0080): each step counted once
// where the server sees it, from the sign-in page to the subscription's first payment; nothing
// else is counted; and a count that throws changes no answer.

const ORIGIN = "https://api.test";
const PLAN = {
  priceId: `price_funnel_${crypto.randomUUID().slice(0, 8)}`,
  emailsPerMonth: 20_000,
  interval: "month" as const,
  amountCents: 2_000,
  currency: "usd" as const,
};

let fake: FakeSubscriptionProcessor;
/** What the fake processor's webhook reads as, for the payment event a test posts. */
let nextEvent: PaymentWebhook = { kind: "ignored" };

beforeEach(() => {
  Object.assign(envOverrides, cloudModeTestEnv);
  applySessionEnv();
  fake = createFakeSubscriptionProcessor({ clock, plans: [PLAN] });
  fake.processor.readWebhook = async () => nextEvent;
  subscriptions.current = fake.processor;
  budgetBound.current = true;
  funnelCounts.steps.length = 0;
  funnelCounts.throws = false;
});

afterEach(() => {
  subscriptions.current = null;
  budgetBound.current = false;
  funnelCounts.throws = false;
  funnelCounts.unresolvable = false;
  vi.restoreAllMocks();
});

/** A browser's top-level navigation. */
const navigate = (path: string) =>
  SELF.fetch(`${ORIGIN}${path}`, {
    headers: { accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
  });

/** The user's new workspace's organization, of which they are the only admin. */
async function createWorkspace(user: SessionUser): Promise<string> {
  const created = await asUser(user, "POST", "/api/workspaces", { body: { name: "Funnel" } });
  expect(created.status).toBe(200);
  return created.body.organizationId as string;
}

const checkout = (user: SessionUser, organizationId: string) =>
  asUser(user, "POST", "/api/organization/billing/checkout", {
    body: { emailsPerMonth: PLAN.emailsPerMonth },
    headers: { [ORGANIZATION_HEADER]: organizationId },
  });

/** Pays the Checkout at `url` and posts the processor's event about its subscription. */
async function pay(url: string) {
  const state = fake.completeCheckout(new URL(url).pathname.slice(1));
  nextEvent = { kind: "subscription_changed", subscriptionId: state.subscriptionId };
  return state.subscriptionId;
}

const subscriptionEvent = () => postJson("/payment-events/fake-subscriptions", {});

describe("the sign-up funnel", () => {
  it("counts each step of one sign-up once, in order", async () => {
    expect((await navigate("/sign-in")).status).toBe(200);
    const user = await signInUser("funnel");
    const organizationId = await createWorkspace(user);
    const started = await checkout(user, organizationId);
    expect(started.status).toBe(200);
    // The pending Checkout answered again starts none.
    expect((await checkout(user, organizationId)).status).toBe(200);
    await pay(started.body.url);
    expect(await subscriptionEvent()).toEqual({ status: 200, body: { outcome: "reconciled" } });
    // The processor sends its events more than once; the first payment is counted once.
    expect((await subscriptionEvent()).status).toBe(200);
    expect(funnelCounts.steps).toEqual([
      "sign_in_page_served",
      "sign_in_started",
      "account_created",
      "workspace_created",
      "checkout_started",
      "subscription_active",
    ]);
  });

  it("counts no other page, file, or request for the sign-in page that is not a browser's navigation", async () => {
    await navigate("/workflows");
    await navigate("/");
    await SELF.fetch(`${ORIGIN}/sign-in`, { headers: { accept: "*/*" } });
    // A crawler or link preview, which sends no fetch metadata, and a browser's prefetch.
    await SELF.fetch(`${ORIGIN}/sign-in`, { headers: { accept: "text/html" } });
    await SELF.fetch(`${ORIGIN}/sign-in`, {
      headers: {
        accept: "text/html",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        "sec-purpose": "prefetch",
      },
    });
    await SELF.fetch(`${ORIGIN}/assets/app.css`);
    expect(funnelCounts.steps).toEqual([]);
    // As the router matches it: any case, a trailing slash.
    await navigate("/Sign-In/");
    expect(funnelCounts.steps).toEqual(["sign_in_page_served"]);
  });

  it("serves every step all the same when counting throws, logging no address", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    funnelCounts.throws = true;
    expect((await navigate("/sign-in")).status).toBe(200);
    const email = newEmail("funnel-down");
    const user = await signInUser("funnel-down", email);
    const organizationId = await createWorkspace(user);
    const started = await checkout(user, organizationId);
    expect(started.status).toBe(200);
    await pay(started.body.url);
    expect(await subscriptionEvent()).toEqual({ status: 200, body: { outcome: "reconciled" } });
    expect(funnelCounts.steps).toEqual([]);
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("the funnel step subscription_active was not counted");
    expect(logged).not.toContain(email);
  });

  it("serves the sign-in page, sign-in, and the API when the counts cannot be built, logging the setting once", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    funnelCounts.unresolvable = true;
    // One environment for both, as on the platform, where it is logged once.
    isolateEnv.shared = true;
    expect((await navigate("/sign-in")).status).toBe(200);
    expect((await navigate("/sign-in")).status).toBe(200);
    const refusals = log.mock.calls
      .flat()
      .filter((line) => typeof line === "string" && line.includes("counting no funnel step"));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain("FUNNEL_COUNTS is not bound in this test");
    isolateEnv.shared = false;
    const user = await signInUser("funnel-unbuilt");
    await createWorkspace(user);
    expect(funnelCounts.steps).toEqual([]);
  });
});
