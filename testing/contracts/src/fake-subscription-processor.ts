// SPDX-License-Identifier: AGPL-3.0-only
import type {
  Clock,
  HostedPageOutcome,
  OrganizationSubscription,
  PlanChangeCancelOutcome,
  PlanChangeOutcome,
  SubscriptionCheckoutExpiry,
  SubscriptionCheckoutOrder,
  SubscriptionInvoice,
  SubscriptionPlan,
  SubscriptionProcessor,
  SubscriptionState,
  SubscriptionUpgradeOutcome,
  SubscriptionUpgradeQuote,
} from "@customer-lite/core";

/**
 * A fault the next call of a method answers: `refused`, `unknown`, or a throw instead of doing
 * anything, or `lost`: a Checkout or an upgrade is made and then answered `unknown`, as a response
 * lost on the way back; any other call answers `unknown` without doing anything.
 */
export type FakeProcessorFault = "refused" | "unknown" | "throw" | "lost";

type FaultyMethod =
  | "plans"
  | "createSubscriptionCheckout"
  | "expireSubscriptionCheckout"
  | "previewUpgrade"
  | "confirmUpgrade"
  | "schedulePlanChange"
  | "cancelScheduledPlanChange"
  | "createPortalSession"
  | "cancelSecondSubscription";

interface FakeCheckout {
  id: string;
  order: SubscriptionCheckoutOrder;
  status: "open" | "complete" | "expired";
}

interface FakeSubscription {
  organizationId: string;
  customerId: string;
  subscriptionId: string;
  priceId: string;
  anchor: number;
  startedAt: number;
  periodStart: number;
  periodEnd: number;
  endsAtRenewal: boolean;
  endedAt: number | null;
  invoices: SubscriptionInvoice[];
  schedule: { scheduleId: string; priceId: string } | null;
}

/** `at` moved by `months` calendar months in UTC, as a processor bills a month or a year. */
function addMonths(at: number, months: number): number {
  const d = new Date(at);
  return Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() + months,
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

/** How many fakes were made, so each names its objects apart. */
let fakeInstances = 0;

/**
 * A `SubscriptionProcessor` for tests (ADR 0068), which passes `describeSubscriptionProcessor`: it
 * sells the configured plans through Checkouts keyed by their attempt, which it also expires,
 * holds subscriptions in memory, previews and confirms upgrades keyed by their quote, schedules
 * plan changes for the end of the period, and opens portal sessions. A test completes a Checkout
 * with `completeCheckout`, and makes the next call of a method fail with `failNext`. It sells no
 * credit pack.
 */
export function createFakeSubscriptionProcessor(options: {
  clock: Clock;
  plans: readonly SubscriptionPlan[];
  /** How a confirmed upgrade's invoice is paid: at once, or left awaiting the admin. */
  upgradePayment?: "paid" | "pending";
}) {
  // Each fake names its objects apart from every other's, as one processor account does, so fakes
  // of successive tests never answer an ID a store holds already.
  const instance = (fakeInstances += 1);
  let sequence = 0;
  const next = (prefix: string) => `${prefix}_fake${instance}_${++sequence}`;
  const checkouts = new Map<string, FakeCheckout>();
  const checkoutOfAttempt = new Map<string, string>();
  const subscriptions = new Map<string, FakeSubscription>();
  const upgrades = new Map<string, SubscriptionUpgradeOutcome>();
  const faults = new Map<FaultyMethod, FakeProcessorFault[]>();
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const settings = { upgradePayment: options.upgradePayment ?? "paid" };

  const planOf = (priceId: string) => options.plans.find((p) => p.priceId === priceId);
  const now = () => options.clock.now();

  /** The fault the next call of `method` answers, if one is queued; a `throw` throws. */
  function fault(method: FaultyMethod, args: unknown[]): "refused" | "unknown" | "lost" | null {
    calls.push({ method, args });
    const queued = faults.get(method)?.shift() ?? null;
    if (queued === "throw") throw new Error(`the fake processor's ${method} failed`);
    return queued;
  }

  /** What a call answers once it did its work: `unknown` when its answer is to be lost. */
  const answer = <T>(failed: "lost" | null, outcome: T): T | { status: "unknown" } =>
    failed === "lost" ? { status: "unknown" } : outcome;

  function stateOf(s: FakeSubscription): SubscriptionState {
    const ended = s.endedAt !== null;
    return {
      organizationId: s.organizationId,
      customerId: s.customerId,
      subscriptionId: s.subscriptionId,
      // An invoice awaiting payment leaves it active, as a renewal's does: its first was paid at
      // Checkout, and an upgrade's is a pending update.
      status: ended ? "ended" : "active",
      collectionHalted: false,
      priceId: s.priceId,
      billingCycleAnchor: s.anchor,
      startedAt: s.startedAt,
      renewsAt: ended ? null : s.periodEnd,
      endsAtRenewal: s.endsAtRenewal,
      endedAt: s.endedAt,
      invoices: s.invoices.map((i) => ({ ...i })),
      scheduledChange:
        s.schedule === null ? null : { priceId: s.schedule.priceId, at: s.periodEnd },
    };
  }

  function subscriptionOf(subscriptionId: string): FakeSubscription {
    const s = subscriptions.get(subscriptionId);
    if (s === undefined) throw new Error(`no subscription ${subscriptionId}`);
    return s;
  }

  /** The subscription in force with these references; undefined if unknown or ended. */
  const live = (subscription: OrganizationSubscription) => {
    const s = subscriptions.get(subscription.subscriptionId);
    return s !== undefined && s.endedAt === null && s.customerId === subscription.customerId
      ? s
      : undefined;
  };

  const processor: SubscriptionProcessor = {
    name: "fake-subscriptions",
    async createCheckout() {
      return { status: "failed" };
    },
    async expireCheckout() {
      return { status: "ended" };
    },
    async readWebhook() {
      return { kind: "ignored" };
    },
    // It sells no credit packs, so it holds no payment a grant records.
    async paymentReversal() {
      return null;
    },
    async plans() {
      if (fault("plans", []) !== null) throw new Error("the fake processor's plans failed");
      return options.plans.map((p) => ({ ...p }));
    },
    async createSubscriptionCheckout(order): Promise<HostedPageOutcome> {
      const failed = fault("createSubscriptionCheckout", [order]);
      if (failed === "refused" || failed === "unknown") return { status: failed };
      const known = checkoutOfAttempt.get(order.reservation.attemptId);
      if (known !== undefined) {
        return answer(failed, {
          status: "created",
          id: known,
          url: `https://checkout.fake.test/${known}`,
        });
      }
      if (planOf(order.reservation.priceId) === undefined) return { status: "refused" };
      const id = next("cs");
      checkouts.set(id, { id, order, status: "open" });
      checkoutOfAttempt.set(order.reservation.attemptId, id);
      return answer(failed, { status: "created", id, url: `https://checkout.fake.test/${id}` });
    },
    async openCheckoutUrl(checkoutId) {
      const checkout = checkouts.get(checkoutId);
      return checkout?.status === "open" && now() < checkout.order.reservation.expiresAt
        ? `https://checkout.fake.test/${checkoutId}`
        : null;
    },
    async expireSubscriptionCheckout(checkoutId): Promise<SubscriptionCheckoutExpiry> {
      const failed = fault("expireSubscriptionCheckout", [checkoutId]);
      if (failed !== null && failed !== "lost") return { status: "unknown" };
      const checkout = checkouts.get(checkoutId);
      if (checkout === undefined) return { status: "unknown" };
      if (checkout.status === "open") checkout.status = "expired";
      return answer(failed, {
        status: checkout.status === "complete" ? "completed" : "expired",
      } as const);
    },
    async subscriptionState(subscriptionId) {
      const s = subscriptions.get(subscriptionId);
      return s === undefined ? null : stateOf(s);
    },
    async previewUpgrade(subscription, toPriceId) {
      const failed = fault("previewUpgrade", [subscription, toPriceId]);
      if (failed !== null) throw new Error(`the fake processor's preview failed: ${failed}`);
      const s = live(subscription);
      const from = s && planOf(s.priceId);
      const to = planOf(toPriceId);
      if (s === undefined || from === undefined || to === undefined) return null;
      if (to.interval !== from.interval || to.amountCents <= from.amountCents) return null;
      const at = now();
      const left = Math.max(s.periodEnd - at, 0) / (s.periodEnd - s.periodStart);
      return {
        fromPriceId: from.priceId,
        toPriceId,
        amountDueCents: Math.round((to.amountCents - from.amountCents) * left),
        currency: "usd",
        prorationAt: at,
      };
    },
    async confirmUpgrade(quote: SubscriptionUpgradeQuote): Promise<SubscriptionUpgradeOutcome> {
      const failed = fault("confirmUpgrade", [quote]);
      if (failed === "refused" || failed === "unknown") return { status: failed };
      const answered = upgrades.get(quote.quoteId);
      if (answered !== undefined) return answer(failed, answered);
      const s = subscriptions.get(quote.subscriptionId);
      let outcome: SubscriptionUpgradeOutcome;
      if (
        s === undefined ||
        s.organizationId !== quote.organizationId ||
        s.endedAt !== null ||
        s.priceId !== quote.fromPriceId ||
        // Quoted in a period that has since renewed: its proration is not this period's.
        quote.prorationAt < s.periodStart
      ) {
        outcome = { status: "stale" };
      } else if (
        s.schedule !== null ||
        planOf(quote.toPriceId) === undefined ||
        s.invoices.some((i) => i.status === "draft" || i.status === "open")
      ) {
        outcome = { status: "refused" };
      } else {
        const invoiceId = next("in");
        const paid = settings.upgradePayment === "paid";
        s.invoices.push({
          invoiceId,
          priceId: quote.toPriceId,
          status: paid ? "paid" : "open",
          paidAt: paid ? now() : null,
          markedUncollectibleAt: null,
          voidedAt: null,
          paymentFailed: false,
          reversedAt: null,
          subscriptionLine: { start: quote.prorationAt, end: s.periodEnd },
        });
        if (paid) s.priceId = quote.toPriceId;
        outcome = {
          status: "submitted",
          invoiceId,
          paymentStatus: paid ? "paid" : "pending",
          paymentUrl: paid ? null : `https://invoice.fake.test/${invoiceId}`,
        };
      }
      upgrades.set(quote.quoteId, outcome);
      return answer(failed, outcome);
    },
    async schedulePlanChange(subscription, toPriceId): Promise<PlanChangeOutcome> {
      const failed = fault("schedulePlanChange", [subscription, toPriceId]);
      if (failed !== null) return { status: failed === "lost" ? "unknown" : failed };
      const s = live(subscription);
      if (s === undefined || s.endsAtRenewal || s.priceId === toPriceId) {
        return { status: "refused" };
      }
      // An upgrade awaiting payment: its invoice, open, of another price than the plan's.
      if (s.invoices.some((i) => i.status === "open" && i.priceId !== s.priceId)) {
        return { status: "refused" };
      }
      if (planOf(toPriceId) === undefined) return { status: "refused" };
      s.schedule =
        s.schedule?.priceId === toPriceId
          ? s.schedule
          : { scheduleId: s.schedule?.scheduleId ?? next("sub_sched"), priceId: toPriceId };
      return {
        status: "scheduled",
        scheduleId: s.schedule.scheduleId,
        change: { priceId: toPriceId, at: s.periodEnd },
      };
    },
    async cancelScheduledPlanChange(subscription): Promise<PlanChangeCancelOutcome> {
      const failed = fault("cancelScheduledPlanChange", [subscription]);
      if (failed !== null) return { status: failed === "lost" ? "unknown" : failed };
      const s = live(subscription);
      if (s === undefined) return { status: "refused" };
      if (s.schedule === null) return { status: "none" };
      s.schedule = null;
      return { status: "cancelled" };
    },
    async createPortalSession(subscription, returnUrl): Promise<HostedPageOutcome> {
      const failed = fault("createPortalSession", [subscription, returnUrl]);
      if (failed !== null) return { status: failed === "lost" ? "unknown" : failed };
      if (!subscriptions.has(subscription.subscriptionId)) return { status: "refused" };
      const id = next("bps");
      return { status: "created", id, url: `https://portal.fake.test/${id}` };
    },
    async cancelSecondSubscription(subscriptionId): Promise<void> {
      if (fault("cancelSecondSubscription", [subscriptionId]) !== null) {
        throw new Error("the fake processor did not answer the cancellation");
      }
      const s = subscriptions.get(subscriptionId);
      if (s === undefined) throw new Error(`no subscription ${subscriptionId}`);
      const at = now();
      s.endedAt ??= at;
      s.schedule = null;
      for (const invoice of s.invoices) {
        if (invoice.status === "paid") invoice.reversedAt ??= at;
      }
    },
  };

  return {
    processor,
    /** Every call of the methods that can fail, in order, with its arguments. */
    calls,
    /** How a confirmed upgrade's invoice is paid from now on. */
    settings,
    /** Makes the next call of `method` answer `as` (or throw), once per call queued. */
    failNext(method: FaultyMethod, as: FakeProcessorFault): void {
      faults.set(method, [...(faults.get(method) ?? []), as]);
    },
    /**
     * Completes an open Checkout as its buyer paying: the subscription it sells starts now, for
     * the reservation's organization, with its first invoice paid. Answers the subscription's state.
     */
    completeCheckout(checkoutId: string): SubscriptionState {
      const checkout = checkouts.get(checkoutId);
      if (checkout?.status !== "open") throw new Error(`no open Checkout ${checkoutId}`);
      const { reservation } = checkout.order;
      const plan = planOf(reservation.priceId);
      if (plan === undefined) throw new Error(`no plan ${reservation.priceId}`);
      checkout.status = "complete";
      const start = now();
      const end = addMonths(start, plan.interval === "year" ? 12 : 1);
      const subscription: FakeSubscription = {
        organizationId: reservation.organizationId,
        customerId: next("cus"),
        subscriptionId: next("sub"),
        priceId: plan.priceId,
        anchor: start,
        startedAt: start,
        periodStart: start,
        periodEnd: end,
        endsAtRenewal: false,
        endedAt: null,
        invoices: [
          {
            invoiceId: next("in"),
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
        schedule: null,
      };
      subscriptions.set(subscription.subscriptionId, subscription);
      return stateOf(subscription);
    },
    /** Cancels the subscription to end at renewal, as its admin does in the customer portal. */
    cancelAtRenewal(subscriptionId: string): void {
      subscriptionOf(subscriptionId).endsAtRenewal = true;
    },
    /** Ends the subscription now, as a cancellation in the processor's dashboard does. */
    endNow(subscriptionId: string): void {
      const s = subscriptionOf(subscriptionId);
      s.endedAt ??= now();
      s.schedule = null;
    },
    /**
     * Renews the subscription into its next period with the renewal's invoice open, awaiting
     * payment, as at a renewal whose first attempt has not been paid yet. A scheduled change
     * applies, and one to another interval moves the billing cycle anchor to the renewal.
     */
    openRenewal(subscriptionId: string): void {
      const s = subscriptionOf(subscriptionId);
      if (s.endedAt !== null || s.endsAtRenewal) {
        throw new Error(`subscription ${subscriptionId} does not renew`);
      }
      const start = s.periodEnd;
      if (s.schedule !== null) {
        if (planOf(s.schedule.priceId)?.interval !== planOf(s.priceId)?.interval) s.anchor = start;
        s.priceId = s.schedule.priceId;
        s.schedule = null;
      }
      const plan = planOf(s.priceId);
      if (plan === undefined) throw new Error(`no plan ${s.priceId}`);
      const end = addMonths(start, plan.interval === "year" ? 12 : 1);
      s.periodStart = start;
      s.periodEnd = end;
      s.invoices.push({
        invoiceId: next("in"),
        priceId: s.priceId,
        status: "open",
        paidAt: null,
        markedUncollectibleAt: null,
        voidedAt: null,
        paymentFailed: false,
        reversedAt: null,
        subscriptionLine: { start, end },
      });
    },
    /** Pays the current period's renewal invoice awaiting payment, at its first attempt. */
    payInvoice(invoiceId: string): void {
      for (const s of subscriptions.values()) {
        const invoice = s.invoices.find((i) => i.invoiceId === invoiceId);
        if (
          invoice?.status !== "open" ||
          invoice.priceId !== s.priceId ||
          invoice.subscriptionLine?.start !== s.periodStart
        ) {
          continue;
        }
        invoice.status = "paid";
        invoice.paidAt = now();
        return;
      }
      throw new Error(`no open invoice ${invoiceId}`);
    },
    /** The organization's subscription references, from a state the fake answered. */
    referencesOf(state: SubscriptionState): OrganizationSubscription {
      return {
        organizationId: state.organizationId,
        customerId: state.customerId,
        subscriptionId: state.subscriptionId,
      };
    },
  };
}

export type FakeSubscriptionProcessor = ReturnType<typeof createFakeSubscriptionProcessor>;
