// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actions,
  recordableSubscriptionState,
  noOrganizationBilling,
  noFunnelCounts,
  type ActionDeps,
  type AllowancePush,
  type CreditCheckoutStore,
  type CreditGrantStore,
  type CreditSales,
  type NewCreditGrant,
  type EndpointAction,
  type FunnelCounts,
  type FunnelStep,
  type OrganizationBilling,
  type OrganizationBillingStore,
  type PaymentWebhook,
  type SubscriptionInvoice,
  type SubscriptionProcessor,
  type SubscriptionAllowanceFacts,
  type SubscriptionState,
  type SystemMail,
  type WorkspaceBudgetControl,
} from "../src/index";
import { createMemoryBudgetSourceStore } from "../src/testing";

/**
 * Credit sales with the processor, whose recorded checkouts hold `chk_1`, one pack of 10,000
 * credits for `org_x`; a webhook never records a checkout, so its store throws then.
 */
const creditSalesWith = (processor: Partial<CreditSales["processor"]>): CreditSales => {
  const unused = async () => {
    throw new Error("a webhook recorded a checkout");
  };
  return {
    processor: processor as CreditSales["processor"],
    packCredits: 10_000,
    returnOrigin: "https://app.example.test",
    checkouts: {
      record: unused,
      openOfOrganizationsWithNoOpenWorkspace: unused,
      find: async (processorName: string, checkoutId: string) =>
        processorName === "fake" && checkoutId === "chk_1"
          ? {
              processor: "fake",
              checkoutId,
              organizationId: "org_x",
              packs: 1,
              credits: 10_000,
              expiresAt: T0,
            }
          : null,
    } as unknown as CreditCheckoutStore,
    alerts: { raise: unused },
  };
};

// Subscription reconciliation on the payment webhook (ADR 0068, "Entitlements change only through
// verified payment events"): a verified event about a subscription re-reads it from the processor,
// never applying the event's payload, checks it, records it for the organization written on it at
// Checkout, cancels and refunds a second subscription, and pushes that organization's allowance.
// What cannot be verified, read, or attributed entitles nothing, and is sent again where that helps.

const webhook = actions.find((a) => a.name === "paymentEvents.receive") as EndpointAction;
const request = { headers: { "x-signature": "sig" }, body: '{"id":"evt_1"}' };

const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 20, 9);
const T1 = Date.UTC(2027, 1, 20, 9);
const NOW = T0 + DAY;
const LENDING_WINDOW = 17 * DAY;
/** The buyer's address, which no log line or answer may carry. */
const BUYER_EMAIL = "buyer@example.test";

const invoice = (change: Partial<SubscriptionInvoice> = {}): SubscriptionInvoice => ({
  invoiceId: "in_1",
  priceId: "price_20k",
  status: "paid",
  paidAt: T0,
  markedUncollectibleAt: null,
  voidedAt: null,
  paymentFailed: false,
  reversedAt: null,
  subscriptionLine: { start: T0, end: T1 },
  ...change,
});

const stateOf = (change: Partial<SubscriptionState> = {}): SubscriptionState => ({
  organizationId: "org_wsp_x",
  customerId: "cus_x",
  subscriptionId: "sub_x",
  status: "active",
  collectionHalted: false,
  priceId: "price_20k",
  billingCycleAnchor: T0,
  startedAt: T0,
  renewsAt: T1,
  endsAtRenewal: false,
  endedAt: null,
  invoices: [invoice()],
  ...change,
});

type Recorded = Awaited<ReturnType<OrganizationBillingStore["recordSubscriptionState"]>>;

/**
 * A processor whose webhook reads as `event` and whose subscriptions read as `states` say (a
 * function throws, as an unreachable processor does), a store that answers `recorded`, and a
 * budget that records each push, with the organizations of workspaces `wsp_x` and `wsp_y`.
 */
function fixture(options: {
  event?: PaymentWebhook;
  states?: Record<string, SubscriptionState | null | (() => never)>;
  recorded?: Recorded | (() => never);
  cancelFails?: boolean;
  budgetFails?: boolean;
  /** Advances the clock while the processor reads, to show which time is the read's. */
  readTakes?: number;
  /** What the control plane recorded of the organization's subscription, as the push reads it. */
  recordedFacts?: SubscriptionAllowanceFacts;
  /** A mailer that throws, as no mailer should. */
  mailerThrows?: boolean;
  /** The funnel counts (ADR 0080); none, the default. */
  funnel?: FunnelCounts;
}) {
  let now = NOW;
  const reads: string[] = [];
  const records: { state: SubscriptionState; readAt: number; lendingWindow: number }[] = [];
  const cancelled: string[] = [];
  const pushes: { organizationId: string; push: AllowancePush }[] = [];
  const processor = {
    name: "fake",
    readWebhook: async () => options.event ?? { kind: "ignored" },
    async subscriptionState(subscriptionId: string) {
      reads.push(subscriptionId);
      now += options.readTakes ?? 0;
      const state = options.states?.[subscriptionId] ?? null;
      return typeof state === "function" ? state() : state;
    },
    async cancelSecondSubscription(subscriptionId: string) {
      if (options.cancelFails === true) throw new Error("the processor did not answer");
      cancelled.push(subscriptionId);
    },
  } as unknown as SubscriptionProcessor;
  const marked = new Set<string>();
  const store = {
    async recordSubscriptionState(state, read) {
      const recorded = options.recorded ?? { outcome: "recorded", firstPaid: false };
      if (typeof recorded === "function") return recorded();
      records.push({ state, ...read });
      return recorded;
    },
    async markInvoiceMail(organizationId, invoiceId, mail) {
      const key = `${organizationId}:${invoiceId}:${mail}`;
      if (marked.has(key)) return false;
      marked.add(key);
      return true;
    },
    async releaseInvoiceMail(organizationId, invoiceId, mail) {
      marked.delete(`${organizationId}:${invoiceId}:${mail}`);
    },
  } as Partial<OrganizationBillingStore> as OrganizationBillingStore;
  const { store: budgetSources } = createMemoryBudgetSourceStore(["wsp_x", "wsp_y"]);
  if (options.recordedFacts !== undefined) {
    const facts = options.recordedFacts;
    const read = budgetSources.allowanceSourcesOf.bind(budgetSources);
    budgetSources.allowanceSourcesOf = async (id) => {
      const sources = await read(id);
      return sources === null ? null : { ...sources, subscription: facts };
    };
  }
  const mails: SystemMail[] = [];
  const admins: Record<string, string[]> = {
    org_wsp_x: ["ada@admins.test", "bob@admins.test"],
    org_wsp_y: ["eve@other.test"],
  };
  const budget = {
    async pushAllowance(organizationId, push) {
      if (options.budgetFails === true) throw new Error("the budget did not answer");
      pushes.push({ organizationId, push });
      return { outcome: "applied" };
    },
  } as Partial<WorkspaceBudgetControl> as WorkspaceBudgetControl;
  const billing: OrganizationBilling = {
    available: true,
    processor,
    store,
    returnOrigin: "https://app.example.test",
    lendingWindow: LENDING_WINDOW,
    budgetSources,
    budget,
    notices: {
      controlStore: { organizationAdminAddressesOf: async (id) => admins[id] ?? [] },
      mailer: {
        async send(mail) {
          if (options.mailerThrows === true) throw new Error(`no mailer for ${mail.to}`);
          mails.push(mail);
          return { status: "accepted", providerMessageId: "m" };
        },
      },
      appOrigin: "https://app.example.test",
      alerts: { raise: async () => {} },
    },
  };
  const deps = (
    organizationBilling: OrganizationBilling = billing,
    creditSales: CreditSales | null = null,
    creditGrants: CreditGrantStore | null = null,
  ) =>
    ({
      clock: { now: () => now },
      creditSales,
      creditGrants,
      organizationBilling,
      funnelCounts: options.funnel ?? noFunnelCounts,
    }) as unknown as ActionDeps;
  const receive = (d = deps(), name = "fake") =>
    webhook.handler({ deps: d, params: { processor: name } }, request);
  return { receive, deps, processor, reads, records, cancelled, pushes, mails };
}

const event = (subscriptionId = "sub_x"): PaymentWebhook => ({
  kind: "subscription_changed",
  subscriptionId,
});

afterEach(() => vi.restoreAllMocks());

describe("a verified subscription event", () => {
  it("re-reads the subscription, records it with the read's time and the lending window, and pushes its organization's allowance", async () => {
    const f = fixture({ event: event(), states: { sub_x: stateOf() }, readTakes: 5 });
    await expect(f.receive()).resolves.toEqual({ status: 200, body: { outcome: "reconciled" } });
    expect(f.reads).toEqual(["sub_x"]);
    // The read's time is taken before the read, so a read that started later is the newer one.
    expect(f.records).toEqual([{ state: stateOf(), readAt: NOW, lendingWindow: LENDING_WINDOW }]);
    expect(f.pushes.map((p) => p.organizationId)).toEqual(["org_wsp_x"]);
    // Pushed after the read finished, with a version taken then.
    expect(f.pushes[0]?.push.version).toBe(NOW + 5);
  });

  it("is served where the installation sells subscriptions and no credits", async () => {
    const f = fixture({ event: event(), states: { sub_x: stateOf() } });
    await expect(f.receive(f.deps(), "other")).resolves.toMatchObject({ status: 404 });
    await expect(f.receive()).resolves.toMatchObject({ status: 200 });
  });

  it("grants a credit purchase that the processor subscriptions are sold with reads", async () => {
    const purchase = { checkoutId: "chk_1", paymentReference: "pay_1", packs: 1, paidAt: T0 };
    const f = fixture({ event: { kind: "credits_purchased", purchase } });
    const grants: NewCreditGrant[] = [];
    const creditGrants: CreditGrantStore = {
      grant: async (grant) => {
        grants.push(grant);
        return "granted";
      },
      purchaseGrantOf: async () => null,
      raiseVoidedUnits: async () => {
        throw new Error("nothing is voided here");
      },
    };
    const unused = async () => {
      throw new Error("the credit sales' processor was used");
    };
    const creditSales = creditSalesWith({
      name: "fake",
      createCheckout: unused,
      readWebhook: unused,
    });
    await expect(f.receive(f.deps(undefined, creditSales, creditGrants))).resolves.toEqual({
      status: 200,
      body: { outcome: "granted" },
    });
    expect(grants).toEqual([
      expect.objectContaining({
        organizationId: "org_x",
        amount: 10_000,
        idempotencyKey: "purchase:fake:chk_1",
      }),
    ]);
  });

  it("reads every event with the processor subscriptions are sold with, never the credit sales' one", async () => {
    const f = fixture({ event: event(), states: { sub_x: stateOf() } });
    const unused = async () => {
      throw new Error("the credit sales' processor was used");
    };
    const creditProcessor = { ...f.processor, readWebhook: unused, subscriptionState: unused };
    const d = f.deps(undefined, creditSalesWith(creditProcessor));
    await expect(f.receive(d)).resolves.toEqual({ status: 200, body: { outcome: "reconciled" } });
    expect(f.reads).toEqual(["sub_x"]);
  });

  it("answers payments_unavailable where nothing sells subscriptions, so the event is sent again later", async () => {
    const f = fixture({ event: event(), states: { sub_x: stateOf() } });
    const d = f.deps(noOrganizationBilling, creditSalesWith(f.processor));
    await expect(f.receive(d)).resolves.toMatchObject({
      status: 503,
      body: { error: { code: "payments_unavailable" } },
    });
    expect(f.reads).toEqual([]);
    expect(f.pushes).toEqual([]);
  });

  it("acknowledges and ignores an event of an unknown type, reading nothing", async () => {
    const f = fixture({ event: { kind: "ignored" }, states: { sub_x: stateOf() } });
    await expect(f.receive()).resolves.toEqual({ status: 200, body: { outcome: "ignored" } });
    expect(f.reads).toEqual([]);
    expect(f.pushes).toEqual([]);
  });

  it("refuses an unverified request, reading nothing", async () => {
    const f = fixture({ event: { kind: "refused" }, states: { sub_x: stateOf() } });
    await expect(f.receive()).resolves.toMatchObject({ status: 401 });
    expect(f.reads).toEqual([]);
  });
});

describe("the funnel count of a subscription becoming active (ADR 0080)", () => {
  const counting = () => {
    const counted: Array<{ step: FunnelStep; at: number }> = [];
    return {
      counted,
      funnel: { count: (step: FunnelStep, at: number) => void counted.push({ step, at }) },
    };
  };

  it("counts subscription_active, with no identifier, when the read recorded the organization's first paid invoice", async () => {
    const { counted, funnel } = counting();
    const f = fixture({
      event: event(),
      states: { sub_x: stateOf() },
      recorded: { outcome: "recorded", firstPaid: true },
      funnel,
    });
    await expect(f.receive()).resolves.toMatchObject({ status: 200 });
    expect(counted).toEqual([{ step: "subscription_active", at: NOW }]);
  });

  it("counts nothing for a read that recorded no first payment, or a second subscription", async () => {
    const { counted, funnel } = counting();
    for (const recorded of [
      { outcome: "recorded", firstPaid: false },
      { outcome: "second_subscription" },
    ] as const) {
      const f = fixture({ event: event(), states: { sub_x: stateOf() }, recorded, funnel });
      await expect(f.receive()).resolves.toMatchObject({ status: 200 });
    }
    expect(counted).toEqual([]);
  });

  it("still reconciles and pushes when counting throws, logging only the step", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: { sub_x: stateOf() },
      recorded: { outcome: "recorded", firstPaid: true },
      funnel: {
        count: () => {
          throw new Error(`no counts for ${BUYER_EMAIL}`);
        },
      },
    });
    await expect(f.receive()).resolves.toEqual({ status: 200, body: { outcome: "reconciled" } });
    expect(f.pushes.map((p) => p.organizationId)).toEqual(["org_wsp_x"]);
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("subscription_active");
    expect(logged).not.toContain(BUYER_EMAIL);
  });
});

describe("failing closed", () => {
  it("answers payment_processor_failed when the subscription cannot be read, recording and pushing nothing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: {
        sub_x: () => {
          throw new Error(`unreachable for ${BUYER_EMAIL}`);
        },
      },
    });
    await expect(f.receive()).resolves.toMatchObject({
      status: 502,
      body: { error: { code: "payment_processor_failed" } },
    });
    expect(f.records).toEqual([]);
    expect(f.pushes).toEqual([]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(BUYER_EMAIL);
  });

  it("acknowledges a subscription the processor does not attribute to this service, entitling nothing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({ event: event("sub_foreign"), states: {} });
    await expect(f.receive()).resolves.toEqual({ status: 200, body: { outcome: "unattributed" } });
    expect(f.records).toEqual([]);
    expect(f.pushes).toEqual([]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("sub_foreign"));
  });

  it.each<[string, SubscriptionState]>([
    ["another subscription than the event's", stateOf({ subscriptionId: "sub_other" })],
    ["no organization", stateOf({ organizationId: "" })],
    ["ended with no end time", stateOf({ status: "ended", endedAt: null })],
    ["a time in seconds", stateOf({ billingCycleAnchor: Math.floor(T0 / 1000) })],
    ["a start in seconds", stateOf({ startedAt: Math.floor(T0 / 1000) })],
    ["a start after its anchor", stateOf({ startedAt: T0 + 1 })],
    [
      "a start after its end",
      stateOf({ status: "ended", startedAt: T0 - 1, billingCycleAnchor: T0, endedAt: T0 - 2 }),
    ],
    ["an invoice paid at a time in seconds", stateOf({ invoices: [invoice({ paidAt: 1 })] })],
    [
      "an invoice line that ends before it starts",
      stateOf({ invoices: [invoice({ subscriptionLine: { start: T1, end: T0 } })] }),
    ],
  ])(
    "fails a state read with %s, recording and pushing nothing, so it is sent again once fixed",
    async (_, state) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const f = fixture({ event: event(), states: { sub_x: state } });
      await expect(f.receive()).resolves.toMatchObject({
        status: 500,
        body: { error: { code: "internal_error" } },
      });
      expect(f.records).toEqual([]);
      expect(f.pushes).toEqual([]);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("sub_x"), expect.anything());
    },
  );

  it("fails a subscription the store holds for another organization, pushing nothing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: { sub_x: stateOf() },
      recorded: () => {
        throw new Error("subscription sub_x belongs to another organization");
      },
    });
    await expect(f.receive()).resolves.toMatchObject({ status: 500 });
    expect(f.pushes).toEqual([]);
    expect(f.cancelled).toEqual([]);
    expect(logged).toHaveBeenCalled();
  });

  it("fails when the allowance cannot be pushed after recording, so the event is sent again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({ event: event(), states: { sub_x: stateOf() }, budgetFails: true });
    await expect(f.receive()).resolves.toMatchObject({ status: 500 });
    expect(f.records).toHaveLength(1);
  });

  it("fails an event whose organization is gone by the push, pushing nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: { sub_x: stateOf({ organizationId: "org_missing" }) },
    });
    await expect(f.receive()).resolves.toMatchObject({
      status: 500,
      body: { error: { code: "internal_error" } },
    });
    expect(f.pushes).toEqual([]);
  });

  it("acknowledges a subscription naming an organization this installation does not have, pushing and cancelling nothing, as a warning", async () => {
    // Expected after a reset or with another installation on the same processor account, and
    // handled: a warning, not an error (ADR 0032, amendment of 2026-12-06).
    const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errored = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: { sub_x: stateOf({ organizationId: "org_another_installation" }) },
      recorded: { outcome: "unknown_organization" },
    });
    await expect(f.receive()).resolves.toEqual({ status: 200, body: { outcome: "unattributed" } });
    expect(f.pushes).toEqual([]);
    expect(f.cancelled).toEqual([]);
    // As reconcileSubscription logs it: no organization ID from the processor's metadata.
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("sub_x"));
    expect(JSON.stringify(logged.mock.calls)).not.toContain("org_another_installation");
    expect(errored).not.toHaveBeenCalled();
  });

  it("logs no address and answers nothing of the state when it fails a state read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: { sub_x: stateOf({ customerId: `cus_${BUYER_EMAIL}`, subscriptionId: "sub_other" }) },
    });
    const answer = await f.receive();
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain("cus_");
    expect(JSON.stringify(logged.mock.calls)).not.toContain(BUYER_EMAIL);
  });
});

describe("the end of a subscription (the processor-neutral contract of `endedAt`)", () => {
  it("records a state with an end time as ended, whatever status the processor reported", () => {
    const state = stateOf({ status: "payment_due", endedAt: T1, renewsAt: null });
    expect(recordableSubscriptionState(state, "sub_x")).toEqual({ ...state, status: "ended" });
  });

  it("throws for a state that is ended with no end time", () => {
    expect(() => recordableSubscriptionState(stateOf({ status: "ended" }), "sub_x")).toThrow(
      /sub_x/,
    );
  });

  it.each([
    ["unpaid", true],
    ["paused", true],
    ["active", false],
  ] as const)("halts collection for a state that is %s: %s", (status, halted) => {
    expect(recordableSubscriptionState(stateOf({ status }), "sub_x").collectionHalted).toBe(halted);
  });

  it("records a subscription read from an event with an end time as ended, and pushes its organization's allowance", async () => {
    const read = stateOf({ status: "payment_due", endedAt: T0 + DAY / 2, renewsAt: null });
    const ended = { ...read, status: "ended" };
    const f = fixture({ event: event(), states: { sub_x: read } });
    await expect(f.receive()).resolves.toMatchObject({ status: 200 });
    expect(f.records[0]?.state).toEqual(ended);
    expect(f.pushes).toHaveLength(1);
  });
});

describe("a second subscription (ADR 0068)", () => {
  it("is cancelled and refunded by its subscription ID, and grants nothing beyond the organization's allowance push", async () => {
    const f = fixture({
      event: event("sub_second"),
      states: { sub_second: stateOf({ subscriptionId: "sub_second" }) },
      recorded: { outcome: "second_subscription" },
    });
    await expect(f.receive()).resolves.toEqual({
      status: 200,
      body: { outcome: "second_subscription" },
    });
    expect(f.cancelled).toEqual(["sub_second"]);
    expect(f.pushes.map((p) => p.organizationId)).toEqual(["org_wsp_x"]);
  });

  it("is cancelled again on every later event about it, which the processor answers as done", async () => {
    const f = fixture({
      event: event("sub_second"),
      states: { sub_second: stateOf({ subscriptionId: "sub_second" }) },
      recorded: { outcome: "second_subscription" },
    });
    await f.receive();
    await f.receive();
    expect(f.cancelled).toEqual(["sub_second", "sub_second"]);
  });

  it("answers payment_processor_failed when it cannot be cancelled, so the event is sent again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event("sub_second"),
      states: { sub_second: stateOf({ subscriptionId: "sub_second" }) },
      recorded: { outcome: "second_subscription" },
      cancelFails: true,
    });
    await expect(f.receive()).resolves.toMatchObject({
      status: 502,
      body: { error: { code: "payment_processor_failed" } },
    });
  });
});

describe("tenant isolation", () => {
  it("records and pushes only the organization written on the subscription", async () => {
    const f = fixture({
      event: event("sub_y"),
      states: { sub_y: stateOf({ organizationId: "org_wsp_y", subscriptionId: "sub_y" }) },
    });
    await f.receive();
    expect(f.records.map((r) => r.state.organizationId)).toEqual(["org_wsp_y"]);
    expect(f.pushes.map((p) => p.organizationId)).toEqual(["org_wsp_y"]);
  });
});

describe("the mails about a renewal whose payment fails (ADR 0068)", () => {
  const T2 = Date.UTC(2027, 2, 20, 9);
  /** January paid; the February renewal open with a failed attempt, lending until its window ends. */
  const failing = stateOf({
    status: "payment_due",
    renewsAt: T2,
    invoices: [
      invoice(),
      invoice({
        invoiceId: "in_2",
        status: "open",
        paidAt: null,
        paymentFailed: true,
        subscriptionLine: { start: T1, end: T2 },
      }),
    ],
  });
  const plan = { emailsPerMonth: 20_000, interval: "month" as const };
  const recordedFacts = (): SubscriptionAllowanceFacts => {
    return {
      billingCycleAnchor: T0,
      endedAt: null,
      invoices: [
        {
          invoiceId: "in_1",
          paidAt: T0,
          failedAt: null,
          reversedAt: null,
          lendingWindowEnd: null,
          haltedAt: null,
          plan,
          subscriptionLine: { start: T0, end: T1 },
          upgrade: null,
        },
        {
          invoiceId: "in_2",
          paidAt: null,
          failedAt: null,
          reversedAt: null,
          lendingWindowEnd: T1 + LENDING_WINDOW,
          haltedAt: null,
          plan,
          subscriptionLine: { start: T1, end: T2 },
          upgrade: null,
        },
      ],
    };
  };

  it("mails every admin of the organization once, at the first failed attempt it reads", async () => {
    const f = fixture({
      event: event(),
      states: { sub_x: failing },
      recordedFacts: recordedFacts(),
    });
    const at = T1 + DAY;
    const d = { ...f.deps(), clock: { now: () => at } } as ActionDeps;
    await expect(f.receive(d)).resolves.toEqual({ status: 200, body: { outcome: "reconciled" } });
    await f.receive(d);
    expect(f.mails.map((m) => m.to)).toEqual(["ada@admins.test", "bob@admins.test"]);
    expect(f.mails[0]?.text).toContain("9 Mar 2027, 09:00 UTC");
    expect(f.mails[0]?.text).toContain("https://app.example.test/organizations/org_wsp_x/billing");
  });

  it("mails no admin of another organization", async () => {
    const f = fixture({
      event: event(),
      states: { sub_x: failing },
      recordedFacts: recordedFacts(),
    });
    const d = { ...f.deps(), clock: { now: () => T1 + DAY } } as ActionDeps;
    await f.receive(d);
    expect(f.mails.map((m) => m.to)).not.toContain("eve@other.test");
  });

  it("still reconciles and pushes when the mail fails, logging no address", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture({
      event: event(),
      states: { sub_x: failing },
      recordedFacts: recordedFacts(),
      mailerThrows: true,
    });
    const d = { ...f.deps(), clock: { now: () => T1 + DAY } } as ActionDeps;
    await expect(f.receive(d)).resolves.toEqual({ status: 200, body: { outcome: "reconciled" } });
    expect(f.pushes).toHaveLength(1);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("admins.test");
  });

  it("mails nothing about a subscription refused as a second one", async () => {
    const f = fixture({
      event: event(),
      states: { sub_x: failing },
      recordedFacts: recordedFacts(),
      recorded: { outcome: "second_subscription" },
    });
    const d = { ...f.deps(), clock: { now: () => T1 + DAY } } as ActionDeps;
    await f.receive(d);
    expect(f.mails).toEqual([]);
  });

  it("mails that lending ended when a read finds its window over", async () => {
    const f = fixture({
      event: event(),
      states: { sub_x: failing },
      recordedFacts: recordedFacts(),
    });
    const d = { ...f.deps(), clock: { now: () => T1 + LENDING_WINDOW } } as ActionDeps;
    await f.receive(d);
    expect(f.mails.map((m) => m.subject)).toEqual([
      "Sending from your plan's allowance has stopped",
      "Sending from your plan's allowance has stopped",
    ]);
    expect(f.mails.map((m) => m.to)).toEqual(["ada@admins.test", "bob@admins.test"]);
  });
});
