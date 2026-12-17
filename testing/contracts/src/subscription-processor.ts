// SPDX-License-Identifier: AGPL-3.0-only
import type {
  OrganizationSubscription,
  SubscriptionCheckoutOrder,
  SubscriptionPlan,
  SubscriptionProcessor,
  SubscriptionState,
  SubscriptionUpgradeQuote,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The SubscriptionProcessor contract (ADR 0068) that the billing actions rely on. Every processor
// that sells subscriptions runs this suite: the fake in tests, and the Stripe adapter in test mode
// with recorded answers. A Checkout is keyed by its attempt, and expiring it says whether it was
// paid first; an upgrade is keyed by its quote; a plan change is scheduled for the end of the
// period, reported in the subscription's state, and blocks an upgrade until it is cancelled, as an
// invoice awaiting payment does, while only an upgrade awaiting payment blocks a plan change; a
// quote of another organization or of a period that has since renewed is stale; the portal opens
// for a subscription; and a second subscription is cancelled and refunded by its ID. Over its life, a subscription ended or set to end at renewal
// changes no more; one renewing stays active while its invoice awaits payment; and a scheduled
// change applies at renewal, a change of interval moving the billing cycle anchor and never the
// start, after which an upgrade is possible again.

export interface SubscriptionProcessorHarness {
  processor: SubscriptionProcessor;
  /**
   * Three of the processor's configured plans: a monthly one, a monthly one with more emails at a
   * higher price, and an annual one.
   */
  plans: { monthly: SubscriptionPlan; higher: SubscriptionPlan; annual: SubscriptionPlan };
  /** A new organization subscribed to `plan` through a completed Checkout, its first invoice paid. */
  subscribe(plan: SubscriptionPlan): Promise<OrganizationSubscription>;
  /** Pays an open Checkout as its buyer does, which starts its subscription. */
  payCheckout(checkoutId: string): Promise<void>;
  /** The processor's time now, in milliseconds since the Unix epoch. */
  now(): number;
  /** Cancels the subscription to end at renewal, as its admin does in the customer portal. */
  cancelAtRenewal(subscription: OrganizationSubscription): Promise<void>;
  /** Ends the subscription now, as a cancellation in the processor's own dashboard does. */
  endNow(subscription: OrganizationSubscription): Promise<void>;
  /**
   * Moves time to the end of the subscription's period and renews it, its renewal's invoice
   * awaiting payment; a change scheduled for the period's end applies. Only for a subscription
   * that renews: neither ended nor set to end at renewal.
   */
  openRenewal(subscription: OrganizationSubscription): Promise<void>;
  /** Pays a renewal's invoice awaiting payment, finalizing a draft first, at its first attempt. */
  payInvoice(invoiceId: string): Promise<void>;
}

const unique = () => Math.random().toString(36).slice(2, 10);

/** The invoice of a state awaiting payment, as a renewal's is: a draft at first, then open. */
const renewalOf = (state: SubscriptionState | null) =>
  state?.invoices.find((i) => i.status === "draft" || i.status === "open");
const DAY = 86_400_000;

export function describeSubscriptionProcessor(
  name: string,
  harness: () => SubscriptionProcessorHarness,
): void {
  describe(`SubscriptionProcessor contract: ${name}`, () => {
    const order = (
      h: SubscriptionProcessorHarness,
      priceId: string,
    ): SubscriptionCheckoutOrder => ({
      reservation: {
        organizationId: `org_contract_${unique()}`,
        attemptId: `att_${unique()}`,
        priceId,
        userId: `usr_${unique()}`,
        expiresAt: h.now() + DAY,
        checkoutId: null,
      },
      successUrl: "https://app.example.test/billing?checkout=completed",
      cancelUrl: "https://app.example.test/billing?checkout=canceled",
    });

    const quoteOf = (
      subscription: OrganizationSubscription,
      preview: Omit<
        SubscriptionUpgradeQuote,
        "quoteId" | "organizationId" | "subscriptionId" | "userId" | "expiresAt"
      >,
      h: SubscriptionProcessorHarness,
    ): SubscriptionUpgradeQuote => ({
      ...preview,
      quoteId: `quo_${unique()}`,
      organizationId: subscription.organizationId,
      subscriptionId: subscription.subscriptionId,
      userId: `usr_${unique()}`,
      expiresAt: h.now() + DAY,
    });

    it("offers its configured plans, each with its own price, in whole emails and cents", async () => {
      const h = harness();
      const plans = await h.processor.plans();
      for (const p of Object.values(h.plans)) expect(plans).toContainEqual(p);
      expect(new Set(plans.map((p) => p.priceId)).size).toBe(plans.length);
      for (const p of plans) {
        expect(Number.isSafeInteger(p.emailsPerMonth) && p.emailsPerMonth > 0).toBe(true);
        expect(Number.isSafeInteger(p.amountCents) && p.amountCents >= 0).toBe(true);
        expect(["month", "year"]).toContain(p.interval);
        expect(p.currency).toBe("usd");
      }
    });

    it("creates one Checkout per attempt, answering it again for the same attempt, and lets its admin return to it", async () => {
      const h = harness();
      const o = order(h, h.plans.monthly.priceId);
      const first = await h.processor.createSubscriptionCheckout(o);
      expect(first).toMatchObject({ status: "created", id: expect.any(String) });
      if (first.status !== "created") return;
      expect(await h.processor.createSubscriptionCheckout(o)).toMatchObject({
        status: "created",
        id: first.id,
      });
      expect(await h.processor.openCheckoutUrl(first.id)).toEqual(expect.any(String));
    });

    it("expires an open Checkout so it can no longer be paid, answering the same when asked again", async () => {
      const h = harness();
      const created = await h.processor.createSubscriptionCheckout(
        order(h, h.plans.monthly.priceId),
      );
      if (created.status !== "created") throw new Error(created.status);
      expect(await h.processor.expireSubscriptionCheckout(created.id)).toEqual({
        status: "expired",
      });
      expect(await h.processor.openCheckoutUrl(created.id)).toBeNull();
      await expect(h.payCheckout(created.id)).rejects.toThrow();
      expect(await h.processor.expireSubscriptionCheckout(created.id)).toEqual({
        status: "expired",
      });
    });

    it("answers completed, every time, for a Checkout paid before it could be expired", async () => {
      const h = harness();
      const created = await h.processor.createSubscriptionCheckout(
        order(h, h.plans.monthly.priceId),
      );
      if (created.status !== "created") throw new Error(created.status);
      await h.payCheckout(created.id);
      expect(await h.processor.expireSubscriptionCheckout(created.id)).toEqual({
        status: "completed",
      });
      expect(await h.processor.expireSubscriptionCheckout(created.id)).toEqual({
        status: "completed",
      });
    });

    it("refuses a Checkout for a price that is not configured", async () => {
      const h = harness();
      expect(
        await h.processor.createSubscriptionCheckout(order(h, `price_unknown_${unique()}`)),
      ).toEqual({ status: "refused" });
    });

    it("answers no state for a subscription it did not create", async () => {
      const h = harness();
      expect(await h.processor.subscriptionState(`sub_unknown_${unique()}`)).toBeNull();
    });

    it("answers a new subscription's state: its plan, renewal, and paid first invoice, with no change scheduled", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const state = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(state).toMatchObject({
        ...subscription,
        status: "active",
        priceId: h.plans.monthly.priceId,
        endsAtRenewal: false,
        endedAt: null,
        renewsAt: expect.any(Number),
        startedAt: expect.any(Number),
      });
      expect(state!.startedAt).toBeLessThanOrEqual(h.now());
      expect(state?.scheduledChange ?? null).toBeNull();
      expect(state?.invoices).toContainEqual(
        expect.objectContaining({ priceId: h.plans.monthly.priceId, status: "paid" }),
      );
    });

    it("answers a subscription ended at once as ended, keeping its start, and refuses to change it", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const before = await h.processor.subscriptionState(subscription.subscriptionId);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      await h.endNow(subscription);
      const ended = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(ended).toMatchObject({
        status: "ended",
        endedAt: expect.any(Number),
        renewsAt: null,
        startedAt: before?.startedAt,
      });
      expect(await h.processor.previewUpgrade(subscription, h.plans.higher.priceId)).toBeNull();
      const confirmed = await h.processor.confirmUpgrade(quoteOf(subscription, preview, h));
      expect(["stale", "refused"]).toContain(confirmed.status);
      expect(await h.processor.schedulePlanChange(subscription, h.plans.annual.priceId)).toEqual({
        status: "refused",
      });
      expect(await h.processor.subscriptionState(subscription.subscriptionId)).toEqual(ended);
    });

    it("answers a subscription cancelled to end at renewal as still in force, and schedules no change for it", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.higher);
      const before = await h.processor.subscriptionState(subscription.subscriptionId);
      await h.cancelAtRenewal(subscription);
      const cancelled = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(cancelled).toMatchObject({
        status: "active",
        endsAtRenewal: true,
        endedAt: null,
        renewsAt: before?.renewsAt,
      });
      expect(cancelled?.scheduledChange ?? null).toBeNull();
      expect(await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId)).toEqual({
        status: "refused",
      });
      expect(await h.processor.subscriptionState(subscription.subscriptionId)).toEqual(cancelled);
    });

    it("refuses an upgrade while a renewal's invoice awaits payment, leaving the subscription active", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      await h.openRenewal(subscription);
      const renewed = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(renewed).toMatchObject({ status: "active", priceId: h.plans.monthly.priceId });
      expect(renewalOf(renewed)).toMatchObject({ priceId: h.plans.monthly.priceId });
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, preview, h))).toEqual({
        status: "refused",
      });
      expect(await h.processor.subscriptionState(subscription.subscriptionId)).toEqual(renewed);
    });

    it("answers stale for a quote priced in a period that has since renewed, its renewal paid or not, and not for one priced in the new period", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      await h.openRenewal(subscription);
      const renewed = await h.processor.subscriptionState(subscription.subscriptionId);
      const renewal = renewalOf(renewed);
      if (renewal === undefined) throw new Error("no renewal");
      // Its proration was of the period before: confirmed now it would charge for the wrong one.
      // Stale already while the renewal awaits payment, and so not merely refused for it.
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, preview, h))).toEqual({
        status: "stale",
      });
      // Paid, so that no invoice awaiting payment could refuse it.
      await h.payInvoice(renewal.invoiceId);
      const paid = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, preview, h))).toEqual({
        status: "stale",
      });
      expect(await h.processor.subscriptionState(subscription.subscriptionId)).toEqual(paid);
      // A quote priced in the new period is not.
      const again = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (again === null) throw new Error("no preview");
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, again, h))).toMatchObject({
        status: "submitted",
      });
    });

    it("answers stale for a quote naming another organization, changing nothing", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const before = await h.processor.subscriptionState(subscription.subscriptionId);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      const other = { ...subscription, organizationId: `org_contract_${unique()}` };
      expect(await h.processor.confirmUpgrade(quoteOf(other, preview, h))).toEqual({
        status: "stale",
      });
      expect(await h.processor.subscriptionState(subscription.subscriptionId)).toEqual(before);
    });

    it("schedules a plan change while a renewal's invoice awaits payment", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.higher);
      await h.openRenewal(subscription);
      const renewed = await h.processor.subscriptionState(subscription.subscriptionId);
      if (renewed?.renewsAt == null) throw new Error("no renewal");
      expect(renewalOf(renewed)).toMatchObject({ priceId: h.plans.higher.priceId });
      // Only an upgrade awaiting payment refuses a plan change, since the schedule's current
      // phase would undo the upgrade; a renewal's invoice does not.
      const change = { priceId: h.plans.monthly.priceId, at: renewed.renewsAt };
      expect(await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId)).toEqual({
        status: "scheduled",
        scheduleId: expect.any(String),
        change,
      });
      const scheduled = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(scheduled?.scheduledChange).toEqual(change);
      expect(renewalOf(scheduled)).toEqual(renewalOf(renewed));
    });

    it("applies a change of interval at renewal, billing the new price for its year, moving the anchor and keeping the start", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const before = await h.processor.subscriptionState(subscription.subscriptionId);
      if (before?.renewsAt == null) throw new Error("no renewal");
      expect(
        await h.processor.schedulePlanChange(subscription, h.plans.annual.priceId),
      ).toMatchObject({ status: "scheduled" });
      await h.openRenewal(subscription);
      const renewed = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(renewed).toMatchObject({
        priceId: h.plans.annual.priceId,
        billingCycleAnchor: before.renewsAt,
        startedAt: before.startedAt,
      });
      expect(renewed?.scheduledChange ?? null).toBeNull();
      const year = new Date(before.renewsAt);
      year.setUTCFullYear(year.getUTCFullYear() + 1);
      expect(renewed?.renewsAt).toBe(year.getTime());
      expect(renewalOf(renewed)).toMatchObject({
        priceId: h.plans.annual.priceId,
        subscriptionLine: { start: before.renewsAt, end: year.getTime() },
      });
    });

    it("confirms an upgrade once a scheduled downgrade has applied, on the same anchor, and its renewal is paid", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.higher);
      const before = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(
        await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId),
      ).toMatchObject({ status: "scheduled" });
      await h.openRenewal(subscription);
      const renewed = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(renewed).toMatchObject({
        priceId: h.plans.monthly.priceId,
        billingCycleAnchor: before?.billingCycleAnchor,
      });
      expect(renewed?.scheduledChange ?? null).toBeNull();
      const renewal = renewalOf(renewed);
      expect(renewal).toMatchObject({
        priceId: h.plans.monthly.priceId,
        subscriptionLine: { start: before?.renewsAt, end: renewed?.renewsAt },
      });
      await h.payInvoice(renewal!.invoiceId);
      const paid = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(paid?.invoices).toContainEqual(
        expect.objectContaining({ invoiceId: renewal!.invoiceId, status: "paid" }),
      );
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, preview, h))).toMatchObject({
        status: "submitted",
      });
    });

    it("previews an upgrade only to a higher plan of the same interval", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      expect(preview).toMatchObject({
        fromPriceId: h.plans.monthly.priceId,
        toPriceId: h.plans.higher.priceId,
        currency: "usd",
        amountDueCents: expect.any(Number),
        prorationAt: expect.any(Number),
      });
      expect(await h.processor.previewUpgrade(subscription, h.plans.annual.priceId)).toBeNull();
      expect(
        await h.processor.previewUpgrade(subscription, `price_unknown_${unique()}`),
      ).toBeNull();
      const higher = await h.subscribe(h.plans.higher);
      expect(await h.processor.previewUpgrade(higher, h.plans.monthly.priceId)).toBeNull();
    });

    it("confirms an upgrade once per quote, answering a repeat as the first, and stale from another price", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      const stale = quoteOf(subscription, { ...preview, fromPriceId: h.plans.higher.priceId }, h);
      expect(await h.processor.confirmUpgrade(stale)).toEqual({ status: "stale" });
      const quote = quoteOf(subscription, preview, h);
      const first = await h.processor.confirmUpgrade(quote);
      expect(first).toMatchObject({ status: "submitted", invoiceId: expect.any(String) });
      expect(await h.processor.confirmUpgrade(quote)).toEqual(first);
      const state = await h.processor.subscriptionState(subscription.subscriptionId);
      if (first.status === "submitted" && first.paymentStatus === "paid") {
        expect(state?.priceId).toBe(h.plans.higher.priceId);
        expect(state?.invoices).toContainEqual(
          expect.objectContaining({ invoiceId: first.invoiceId, status: "paid" }),
        );
      } else {
        // A pending upgrade leaves the subscription active on its plan until it is paid.
        expect(state).toMatchObject({ status: "active", priceId: h.plans.monthly.priceId });
      }
    });

    it("never confirms a second quote of the same price once one upgraded, paid or awaiting payment", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      const first = await h.processor.confirmUpgrade(quoteOf(subscription, preview, h));
      expect(first).toMatchObject({ status: "submitted" });
      // Paid, the price moved (stale); awaiting payment, an invoice of it awaits (refused).
      const second = await h.processor.confirmUpgrade(quoteOf(subscription, preview, h));
      expect(["stale", "refused"]).toContain(second.status);
    });

    it("refuses a plan change while an upgrade awaits payment, and schedules one once it is paid", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      const upgrade = await h.processor.confirmUpgrade(quoteOf(subscription, preview, h));
      if (upgrade.status !== "submitted") throw new Error(upgrade.status);
      // Not to its plan before the upgrade, which it still is while the upgrade awaits payment.
      const change = await h.processor.schedulePlanChange(subscription, h.plans.annual.priceId);
      expect(change.status).toBe(upgrade.paymentStatus === "paid" ? "scheduled" : "refused");
    });

    it("schedules a downgrade for the end of the period, reports it, and answers it again for the same price", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.higher);
      const renewsAt = (await h.processor.subscriptionState(subscription.subscriptionId))?.renewsAt;
      const scheduled = await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId);
      expect(scheduled).toEqual({
        status: "scheduled",
        scheduleId: expect.any(String),
        change: { priceId: h.plans.monthly.priceId, at: renewsAt },
      });
      const state = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(state?.priceId).toBe(h.plans.higher.priceId);
      expect(state?.scheduledChange).toEqual({ priceId: h.plans.monthly.priceId, at: renewsAt });
      expect(await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId)).toEqual(
        scheduled,
      );
    });

    it("schedules a change of interval, replacing the change scheduled before", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.higher);
      await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId);
      const annual = await h.processor.schedulePlanChange(subscription, h.plans.annual.priceId);
      expect(annual).toMatchObject({
        status: "scheduled",
        change: { priceId: h.plans.annual.priceId },
      });
      expect(
        (await h.processor.subscriptionState(subscription.subscriptionId))?.scheduledChange,
      ).toMatchObject({ priceId: h.plans.annual.priceId });
    });

    it("refuses to schedule the subscription's own price or one that is not configured", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      expect(await h.processor.schedulePlanChange(subscription, h.plans.monthly.priceId)).toEqual({
        status: "refused",
      });
      expect(
        await h.processor.schedulePlanChange(subscription, `price_unknown_${unique()}`),
      ).toEqual({ status: "refused" });
    });

    it("refuses an upgrade while a change is scheduled, and allows it once the change is cancelled", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      await h.processor.schedulePlanChange(subscription, h.plans.annual.priceId);
      const preview = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (preview === null) throw new Error("no preview");
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, preview, h))).toEqual({
        status: "refused",
      });
      expect(await h.processor.cancelScheduledPlanChange(subscription)).toEqual({
        status: "cancelled",
      });
      const state = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(state?.scheduledChange ?? null).toBeNull();
      expect(await h.processor.cancelScheduledPlanChange(subscription)).toEqual({ status: "none" });
      const again = await h.processor.previewUpgrade(subscription, h.plans.higher.priceId);
      if (again === null) throw new Error("no preview");
      expect(await h.processor.confirmUpgrade(quoteOf(subscription, again, h))).toMatchObject({
        status: "submitted",
      });
    });

    it("cancels a second subscription at once and refunds its paid invoices, resolving again once it is", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      await h.processor.cancelSecondSubscription(subscription.subscriptionId);
      const state = await h.processor.subscriptionState(subscription.subscriptionId);
      expect(state).toMatchObject({ status: "ended", endedAt: expect.any(Number), renewsAt: null });
      expect(state?.invoices.filter((i) => i.status === "paid")).not.toEqual([]);
      for (const invoice of state?.invoices.filter((i) => i.status === "paid") ?? []) {
        expect(invoice.reversedAt).toEqual(expect.any(Number));
      }
      await h.processor.cancelSecondSubscription(subscription.subscriptionId);
      expect(await h.processor.subscriptionState(subscription.subscriptionId)).toEqual(state);
    });

    it("fails to cancel a subscription it did not create", async () => {
      const h = harness();
      await expect(
        h.processor.cancelSecondSubscription(`sub_unknown_${unique()}`),
      ).rejects.toThrow();
    });

    it("opens the customer portal for a subscription", async () => {
      const h = harness();
      const subscription = await h.subscribe(h.plans.monthly);
      expect(
        await h.processor.createPortalSession(subscription, "https://app.example.test/billing"),
      ).toMatchObject({ status: "created", id: expect.any(String), url: expect.any(String) });
    });
  });
}
