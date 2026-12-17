// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actions,
  invokeApiAction,
  noFunnelCounts,
  noOrganizationBilling,
  renewalNoticeAt,
  ORGANIZATION_HEADER,
  unrestrictedApiAccess,
  type ActionDeps,
  type ApiAccessEntitlement,
  type ApiAction,
  type AllowanceInvoice,
  type ApiCaller,
  type BudgetSourceStore,
  type CreditGrantStore,
  type CreditSales,
  type FunnelCounts,
  type FunnelStep,
  type OrganizationBilling,
  type OrganizationBillingRecord,
  type OrganizationBillingStore,
  type RecordedInvoice,
  type RecordedSubscription,
  type SubscriptionAllowanceFacts,
  type SubscriptionProcessor,
  type SubscriptionState,
  type SubscriptionUpgradeQuote,
  type WorkspaceBudgetControl,
} from "../src/index";
import { BILLING_HISTORY_LIMIT } from "../src/actions/organization-billing";

// The organization billing actions' rules (ADR 0068) with the extension point's store and processor
// stubbed: where nothing is sold every action answers payments_unavailable after the admin check;
// a confirmation re-checks what its preview checked, releases its quote when refused, keeps it on
// an unknown outcome, and, tried again, checks again unless the processor shows the first try.

const byName = (name: string) => actions.find((a) => a.name === name) as ApiAction;
const DAY = 86_400_000;
/** The subscription's period, a whole month from its anchor, and a time halfway through it. */
const PERIOD = { start: Date.UTC(2023, 10, 1), end: Date.UTC(2023, 11, 1) };
const NOW = Date.UTC(2023, 10, 15);

const ann: ApiCaller = {
  principal: "user",
  credential: "session",
  userId: "usr_ann",
  signInMethod: "email_code",
  selectedWorkspaceId: undefined,
  selectedProjectId: undefined,
  selectedOrganizationId: "org_a",
};

const monthly = {
  priceId: "price_20k",
  emailsPerMonth: 20_000,
  interval: "month" as const,
  amountCents: 2_000,
  currency: "usd" as const,
};
const higher = { ...monthly, priceId: "price_50k", emailsPerMonth: 50_000, amountCents: 4_500 };

const subscription = (over: Partial<RecordedSubscription> = {}): RecordedSubscription => ({
  organizationId: "org_a",
  customerId: "cus_a",
  subscriptionId: "sub_a",
  status: "active",
  priceId: monthly.priceId,
  plan: monthly,
  renewsAt: PERIOD.end,
  endsAtRenewal: false,
  endedAt: null,
  scheduledChange: null,
  invoices: [],
  ...over,
});

const quote: SubscriptionUpgradeQuote = {
  quoteId: "quo_a",
  organizationId: "org_a",
  subscriptionId: "sub_a",
  userId: "usr_ann",
  fromPriceId: monthly.priceId,
  toPriceId: higher.priceId,
  prorationAt: NOW - 60_000,
  amountDueCents: 1_000,
  currency: "usd",
  expiresAt: NOW + 60_000,
};

/** The facts of a subscription to `monthly` anchored at its period's start, its first invoice paid then. */
const facts = (): SubscriptionAllowanceFacts => ({
  billingCycleAnchor: PERIOD.start,
  endedAt: null,
  invoices: [
    {
      invoiceId: "in_base",
      paidAt: PERIOD.start,
      failedAt: null,
      reversedAt: null,
      lendingWindowEnd: null,
      haltedAt: null,
      plan: { emailsPerMonth: 20_000, interval: "month" },
      subscriptionLine: PERIOD,
      upgrade: null,
    },
  ],
});

/** The processor's state of the subscription as the quote found it: on its price, nothing due. */
const processorState = (over: Partial<SubscriptionState> = {}): SubscriptionState => ({
  organizationId: "org_a",
  customerId: "cus_a",
  subscriptionId: "sub_a",
  status: "active",
  collectionHalted: false,
  priceId: monthly.priceId,
  billingCycleAnchor: PERIOD.start,
  startedAt: PERIOD.start,
  renewsAt: PERIOD.end,
  endsAtRenewal: false,
  endedAt: null,
  invoices: [],
  scheduledChange: null,
  ...over,
});

function setup(
  record: RecordedSubscription | null,
  allowance: SubscriptionAllowanceFacts | null = facts(),
  now = NOW,
  attempted = false,
) {
  const released: string[] = [];
  const confirmed: string[] = [];
  const marked: string[] = [];
  const recordedInvoices: string[] = [];
  const pushes: string[] = [];
  const history: string[] = [];
  const store = {
    billingRecordOf: async (): Promise<OrganizationBillingRecord> => ({
      organizationId: "org_a",
      workspaceCount: 1,
      subscription: record,
      pendingCheckout: null,
    }),
    claimUpgradeQuote: async () =>
      attempted ? { outcome: "claimed", quote, attempted: true } : { outcome: "claimed", quote },
    markUpgradeAttempted: async (_org: string, quoteId: string) => void marked.push(quoteId),
    releaseUpgradeQuote: async (_org: string, quoteId: string) => void released.push(quoteId),
    recordUpgradeInvoice: async (_org: string, _quote: string, invoiceId: string) => {
      recordedInvoices.push(invoiceId);
      return "recorded";
    },
    recordBillingAction: async (entry: { action: string }) => void history.push(entry.action),
  } as unknown as OrganizationBillingStore;
  const states: { current: SubscriptionState | Error | null } = { current: processorState() };
  const processor = {
    subscriptionState: async () => {
      if (states.current instanceof Error) throw states.current;
      return states.current;
    },
    confirmUpgrade: async (q: SubscriptionUpgradeQuote) => {
      confirmed.push(q.quoteId);
      if (processorAnswer.current instanceof Error) throw processorAnswer.current;
      return processorAnswer.current;
    },
  } as unknown as SubscriptionProcessor;
  const processorAnswer: { current: unknown } = {
    current: { status: "submitted", invoiceId: "in_up", paymentStatus: "paid", paymentUrl: null },
  };
  const billing: OrganizationBilling = {
    available: true,
    processor,
    store,
    budgetSources: {
      allowanceSourcesOf: async () => ({ operatorAllowance: null, subscription: allowance }),
      advanceAllowanceVersion: async () => 1,
      recordAllowancePushed: async () => {},
    } as unknown as BudgetSourceStore,
    returnOrigin: "https://app.example.test",
    lendingWindow: 17 * DAY,
    budget: {
      pushAllowance: async (organizationId: string) => {
        pushes.push(organizationId);
        return { outcome: "applied" };
      },
    } as unknown as WorkspaceBudgetControl,
    // These actions send no billing mail.
    notices: {
      controlStore: { organizationAdminAddressesOf: async () => [] },
      mailer: { send: async () => ({ status: "rejected", providerReason: "unused" }) },
      appOrigin: "https://app.example.test",
      alerts: { raise: async () => {} },
    },
  };
  return {
    deps: deps(billing, true, now),
    released,
    confirmed,
    marked,
    recordedInvoices,
    pushes,
    history,
    processorAnswer,
    states,
  };
}

function deps(
  organizationBilling: OrganizationBilling,
  admin = true,
  now = NOW,
  funnelCounts: FunnelCounts = noFunnelCounts,
): ActionDeps {
  return {
    controlStore: {
      isOrganizationAdmin: async (organizationId: string, userId: string) =>
        admin && organizationId === "org_a" && userId === "usr_ann",
    },
    clock: { now: () => now },
    ids: { next: (prefix: string) => `${prefix}_new` },
    organizationBilling,
    creditSales: null,
    creditGrants: null,
    apiAccess: unrestrictedApiAccess,
    funnelCounts,
  } as unknown as ActionDeps;
}

const INPUTS: Record<string, unknown> = {
  "billing.get": {},
  "billing.history": {},
  "billing.plans": {},
  "billing.checkout": { emailsPerMonth: 20_000 },
  "billing.previewUpgrade": { emailsPerMonth: 50_000 },
  "billing.confirmUpgrade": { quoteId: "quo_a" },
  "billing.schedulePlanChange": { emailsPerMonth: 10_000 },
  "billing.cancelPlanChange": {},
  "billing.portal": {},
};

afterEach(() => vi.restoreAllMocks());

describe("organization billing without a subscription processor", () => {
  it("answers every billing action payments_unavailable, after the admin check", async () => {
    expect(Object.keys(INPUTS)).toEqual(
      actions.filter((a) => a.name.startsWith("billing.")).map((a) => a.name),
    );
    for (const [name, input] of Object.entries(INPUTS)) {
      await expect(
        invokeApiAction(byName(name), ann, deps(noOrganizationBilling), input),
        name,
      ).rejects.toMatchObject({ code: "payments_unavailable" });
      await expect(
        invokeApiAction(byName(name), ann, deps(noOrganizationBilling, false), input),
        name,
      ).rejects.toMatchObject({ code: "not_found" });
    }
  });

  it("selects the organization by its header", () => {
    for (const name of Object.keys(INPUTS)) expect(byName(name).target).toBe("organization");
    expect(ORGANIZATION_HEADER).toBe("Customer-Lite-Organization");
  });
});

describe("billing.confirmUpgrade", () => {
  const confirm = byName("billing.confirmUpgrade");

  it("marks a quote attempted before it reaches the processor, records the invoice it answers, and pushes the allowance", async () => {
    const {
      deps: d,
      released,
      confirmed,
      marked,
      recordedInvoices,
      pushes,
    } = setup(subscription());
    await expect(invokeApiAction(confirm, ann, d, { quoteId: "quo_a" })).resolves.toEqual({
      status: "submitted",
      paymentStatus: "paid",
      paymentUrl: null,
    });
    expect(marked).toEqual(["quo_a"]);
    expect(confirmed).toEqual(["quo_a"]);
    expect(recordedInvoices).toEqual(["in_up"]);
    // The webhook that recorded the invoice paid may have pushed before the invoice was the quote's.
    expect(pushes).toEqual(["org_a"]);
    expect(released).toEqual([]);
  });

  it("answers submitted when the allowance push after the record fails, logging it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup(subscription());
    const billing = s.deps.organizationBilling as { budget: WorkspaceBudgetControl };
    billing.budget.pushAllowance = async () => {
      throw new Error("the budget did not answer");
    };
    await expect(
      invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" }),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(s.recordedInvoices).toEqual(["in_up"]);
    expect(s.history).toEqual(["upgrade_confirmed"]);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toContain("was not pushed");
  });

  it("writes the upgrade's history before its allowance push, so a push that never answers cannot lose it", async () => {
    const s = setup(subscription());
    const billing = s.deps.organizationBilling as { budget: WorkspaceBudgetControl };
    const seen: string[][] = [];
    billing.budget.pushAllowance = async () => {
      seen.push([...s.history]);
      return { outcome: "applied" } as never;
    };
    await invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" });
    expect(seen).toEqual([["upgrade_confirmed"]]);
  });

  it("confirms an attempted quote again without the checks when the processor shows the first try", async () => {
    // The upgrade's own invoice awaits payment, and the quote's allowance period has ended.
    const own = {
      invoiceId: "in_up",
      priceId: higher.priceId,
      status: "open" as const,
      paymentFailed: false,
      subscriptionLine: { start: quote.prorationAt, end: PERIOD.end },
      lendingWindowEnd: null,
      upgrade: false,
    };
    const ownState = { ...own, paidAt: null, markedUncollectibleAt: null, voidedAt: null };
    for (const state of [
      // Its invoice awaits payment, the price unchanged until it is paid.
      processorState({ invoices: [{ ...ownState, reversedAt: null }] }),
      // Paid, it moved the subscription to the quoted price.
      processorState({ priceId: higher.priceId }),
    ]) {
      const s = setup(subscription({ invoices: [own] }), facts(), PERIOD.end, true);
      s.states.current = state;
      await expect(
        invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" }),
      ).resolves.toMatchObject({ status: "submitted" });
      expect(s.confirmed).toEqual(["quo_a"]);
      expect(s.recordedInvoices).toEqual(["in_up"]);
      expect(s.marked).toEqual([]);
    }
  });

  it("checks an attempted quote again when the processor shows no trace of the first try, keeping its claim when refused", async () => {
    for (const s of [
      // The quote's allowance period has ended.
      setup(subscription(), facts(), PERIOD.end, true),
      // The quote has expired.
      setup(subscription(), facts(), quote.expiresAt, true),
      // Another invoice awaits payment in the control plane's record.
      setup(
        subscription({
          invoices: [
            {
              invoiceId: "in_renewal",
              priceId: monthly.priceId,
              status: "open",
              paymentFailed: true,
              subscriptionLine: null,
              lendingWindowEnd: null,
              upgrade: false,
            },
          ],
        }),
        facts(),
        NOW,
        true,
      ),
    ]) {
      await expect(
        invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" }),
      ).rejects.toMatchObject({ code: "conflict" });
      // Kept claimed, so that no other quote is confirmed beside it until it expires.
      expect(s.released).toEqual([]);
      expect(s.confirmed).toEqual([]);
    }
    const passing = setup(subscription(), facts(), NOW, true);
    await expect(
      invokeApiAction(confirm, ann, passing.deps, { quoteId: "quo_a" }),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(passing.confirmed).toEqual(["quo_a"]);
  });

  it("keeps an attempted quote's claim when the processor's state cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup(subscription(), facts(), NOW, true);
    s.states.current = new Error("lost");
    await expect(invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" })).rejects.toMatchObject(
      { code: "payment_processor_failed" },
    );
    expect(s.released).toEqual([]);
    expect(s.confirmed).toEqual([]);
  });

  it("refuses, releasing the quote and never reaching the processor, while another invoice awaits payment", async () => {
    const renewal = {
      invoiceId: "in_renewal",
      priceId: monthly.priceId,
      status: "open" as const,
      paymentFailed: true,
      subscriptionLine: { start: PERIOD.end, end: Date.UTC(2024, 0, 1) },
      lendingWindowEnd: PERIOD.end + 17 * DAY,
      upgrade: false,
    };
    const { deps: d, released, confirmed } = setup(subscription({ invoices: [renewal] }));
    await expect(invokeApiAction(confirm, ann, d, { quoteId: "quo_a" })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(released).toEqual(["quo_a"]);
    expect(confirmed).toEqual([]);
  });

  it("refuses while a plan change is scheduled, and once the quote's allowance period has ended", async () => {
    for (const s of [
      setup(subscription({ scheduledChange: { priceId: "price_10k", at: NOW + DAY, plan: null } })),
      // The quote's allowance period ended before its confirmation.
      setup(subscription(), facts(), PERIOD.end),
      setup(subscription(), null),
      setup(subscription({ subscriptionId: "sub_other" })),
      setup(subscription({ endedAt: NOW - 1, status: "ended" })),
    ]) {
      await expect(
        invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(s.released).toEqual(["quo_a"]);
      expect(s.confirmed).toEqual([]);
      expect(s.marked).toEqual([]);
    }
  });

  it("keeps the claim on an unknown outcome or a throw, and releases it when the processor refuses or finds it stale", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const answer of [{ status: "unknown" }, new Error("lost")]) {
      const unknown = setup(subscription());
      unknown.processorAnswer.current = answer;
      await expect(
        invokeApiAction(confirm, ann, unknown.deps, { quoteId: "quo_a" }),
      ).rejects.toMatchObject({ code: "payment_processor_failed" });
      expect(unknown.released).toEqual([]);
      expect(unknown.marked).toEqual(["quo_a"]);
    }
    for (const status of ["refused", "stale"]) {
      const s = setup(subscription());
      s.processorAnswer.current = { status };
      await expect(
        invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(s.released).toEqual(["quo_a"]);
      expect(s.recordedInvoices).toEqual([]);
    }
  });

  it("answers submitted when the invoice cannot be recorded as the quote's, logging it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = setup(subscription());
    const store = (s.deps.organizationBilling as { store: OrganizationBillingStore }).store;
    store.recordUpgradeInvoice = async () => "conflict";
    await expect(
      invokeApiAction(confirm, ann, s.deps, { quoteId: "quo_a" }),
    ).resolves.toMatchObject({
      status: "submitted",
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(s.pushes).toEqual([]);
  });
});

describe("billing.checkout for another plan than the pending Checkout's", () => {
  const checkout = byName("billing.checkout");
  const pending = (priceId: string, checkoutId: string | null) => ({
    outcome: "pending" as const,
    reservation: {
      organizationId: "org_a",
      attemptId: `sca_${priceId}`,
      priceId,
      userId: "usr_other",
      expiresAt: NOW + 3_600_000,
      checkoutId,
    },
  });

  it("refuses when another admin reserved a third plan between the release and its own reservation", async () => {
    const { deps: d } = setup(null);
    const billing = d.organizationBilling as Extract<OrganizationBilling, { available: true }>;
    const calls: string[] = [];
    const reservations = [pending(higher.priceId, "cs_first"), pending("price_10k", null)];
    Object.assign(billing.store, {
      recordPrice: async () => "unchanged",
      reserveCheckout: async () => reservations.shift(),
      releaseExpiredCheckout: async (_org: string, attemptId: string) =>
        void calls.push(`release ${attemptId}`),
    });
    Object.assign(billing.processor, {
      plans: async () => [monthly, higher],
      expireSubscriptionCheckout: async (id: string) => {
        calls.push(`expire ${id}`);
        return { status: "expired" };
      },
      createSubscriptionCheckout: async () => {
        calls.push("create");
        return { status: "created", id: "cs_new", url: "https://checkout.example.test/new" };
      },
      openCheckoutUrl: async () => {
        calls.push("open");
        return "https://checkout.example.test/other";
      },
    });
    await expect(
      invokeApiAction(checkout, ann, d, { emailsPerMonth: monthly.emailsPerMonth }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toEqual(["expire cs_first", `release sca_${higher.priceId}`]);
  });
});

describe("billing.checkout's funnel count (ADR 0080)", () => {
  const checkout = byName("billing.checkout");

  /** A billing whose store reserves `checkoutId`'s attempt, new when null, and a processor that creates `cs_new`. */
  function checkoutSetup(checkoutId: string | null, funnel: FunnelCounts) {
    const { deps: d } = setup(null);
    const billing = d.organizationBilling as Extract<OrganizationBilling, { available: true }>;
    Object.assign(billing.store, {
      recordPrice: async () => "unchanged",
      reserveCheckout: async () => ({
        outcome: "pending",
        reservation: {
          organizationId: "org_a",
          attemptId: "sca_a",
          priceId: monthly.priceId,
          userId: "usr_ann",
          expiresAt: NOW + 3_600_000,
          checkoutId,
        },
      }),
      recordCheckoutId: async () => "recorded",
    });
    Object.assign(billing.processor, {
      plans: async () => [monthly],
      createSubscriptionCheckout: async () => ({
        status: "created",
        id: "cs_new",
        url: "https://checkout.example.test/new",
      }),
      openCheckoutUrl: async () => "https://checkout.example.test/pending",
    });
    return deps(billing, true, NOW, funnel);
  }

  const counting = () => {
    const counted: Array<{ step: FunnelStep; at: number }> = [];
    return {
      counted,
      funnel: { count: (step: FunnelStep, at: number) => void counted.push({ step, at }) },
    };
  };

  it("counts checkout_started, with no identifier, for a new Checkout", async () => {
    const { counted, funnel } = counting();
    await expect(
      invokeApiAction(checkout, ann, checkoutSetup(null, funnel), { emailsPerMonth: 20_000 }),
    ).resolves.toMatchObject({ url: "https://checkout.example.test/new" });
    expect(counted).toEqual([{ step: "checkout_started", at: NOW }]);
  });

  it("counts nothing when it answers the pending Checkout again", async () => {
    const { counted, funnel } = counting();
    await expect(
      invokeApiAction(checkout, ann, checkoutSetup("cs_pending", funnel), {
        emailsPerMonth: 20_000,
      }),
    ).resolves.toMatchObject({ url: "https://checkout.example.test/pending" });
    expect(counted).toEqual([]);
  });

  it("still answers the Checkout when counting throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const throwing = {
      count: () => {
        throw new Error("down");
      },
    };
    await expect(
      invokeApiAction(checkout, ann, checkoutSetup(null, throwing), { emailsPerMonth: 20_000 }),
    ).resolves.toMatchObject({ url: "https://checkout.example.test/new" });
  });
});

describe("billing.get's unpaid invoices", () => {
  const get = byName("billing.get");
  const RENEWED = { start: PERIOD.end, end: Date.UTC(2024, 0, 1) };
  const WINDOW_END = RENEWED.start + 17 * DAY;
  const AFTER = RENEWED.start + 2 * DAY;

  const recorded = (over: Partial<RecordedInvoice> = {}): RecordedInvoice => ({
    invoiceId: "in_base",
    priceId: monthly.priceId,
    status: "paid",
    paymentFailed: false,
    subscriptionLine: PERIOD,
    lendingWindowEnd: null,
    upgrade: false,
    ...over,
  });
  const renewal = (over: Partial<RecordedInvoice> = {}) =>
    recorded({
      invoiceId: "in_renewal",
      status: "open",
      subscriptionLine: RENEWED,
      lendingWindowEnd: WINDOW_END,
      ...over,
    });
  /** The facts with the renewal awaiting payment. */
  const renewing = (
    over: Partial<SubscriptionAllowanceFacts> = {},
    invoice: Partial<AllowanceInvoice> = {},
  ): SubscriptionAllowanceFacts => {
    const { invoices, ...rest } = facts();
    return {
      ...rest,
      invoices: [
        ...invoices,
        {
          ...invoices[0]!,
          invoiceId: "in_renewal",
          paidAt: null,
          lendingWindowEnd: WINDOW_END,
          subscriptionLine: RENEWED,
          ...invoice,
        },
      ],
      ...over,
    };
  };

  async function read(
    over: Partial<RecordedSubscription>,
    allowance: SubscriptionAllowanceFacts = renewing(),
    now = AFTER,
  ) {
    // The stub has no budget to read, so the balance is null; that is not what these are about.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d } = setup(subscription(over), allowance, now);
    const answer = (await invokeApiAction(get, ann, d, {})) as { subscription: unknown };
    return answer.subscription;
  }

  it("answers a renewal in progress as awaiting payment, and not as failing", async () => {
    for (const status of ["draft", "open"] as const) {
      expect(await read({ invoices: [recorded(), renewal({ status })] })).toMatchObject({
        awaitingPayment: true,
        failingRenewal: null,
        unpaidInvoices: [
          { kind: "renewal", status, paymentFailed: false, periodStart: RENEWED.start },
        ],
      });
    }
  });

  it("answers a failing renewal with when lending ends at the latest, as the mail says it", async () => {
    const invoices = [recorded(), renewal({ paymentFailed: true })];
    expect(await read({ status: "payment_due", invoices })).toMatchObject({
      awaitingPayment: true,
      failingRenewal: { lendingEndsAt: WINDOW_END },
      unpaidInvoices: [{ kind: "renewal", status: "open", paymentFailed: true }],
    });
  });

  it("answers when lending ended once collection halted, not the window's later end", async () => {
    const haltedAt = RENEWED.start + DAY;
    const invoices = [recorded(), renewal({ paymentFailed: true })];
    expect(await read({ status: "unpaid", invoices }, renewing({}, { haltedAt }))).toMatchObject({
      failingRenewal: { lendingEndsAt: haltedAt },
    });
  });

  it("keeps a failing renewal's lending end past its period, and answers none for one that never lends", async () => {
    const invoices = [recorded(), renewal({ paymentFailed: true })];
    expect(
      await read({ status: "payment_due", invoices }, renewing(), RENEWED.end + DAY),
    ).toMatchObject({ failingRenewal: { lendingEndsAt: WINDOW_END } });
    expect(
      await read({ status: "payment_due", invoices }, renewing({}, { lendingWindowEnd: null })),
    ).toMatchObject({ failingRenewal: { lendingEndsAt: null } });
  });

  it("answers the latest failing renewal when an earlier one is open too", async () => {
    const earlier = renewal({ paymentFailed: true });
    const latest = renewal({
      invoiceId: "in_latest",
      paymentFailed: true,
      subscriptionLine: { start: RENEWED.end, end: Date.UTC(2024, 1, 1) },
    });
    expect(
      await read({ status: "payment_due", invoices: [recorded(), earlier, latest] }),
    ).toMatchObject({
      failingRenewal: { lendingEndsAt: null },
      unpaidInvoices: [{ periodStart: RENEWED.start }, { periodStart: RENEWED.end }],
    });
  });

  it("answers a first invoice and an upgrade's as what they are, never as a failing renewal", async () => {
    expect(
      await read({
        status: "incomplete",
        invoices: [recorded({ status: "open", paymentFailed: true })],
      }),
    ).toMatchObject({
      awaitingPayment: true,
      failingRenewal: null,
      unpaidInvoices: [
        { kind: "first", status: "open", paymentFailed: true, periodStart: PERIOD.start },
      ],
    });
    const line = { start: NOW, end: PERIOD.end };
    // Also an upgrade whose invoice is read before it is recorded as its quote's.
    for (const upgrade of [true, false]) {
      expect(
        await read({
          invoices: [
            recorded(),
            recorded({
              invoiceId: "in_up",
              status: "open",
              paymentFailed: true,
              subscriptionLine: line,
              upgrade,
            }),
          ],
        }),
      ).toMatchObject({
        awaitingPayment: true,
        failingRenewal: null,
        unpaidInvoices: [{ kind: "upgrade", paymentFailed: true, periodStart: NOW }],
      });
    }
  });

  it("tells an upgrade by its record, or by a line that ends with a period it starts inside", async () => {
    const open = (over: Partial<RecordedInvoice>) =>
      recorded({ invoiceId: "in_x", status: "open", paymentFailed: true, ...over });
    const second = recorded({ invoiceId: "in_second", subscriptionLine: RENEWED });
    const inside = RENEWED.start + DAY;
    const cases: [RecordedInvoice, string][] = [
      [open({ upgrade: true, subscriptionLine: null }), "upgrade"],
      // Not yet recorded as its quote's, with an older period long over.
      [open({ subscriptionLine: { start: inside, end: RENEWED.end } }), "upgrade"],
      // A whole period from inside another, as after an anchor reset: neither.
      [open({ subscriptionLine: { start: inside, end: RENEWED.end + DAY } }), "other"],
    ];
    for (const [invoice, kind] of cases) {
      expect(await read({ invoices: [recorded(), second, invoice] })).toMatchObject({
        failingRenewal: null,
        unpaidInvoices: [{ kind }],
      });
    }
  });

  it("answers the lending end that the mail about the same invoice says", async () => {
    const haltedAt = RENEWED.start + DAY;
    const cases: [SubscriptionAllowanceFacts, number][] = [
      [renewing(), AFTER],
      [renewing({}, { haltedAt }), AFTER],
      [renewing(), RENEWED.end + DAY],
    ];
    for (const [allowance, now] of cases) {
      const notice = renewalNoticeAt(allowance, now, new Set(["in_renewal"]));
      expect(notice).not.toBeNull();
      expect(
        await read(
          { status: "payment_due", invoices: [recorded(), renewal({ paymentFailed: true })] },
          allowance,
          now,
        ),
      ).toMatchObject({ failingRenewal: { lendingEndsAt: notice!.lendingEndsAt } });
    }
  });

  it("answers the lending end of a renewal whose period has not begun by this clock", async () => {
    const invoices = [recorded(), renewal({ paymentFailed: true })];
    expect(
      await read({ status: "payment_due", invoices }, renewing(), RENEWED.start - 1),
    ).toMatchObject({ failingRenewal: { lendingEndsAt: expect.any(Number) } });
  });

  it("answers no lending end when collection had halted before the period, or another invoice is its base", async () => {
    const invoices = [recorded(), renewal({ paymentFailed: true })];
    const halted = renewing({}, { haltedAt: RENEWED.start });
    const { invoices: lent, ...rest } = renewing();
    const paidTwin = { ...lent[1]!, invoiceId: "in_twin", paidAt: RENEWED.start };
    for (const allowance of [halted, { ...rest, invoices: [...lent, paidTwin] }]) {
      expect(await read({ status: "payment_due", invoices }, allowance)).toMatchObject({
        failingRenewal: { lendingEndsAt: null },
      });
    }
  });

  it("answers an invoice of no period as neither", async () => {
    expect(
      await read({
        invoices: [
          recorded(),
          recorded({
            invoiceId: "in_odd",
            status: "open",
            paymentFailed: true,
            subscriptionLine: null,
          }),
        ],
      }),
    ).toMatchObject({
      failingRenewal: null,
      unpaidInvoices: [{ kind: "other", periodStart: null }],
    });
  });

  it("answers an ended subscription's open invoice, which awaits nothing and lends nothing", async () => {
    const endedAt = RENEWED.start + DAY;
    const answer = await invokeApiActionOf({
      status: "ended",
      renewsAt: null,
      endedAt,
      // A draft is not issued, so an ended subscription's is nobody's to pay.
      invoices: [
        recorded(),
        renewal({ paymentFailed: true }),
        renewal({ invoiceId: "in_draft", status: "draft" }),
      ],
    });
    expect(answer).toMatchObject({
      standing: "none",
      subscription: {
        status: "ended",
        endedAt,
        awaitingPayment: false,
        failingRenewal: null,
        unpaidInvoices: [
          { kind: "renewal", status: "open", paymentFailed: true, periodStart: RENEWED.start },
        ],
      },
    });
  });

  async function invokeApiActionOf(over: Partial<RecordedSubscription>) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d } = setup(subscription(over), renewing({ endedAt: over.endedAt! }), AFTER);
    return invokeApiAction(get, ann, d, {});
  }

  it("answers no processor's ID of an invoice", async () => {
    const invoices = [recorded(), renewal({ paymentFailed: true })];
    expect(JSON.stringify(await read({ status: "payment_due", invoices }))).not.toContain("in_");
  });
});

describe("billing.get's balance", () => {
  const get = byName("billing.get");

  it("answers the allowance period's emails left and the organization's credits left", async () => {
    const { deps: d } = setup(subscription());
    (d.organizationBilling as { budget: WorkspaceBudgetControl }).budget = {
      balance: async (organizationId: string) => {
        expect(organizationId).toBe("org_a");
        return {
          allowance: {
            source: "paid",
            emails: 20_000,
            start: PERIOD.start,
            end: PERIOD.end,
            version: 7,
            left: 12_345,
          },
          credits: { left: 500 },
        };
      },
    } as unknown as WorkspaceBudgetControl;
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({
      balance: {
        allowance: {
          source: "paid",
          emails: 20_000,
          left: 12_345,
          start: PERIOD.start,
          end: PERIOD.end,
        },
        creditsLeft: 500,
      },
    });
  });

  it("answers the rest of the record with a null balance when the budget cannot be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d } = setup(subscription());
    (d.organizationBilling as { budget: WorkspaceBudgetControl }).budget = {
      balance: async () => {
        throw new Error("budget unreachable");
      },
    } as unknown as WorkspaceBudgetControl;
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({
      standing: "subscribed",
      balance: null,
    });
    expect(logged).toHaveBeenCalled();
  });
});

describe("billing.get's credit pack", () => {
  const get = byName("billing.get");
  const sales = (
    packCredits: number | null,
    openWorkspace: () => Promise<boolean> = async () => true,
  ) =>
    ({
      processor: {},
      packCredits,
      returnOrigin: "https://app.example.test",
      checkouts: { organizationHasOpenWorkspace: openWorkspace },
    }) as unknown as CreditSales;
  const grants = {} as CreditGrantStore;
  /** An entitlement that answers the organization `outcome`, or throws when it is "throws". */
  const paidPeriod = (outcome: "entitled" | "subscription_required" | "throws") =>
    ({
      check: async () => ({ outcome: "entitled" }),
      checkOrganization: async (organizationId: string) => {
        if (outcome === "throws") throw new Error("control plane unreachable");
        return organizationId === "org_a" ? { outcome } : { outcome: "subscription_required" };
      },
    }) as ApiAccessEntitlement;

  it("answers the pack credits.checkout sells: its credits, the most packs, and their expiry", async () => {
    const { deps: d } = setup(subscription());
    Object.assign(d, { creditSales: sales(10_000), creditGrants: grants });
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({
      creditPack: { credits: 10_000, maxPacks: 10, expiryDays: 180 },
    });
  });

  it.each([
    ["no payment processor", null, grants],
    ["no pack configured", sales(null), grants],
    ["no grant store", sales(10_000), null],
    ["a misconfigured pack", sales(0), grants],
  ] as const)("answers none with %s", async (_, creditSales, creditGrants) => {
    const { deps: d } = setup(subscription());
    Object.assign(d, { creditSales, creditGrants });
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({ creditPack: null });
  });

  it("answers none to an organization in no paid period the installation requires, which credits.checkout refuses", async () => {
    const { deps: d } = setup(subscription());
    Object.assign(d, {
      creditSales: sales(10_000),
      creditGrants: grants,
      apiAccess: paidPeriod("subscription_required"),
    });
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({ creditPack: null });
  });

  it("answers none, logged, when the paid period cannot be read, as credits.checkout then sells none", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d } = setup(subscription());
    Object.assign(d, {
      creditSales: sales(10_000),
      creditGrants: grants,
      apiAccess: paidPeriod("throws"),
    });
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({
      standing: "subscribed",
      creditPack: null,
    });
    expect(logged).toHaveBeenCalled();
  });

  it("answers none to an organization with no open workspace, which credits.checkout refuses", async () => {
    const { deps: d } = setup(subscription());
    Object.assign(d, {
      creditSales: sales(10_000, async () => false),
      creditGrants: grants,
      apiAccess: paidPeriod("entitled"),
    });
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({ creditPack: null });
  });

  it("answers the rest of the record with none, logged, when whether a workspace is open cannot be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d } = setup(subscription());
    Object.assign(d, {
      creditSales: sales(10_000, async () => {
        throw new Error("control plane unreachable");
      }),
      creditGrants: grants,
      apiAccess: paidPeriod("entitled"),
    });
    expect(await invokeApiAction(get, ann, d, {})).toMatchObject({
      standing: "subscribed",
      creditPack: null,
    });
    expect(logged).toHaveBeenCalled();
  });
});

describe("billing.history", () => {
  const history = byName("billing.history");

  it("answers the store's newest entries with the acting admin, and no entry's ID or reference", async () => {
    const { deps: d } = setup(subscription());
    const entry = (id: string, at: number, userId: string | null) => ({
      id,
      organizationId: "org_a",
      userId,
      action: "plan_change_scheduled" as const,
      reference: "sub_sched_secretish",
      at,
    });
    const asked: Array<[string, number]> = [];
    (d.organizationBilling as { store: OrganizationBillingStore }).store.billingHistoryOf = async (
      organizationId: string,
      limit: number,
    ) => {
      asked.push([organizationId, limit]);
      return [
        entry("obh_sub_sched_3", 3, "usr_gone"),
        entry("obh_sub_sched_2", 2, null),
        entry("obh_sub_sched_1", 1, "usr_ann"),
      ];
    };
    (d as unknown as { controlStore: Record<string, unknown> }).controlStore.findUser = async (
      id: string,
    ) => (id === "usr_ann" ? { id, email: "ann@example.test", emailVerified: true } : null);
    const answer = await invokeApiAction(history, ann, d, {});
    expect(asked).toEqual([["org_a", BILLING_HISTORY_LIMIT]]);
    expect(answer).toEqual({
      entries: [
        // A user that cannot be read answers as a deleted one.
        { action: "plan_change_scheduled", at: 3, by: null },
        { action: "plan_change_scheduled", at: 2, by: null },
        {
          action: "plan_change_scheduled",
          at: 1,
          by: { userId: "usr_ann", email: "ann@example.test" },
        },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain("sub_sched");
  });
});
