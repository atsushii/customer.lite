// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  effectiveAllowanceAt,
  type ActionDeps,
  type AllowancePush,
  type EndpointAction,
  type SubscriptionInvoice,
  type SubscriptionPlan,
  type SubscriptionProcessor,
  type SubscriptionState,
  type WorkspaceBudgetControl,
} from "@customer-lite/core";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createD1BudgetSourceStore, createD1OrganizationBillingStore } from "../src/index";

// Subscription reconciliation on the D1 control plane (ADR 0068): the payment webhook's verified
// subscription events, read back from a fake processor, recorded by the D1 billing store, and
// pushed to a recording budget from the D1 budget sources. A repeated or reordered event changes
// nothing beyond what its read gives; an event never touches another organization.

const db = env.CONTROL_DB;
const webhook = actions.find((a) => a.name === "paymentEvents.receive") as EndpointAction;
const request = { headers: {}, body: "{}" };

const DAY = 86_400_000;
const T0 = Date.UTC(2027, 3, 20, 9);
const T1 = Date.UTC(2027, 4, 20, 9);
const LENDING_WINDOW = 17 * DAY;

const uniqueId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

async function seedOrganization(): Promise<string> {
  const organizationId = uniqueId("org");
  const workspaceId = uniqueId("wsp");
  await db.batch([
    db.prepare("INSERT INTO organizations (id, created_at) VALUES (?, 0)").bind(organizationId),
    db.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(workspaceId),
    db
      .prepare("INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)")
      .bind(workspaceId, organizationId),
  ]);
  return organizationId;
}

const paidInvoice = (
  priceId: string,
  change: Partial<SubscriptionInvoice> = {},
): SubscriptionInvoice => ({
  invoiceId: uniqueId("in"),
  priceId,
  status: "paid",
  paidAt: T0,
  markedUncollectibleAt: null,
  voidedAt: null,
  paymentFailed: false,
  reversedAt: null,
  subscriptionLine: { start: T0, end: T1 },
  ...change,
});

function stateOf(
  organizationId: string,
  priceId: string,
  change: Partial<SubscriptionState> = {},
): SubscriptionState {
  return {
    organizationId,
    customerId: uniqueId("cus"),
    subscriptionId: uniqueId("sub"),
    status: "active",
    collectionHalted: false,
    priceId,
    billingCycleAnchor: T0,
    startedAt: T0,
    renewsAt: T1,
    endsAtRenewal: false,
    endedAt: null,
    invoices: [paidInvoice(priceId)],
    ...change,
  };
}

/** A recorded plan of `emails` a month. */
async function planOf(emails: number): Promise<SubscriptionPlan> {
  const plan: SubscriptionPlan = {
    priceId: uniqueId("price"),
    emailsPerMonth: emails,
    interval: "month",
    amountCents: emails / 10,
    currency: "usd",
  };
  await createD1OrganizationBillingStore(db).recordPrice(plan, T0);
  return plan;
}

/**
 * The webhook wired to the D1 stores, a processor whose subscriptions read as `states` holds them
 * (a read waits for `gates` when one is set), and a budget that records each push.
 */
function wiring() {
  let now = T0 + DAY;
  const states = new Map<string, SubscriptionState>();
  const gates = new Map<string, Promise<SubscriptionState>>();
  const reads: string[] = [];
  const cancelled: string[] = [];
  const pushes: { organizationId: string; push: AllowancePush }[] = [];
  const processor = {
    name: "fake",
    readWebhook: async () => ({ kind: "ignored" }),
    async subscriptionState(id: string) {
      reads.push(id);
      return (await gates.get(id)) ?? states.get(id) ?? null;
    },
    async cancelSecondSubscription(id: string) {
      cancelled.push(id);
    },
  } as unknown as SubscriptionProcessor;
  const budget = {
    async pushAllowance(organizationId, push) {
      pushes.push({ organizationId, push });
      return { outcome: "applied" };
    },
  } as Partial<WorkspaceBudgetControl> as WorkspaceBudgetControl;
  const budgetSources = createD1BudgetSourceStore(db);
  const deps = {
    clock: { now: () => now },
    creditSales: null,
    creditGrants: null,
    organizationBilling: {
      available: true,
      processor,
      store: createD1OrganizationBillingStore(db),
      returnOrigin: "https://app.example.test",
      lendingWindow: LENDING_WINDOW,
      budgetSources,
      budget,
    },
  } as unknown as ActionDeps;
  /** Delivers a verified event about `subscriptionId`. */
  const deliver = (subscriptionId: string) => {
    processor.readWebhook = async () => ({ kind: "subscription_changed", subscriptionId });
    return webhook.handler({ deps, params: { processor: "fake" } }, request);
  };
  const pushesOf = (organizationId: string) =>
    pushes.filter((p) => p.organizationId === organizationId).map((p) => p.push);
  const sourcesOf = (organizationId: string) => budgetSources.allowanceSourcesOf(organizationId);
  return {
    states,
    gates,
    reads,
    cancelled,
    deliver,
    pushesOf,
    sourcesOf,
    now: () => now,
    advance: (ms: number) => (now += ms),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("subscription reconciliation on D1", () => {
  it("pushes the paid allowance the recorded subscription gives, to its organization only", async () => {
    const w = wiring();
    const [x, y] = [await seedOrganization(), await seedOrganization()];
    const plan = await planOf(20_000);
    const state = stateOf(x, plan.priceId);
    w.states.set(state.subscriptionId, state);

    expect(await w.deliver(state.subscriptionId)).toEqual({
      status: 200,
      body: { outcome: "reconciled" },
    });
    expect(w.pushesOf(x)).toEqual([
      expect.objectContaining({ source: "paid", emails: 20_000, start: T0, end: T1 }),
    ]);
    expect(w.pushesOf(y)).toEqual([]);
    expect((await w.sourcesOf(y))?.subscription).toBeNull();
  });

  it("changes nothing on a repeated event beyond pushing the same allowance again", async () => {
    const w = wiring();
    const x = await seedOrganization();
    const plan = await planOf(20_000);
    const state = stateOf(x, plan.priceId);
    w.states.set(state.subscriptionId, state);

    await w.deliver(state.subscriptionId);
    const recorded = await w.sourcesOf(x);
    w.advance(1000);
    await w.deliver(state.subscriptionId);

    expect(await w.sourcesOf(x)).toEqual(recorded);
    const [first, second] = w.pushesOf(x);
    const { version: v1, ...allowance1 } = first as AllowancePush;
    const { version: v2, ...allowance2 } = second as AllowancePush;
    expect(allowance2).toEqual(allowance1);
    expect(v2).toBeGreaterThan(v1);
  });

  it("keeps the newer read when an older read finishes last, as events delivered out of order do", async () => {
    const w = wiring();
    const x = await seedOrganization();
    const plan = await planOf(20_000);
    const paid = stateOf(x, plan.priceId);
    // The same subscription, read while its first invoice still awaited payment, and before its
    // billing cycle anchor was reported as it is now.
    const awaiting: SubscriptionState = {
      ...paid,
      status: "incomplete",
      billingCycleAnchor: T0 - DAY,
      startedAt: T0 - DAY,
      invoices: [{ ...paid.invoices[0]!, status: "open", paidAt: null }],
    };
    let releaseOlder!: (state: SubscriptionState) => void;
    w.gates.set(paid.subscriptionId, new Promise((resolve) => (releaseOlder = resolve)));

    // The older event's read starts first and is held; the newer one reads and records.
    const older = w.deliver(paid.subscriptionId);
    await vi.waitFor(() => expect(w.reads).toHaveLength(1));
    w.advance(1000);
    w.gates.delete(paid.subscriptionId);
    w.states.set(paid.subscriptionId, paid);
    await w.deliver(paid.subscriptionId);
    const afterNewer = await w.sourcesOf(x);
    releaseOlder(awaiting);
    expect(await older).toMatchObject({ status: 200 });

    // What the newer read replaced stays, and so does the allowance it gives. The older read may
    // add a once-per-invoice record (a lending window end), which only matters while an invoice
    // awaits payment, and this one is paid.
    const sources = await w.sourcesOf(x);
    expect(sources?.subscription?.billingCycleAnchor).toBe(T0);
    expect(sources?.subscription?.invoices.map((i) => i.paidAt)).toEqual([T0]);
    expect(effectiveAllowanceAt(sources!, w.now())).toEqual(
      effectiveAllowanceAt(afterNewer!, w.now()),
    );
    expect(w.pushesOf(x).at(-1)).toEqual(
      expect.objectContaining({ source: "paid", emails: 20_000, start: T0, end: T1 }),
    );
  });

  it("acknowledges a subscription naming an organization this installation does not have, recording, pushing, and cancelling nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const w = wiring();
    const plan = await planOf(20_000);
    const state = stateOf(`org_${crypto.randomUUID().slice(0, 8)}`, plan.priceId);
    w.states.set(state.subscriptionId, state);
    expect(await w.deliver(state.subscriptionId)).toEqual({
      status: 200,
      body: { outcome: "unattributed" },
    });
    expect(await w.deliver(state.subscriptionId)).toMatchObject({ status: 200 });
    expect(w.pushesOf(state.organizationId)).toEqual([]);
    expect(w.cancelled).toEqual([]);
    const { results } = await db
      .prepare("SELECT 1 FROM organization_subscriptions WHERE subscription_id = ?")
      .bind(state.subscriptionId)
      .all();
    expect(results).toEqual([]);
  });

  it("records nothing and pushes nothing for a subscription that reads as another organization's", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = wiring();
    const [x, y] = [await seedOrganization(), await seedOrganization()];
    const plan = await planOf(20_000);
    const state = stateOf(x, plan.priceId);
    w.states.set(state.subscriptionId, state);
    await w.deliver(state.subscriptionId);
    const xBefore = await w.sourcesOf(x);

    // The processor now reads it with organization Y written on it.
    w.states.set(state.subscriptionId, { ...state, organizationId: y });
    expect(await w.deliver(state.subscriptionId)).toMatchObject({ status: 500 });

    expect((await w.sourcesOf(y))?.subscription).toBeNull();
    expect(await w.sourcesOf(x)).toEqual(xBefore);
    expect(w.pushesOf(y)).toEqual([]);
    expect(w.pushesOf(x)).toHaveLength(1);
  });

  it("cancels and refunds a second subscription, which grants nothing", async () => {
    const w = wiring();
    const x = await seedOrganization();
    const [plan, bigger] = [await planOf(20_000), await planOf(50_000)];
    const first = stateOf(x, plan.priceId);
    const second = stateOf(x, bigger.priceId);
    w.states.set(first.subscriptionId, first);
    w.states.set(second.subscriptionId, second);

    await w.deliver(first.subscriptionId);
    expect(await w.deliver(second.subscriptionId)).toEqual({
      status: 200,
      body: { outcome: "second_subscription" },
    });
    // A later event about it cancels again, which the processor answers as done.
    await w.deliver(second.subscriptionId);

    expect(w.cancelled).toEqual([second.subscriptionId, second.subscriptionId]);
    expect(w.pushesOf(x).map((p) => p.emails)).toEqual([20_000, 20_000, 20_000]);
  });

  it("cancels and refunds a second subscription first read after it was cancelled", async () => {
    const w = wiring();
    const x = await seedOrganization();
    const [plan, bigger] = [await planOf(20_000), await planOf(50_000)];
    const first = stateOf(x, plan.priceId);
    // Charged, then cancelled before its first event was processed.
    const second = stateOf(x, bigger.priceId, {
      status: "ended",
      endedAt: T0 + DAY / 2,
      renewsAt: null,
    });
    w.states.set(first.subscriptionId, first);
    w.states.set(second.subscriptionId, second);

    await w.deliver(first.subscriptionId);
    expect(await w.deliver(second.subscriptionId)).toEqual({
      status: 200,
      body: { outcome: "second_subscription" },
    });
    expect(w.cancelled).toEqual([second.subscriptionId]);
    expect(w.pushesOf(x).map((p) => p.emails)).toEqual([20_000, 20_000]);
  });

  it("ends the paid allowance at a subscription's end read from an event", async () => {
    const w = wiring();
    const x = await seedOrganization();
    const plan = await planOf(20_000);
    const endedAt = T0 + DAY / 2;
    // A processor that reports the end time with a status other than ended.
    const ended = stateOf(x, plan.priceId, { status: "payment_due", endedAt, renewsAt: null });
    w.states.set(ended.subscriptionId, ended);

    expect(await w.deliver(ended.subscriptionId)).toMatchObject({ status: 200 });
    expect(w.pushesOf(x)).toEqual([expect.objectContaining({ source: "paid", end: endedAt })]);
  });
});
