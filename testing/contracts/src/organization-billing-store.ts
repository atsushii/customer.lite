// SPDX-License-Identifier: AGPL-3.0-only
import {
  effectiveAllowanceAt,
  type BudgetSourceStore,
  type OrganizationBillingStore,
  type SubscriptionInvoice,
  type SubscriptionPlan,
  type SubscriptionState,
  type SubscriptionUpgradeQuote,
  UPGRADE_RETRY_WINDOW_MS,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The OrganizationBillingStore contract (ADR 0068). Every control plane that sells subscriptions
// runs this suite: one pending Checkout per organization; one subscription in force, a second
// refused for good; invoices kept as facts that a late, repeated, or out-of-order read cannot take
// back; the first paid invoice of a recorded price clears the operator's allowance once; one
// upgrade quote claimed at a time, with the invoice its upgrade returned; mails marked once;
// prices recorded once; and the billing history.

export interface OrganizationBillingStoreHarness {
  store: OrganizationBillingStore;
  /** The same control plane's budget sources, which read the allowance the store's records give. */
  budgetSources: BudgetSourceStore;
  /** Inserts a new organization with one workspace and one admin, as workspace creation makes them. */
  seedOrganization(): Promise<{ organizationId: string; workspaceId: string; userId: string }>;
}

const unique = () => Math.random().toString(36).slice(2, 10);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2027, 0, 20, 9);
const T1 = Date.UTC(2027, 1, 20, 9);
const T2 = Date.UTC(2027, 2, 20, 9);

const plan = (emailsPerMonth: number, interval: "month" | "year" = "month"): SubscriptionPlan => ({
  priceId: `price_${emailsPerMonth}_${interval}_${unique()}`,
  emailsPerMonth,
  interval,
  amountCents: emailsPerMonth / 10,
  currency: "usd",
});

const paidInvoice = (
  priceId: string,
  start: number,
  end: number,
  change: Partial<SubscriptionInvoice> = {},
): SubscriptionInvoice => ({
  invoiceId: `in_${unique()}`,
  priceId,
  status: "paid",
  paidAt: start,
  markedUncollectibleAt: null,
  voidedAt: null,
  paymentFailed: false,
  reversedAt: null,
  subscriptionLine: { start, end },
  ...change,
});

const openInvoice = (priceId: string, start: number, end: number) =>
  paidInvoice(priceId, start, end, { status: "open", paidAt: null });

/** The lending window the suite records invoices with. */
const LENDING_WINDOW = 17 * DAY;

/** Read times that only move forward, so each read in a test is newer than the one before. */
let lastRead = T0;
const nextRead = () => ++lastRead;

function stateOf(
  organizationId: string,
  priceId: string,
  invoices: SubscriptionInvoice[],
  change: Partial<SubscriptionState> = {},
): SubscriptionState {
  return {
    organizationId,
    customerId: `cus_${organizationId}`,
    subscriptionId: `sub_${unique()}`,
    status: "active",
    priceId,
    billingCycleAnchor: T0,
    startedAt: T0,
    renewsAt: T1,
    endsAtRenewal: false,
    endedAt: null,
    collectionHalted: false,
    invoices,
    ...change,
  };
}

export function describeOrganizationBillingStore(
  name: string,
  harness: () => OrganizationBillingStoreHarness,
): void {
  describe(`OrganizationBillingStore contract: ${name}`, () => {
    const record = (
      h: OrganizationBillingStoreHarness,
      state: SubscriptionState,
      readAt = nextRead(),
    ) => h.store.recordSubscriptionState(state, { readAt, lendingWindow: LENDING_WINDOW });

    async function subscribed(h: OrganizationBillingStoreHarness, emails = 20_000) {
      const seeded = await h.seedOrganization();
      const p = plan(emails);
      await h.store.recordPrice(p, T0);
      const base = paidInvoice(p.priceId, T0, T1);
      const state = stateOf(seeded.organizationId, p.priceId, [base]);
      await record(h, state);
      return { ...seeded, plan: p, base, state };
    }

    const facts = async (h: OrganizationBillingStoreHarness, organizationId: string) =>
      (await h.budgetSources.allowanceSourcesOf(organizationId))?.subscription ?? null;

    describe("prices", () => {
      it("records a price's terms once, and keeps the first terms of a price that moved", async () => {
        const { store } = harness();
        const p = plan(20_000);
        expect(await store.recordPrice(p, T0)).toBe("recorded");
        expect(await store.recordPrice(p, T1)).toBe("unchanged");
        expect(await store.recordPrice({ ...p, emailsPerMonth: 50_000 }, T1)).toBe("conflict");
        expect(await store.recordPrice({ ...p, interval: "year" }, T1)).toBe("conflict");
      });
    });

    describe("Checkout reservations", () => {
      const reservation = (organizationId: string, userId: string, expiresAt = T0 + DAY) => ({
        organizationId,
        attemptId: `att_${unique()}`,
        priceId: "price_any",
        userId,
        expiresAt,
      });

      it("reserves one pending Checkout per organization until it expires", async () => {
        const { store, seedOrganization } = harness();
        const { organizationId, userId } = await seedOrganization();
        const first = reservation(organizationId, userId);
        expect(await store.reserveCheckout(first, T0)).toEqual({
          outcome: "reserved",
          reservation: { ...first, checkoutId: null },
        });
        const pending = { outcome: "pending", reservation: { ...first, checkoutId: null } };
        expect(await store.reserveCheckout(reservation(organizationId, userId), T0)).toEqual(
          pending,
        );
        expect(await store.reserveCheckout(first, T0 + 1)).toEqual(pending);
        // From its expiry, another can be reserved.
        const next = reservation(organizationId, userId, T0 + 2 * DAY);
        expect(await store.reserveCheckout(next, first.expiresAt)).toEqual({
          outcome: "reserved",
          reservation: { ...next, checkoutId: null },
        });
      });

      it("reserves one of two Checkouts asked for at once", async () => {
        const { store, seedOrganization } = harness();
        const { organizationId, userId } = await seedOrganization();
        const outcomes = await Promise.all(
          [1, 2, 3].map(() => store.reserveCheckout(reservation(organizationId, userId), T0)),
        );
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(["pending", "pending", "reserved"]);
      });

      it("records the Checkout on its reservation, and keeps a refused one only while it has none", async () => {
        const { store, seedOrganization } = harness();
        const { organizationId, userId } = await seedOrganization();
        const first = reservation(organizationId, userId);
        await store.reserveCheckout(first, T0);
        expect(await store.recordCheckoutId(organizationId, "att_other", "cs_1")).toBe("gone");
        await store.releaseRefusedCheckout(organizationId, first.attemptId);
        const second = reservation(organizationId, userId);
        expect((await store.reserveCheckout(second, T0)).outcome).toBe("reserved");
        expect(await store.recordCheckoutId(organizationId, second.attemptId, "cs_2")).toBe(
          "recorded",
        );
        // Its Checkout can still be paid, so it stays.
        await store.releaseRefusedCheckout(organizationId, second.attemptId);
        expect(await store.reserveCheckout(reservation(organizationId, userId), T0)).toEqual({
          outcome: "pending",
          reservation: { ...second, checkoutId: "cs_2" },
        });
      });

      it("keeps a reservation with no Checkout ID when asked to release it as expired", async () => {
        const { store, seedOrganization } = harness();
        const { organizationId, userId } = await seedOrganization();
        const first = reservation(organizationId, userId);
        await store.reserveCheckout(first, T0);
        // No processor confirmed the expiry of a Checkout it was never named.
        await store.releaseExpiredCheckout(organizationId, first.attemptId);
        expect(await store.reserveCheckout(reservation(organizationId, userId), T0)).toEqual({
          outcome: "pending",
          reservation: { ...first, checkoutId: null },
        });
      });

      it("releases the reservation of a Checkout the processor expired, and only that attempt's", async () => {
        const { store, seedOrganization } = harness();
        const { organizationId, userId } = await seedOrganization();
        const first = reservation(organizationId, userId);
        await store.reserveCheckout(first, T0);
        await store.recordCheckoutId(organizationId, first.attemptId, "cs_1");
        await store.releaseExpiredCheckout(organizationId, "att_other");
        expect((await store.reserveCheckout(reservation(organizationId, userId), T0)).outcome).toBe(
          "pending",
        );
        await store.releaseExpiredCheckout(organizationId, first.attemptId);
        const next = reservation(organizationId, userId);
        expect(await store.reserveCheckout(next, T0)).toEqual({
          outcome: "reserved",
          reservation: { ...next, checkoutId: null },
        });
        expect((await store.billingRecordOf(organizationId))?.pendingCheckout?.expiresAt).toBe(
          next.expiresAt,
        );
      });

      it("replaces an expired reservation, its Checkout ID included", async () => {
        const { store, seedOrganization } = harness();
        const { organizationId, userId } = await seedOrganization();
        const first = reservation(organizationId, userId);
        await store.reserveCheckout(first, T0);
        await store.recordCheckoutId(organizationId, first.attemptId, "cs_1");
        const next = reservation(organizationId, userId, T0 + 2 * DAY);
        expect((await store.reserveCheckout(next, first.expiresAt)).outcome).toBe("reserved");
        expect(await store.reserveCheckout(reservation(organizationId, userId), T0 + DAY)).toEqual({
          outcome: "pending",
          reservation: { ...next, checkoutId: null },
        });
      });

      it.each([false, true])(
        "ends the reservation a subscription completes, before it expires (Checkout ID recorded: %s)",
        async (withCheckout) => {
          const h = harness();
          const { organizationId, userId } = await h.seedOrganization();
          const p = plan(20_000);
          await h.store.recordPrice(p, T0);
          const first = reservation(organizationId, userId, T2);
          await h.store.reserveCheckout(first, T0);
          if (withCheckout) await h.store.recordCheckoutId(organizationId, first.attemptId, "cs_1");
          const state = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
          await record(h, state);
          await record(h, { ...state, status: "ended", endedAt: T0 + DAY });
          expect(
            (await h.store.reserveCheckout(reservation(organizationId, userId), T0 + DAY)).outcome,
          ).toBe("reserved");
        },
      );

      it("answers subscribed while a subscription is in force, and ends the reservation it completes", async () => {
        const h = harness();
        const { organizationId, userId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        await h.store.reserveCheckout(reservation(organizationId, userId), T0);
        const state = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
        await record(h, state);
        expect(await h.store.reserveCheckout(reservation(organizationId, userId), T0)).toEqual({
          outcome: "subscribed",
        });
        await record(h, { ...state, status: "ended", endedAt: T1 });
        const next = reservation(organizationId, userId, T1 + DAY);
        expect((await h.store.reserveCheckout(next, T1)).outcome).toBe("reserved");
        // A late event about the ended subscription leaves the new Checkout pending.
        await record(h, { ...state, status: "ended", endedAt: T1 });
        expect(await h.store.reserveCheckout(reservation(organizationId, userId), T1)).toEqual({
          outcome: "pending",
          reservation: { ...next, checkoutId: null },
        });
      });
    });

    describe("subscriptions", () => {
      it("records a state with an end as ended, and throws for one ended with no end time", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        const state = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
        await expect(record(h, { ...state, status: "ended" })).rejects.toThrow();
        expect(await facts(h, organizationId)).toBeNull();
        await record(h, { ...state, status: "active", endedAt: T1 });
        expect((await facts(h, organizationId))?.endedAt).toBe(T1);
        expect(await h.store.subscriptionOf(organizationId)).toBeNull();
      });

      it("records the subscription in force, read back by its organization only", async () => {
        const h = harness();
        const { organizationId, state } = await subscribed(h);
        const other = await h.seedOrganization();
        expect(await h.store.subscriptionOf(organizationId)).toEqual({
          organizationId,
          customerId: state.customerId,
          subscriptionId: state.subscriptionId,
        });
        expect(await h.store.subscriptionOf(other.organizationId)).toBeNull();
      });

      it("refuses a second subscription for good, also once the first has ended", async () => {
        const h = harness();
        const { organizationId, state, plan: p } = await subscribed(h);
        const second = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
        expect(await record(h, second)).toEqual({
          outcome: "second_subscription",
        });
        await record(h, { ...state, status: "ended", endedAt: T1 });
        expect(await record(h, second)).toEqual({
          outcome: "second_subscription",
        });
        expect(await h.store.subscriptionOf(organizationId)).toBeNull();
        // Nothing of it reaches the allowance: the ended first one is still the latest.
        expect((await facts(h, organizationId))?.endedAt).toBe(T1);
      });

      it("refuses a second subscription first read after it ended, when it ended while the first was in force", async () => {
        const h = harness();
        const { organizationId, plan: p } = await subscribed(h);
        // Charged, then cancelled before its first event was processed.
        const second = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)], {
          status: "ended",
          endedAt: T0 + 2 * DAY,
        });
        expect(await record(h, second)).toEqual({ outcome: "second_subscription" });
        expect(await record(h, second)).toEqual({ outcome: "second_subscription" });
      });

      it("records one of two subscriptions completing at once", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        const outcomes = await Promise.all(
          [1, 2].map(() =>
            record(h, stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)])),
          ),
        );
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(["recorded", "second_subscription"]);
      });

      it("answers unknown_organization, recording nothing, for a subscription naming an organization it does not have", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        const unknown = `${organizationId}_unknown`;
        const state = stateOf(unknown, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
        expect(await record(h, state)).toEqual({ outcome: "unknown_organization" });
        expect(await record(h, state)).toEqual({ outcome: "unknown_organization" });
        // No row was left under its ID: one would make this record throw as another's.
        expect(await record(h, { ...state, organizationId })).toEqual({
          outcome: "recorded",
          firstPaid: true,
        });
      });

      it("throws for a subscription another organization holds, also when the read names an unknown one", async () => {
        const h = harness();
        const { organizationId, state } = await subscribed(h);
        const before = await h.store.subscriptionOf(organizationId);
        await expect(
          record(h, { ...state, organizationId: `${organizationId}_unknown` }),
        ).rejects.toThrow();
        expect(await h.store.subscriptionOf(organizationId)).toEqual(before);
      });

      it("throws for a subscription recorded for another organization, recording nothing", async () => {
        const h = harness();
        const { state } = await subscribed(h);
        const other = await h.seedOrganization();
        await expect(
          record(h, { ...state, organizationId: other.organizationId }),
        ).rejects.toThrow();
        expect(await h.store.subscriptionOf(other.organizationId)).toBeNull();
      });

      it("refuses a second subscription that ended after the one in force started, also once that one's anchor was reset later", async () => {
        const h = harness();
        const { organizationId, state, plan: p } = await subscribed(h);
        // A change of interval reset the anchor of the one in force; it started at T0 all the same.
        await record(h, { ...state, billingCycleAnchor: T0 + 5 * DAY });
        const second = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)], {
          status: "ended",
          startedAt: T0 + DAY,
          endedAt: T0 + 2 * DAY,
        });
        expect(await record(h, second)).toEqual({ outcome: "second_subscription" });
      });

      it("keeps the earliest start it read, so a start recorded too late is corrected and a later one never moves it", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        // As migrated: the anchor, reset by a change of interval, as its start.
        const state = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)], {
          startedAt: T0 + 5 * DAY,
          billingCycleAnchor: T0 + 5 * DAY,
        });
        await record(h, state);
        await record(h, { ...state, startedAt: T0 });
        await record(h, { ...state, startedAt: T0 + 6 * DAY, billingCycleAnchor: T0 + 6 * DAY });
        const second = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)], {
          status: "ended",
          startedAt: T0 + DAY,
          endedAt: T0 + 2 * DAY,
        });
        expect(await record(h, second)).toEqual({ outcome: "second_subscription" });
      });

      it("records a subscription that ended exactly when the one in force started, not as a second one", async () => {
        const h = harness();
        const { organizationId, plan: p } = await subscribed(h);
        const earlier = stateOf(
          organizationId,
          p.priceId,
          [paidInvoice(p.priceId, T0 - 31 * DAY, T0)],
          {
            status: "ended",
            endedAt: T0,
          },
        );
        expect(await record(h, earlier)).toEqual({ outcome: "recorded", firstPaid: false });
      });

      it("records an ended subscription read late as ended, not as a second one", async () => {
        const h = harness();
        const { organizationId, state, plan: p } = await subscribed(h);
        const earlier = stateOf(
          organizationId,
          p.priceId,
          [paidInvoice(p.priceId, T0 - 40 * DAY, T0 - 9 * DAY)],
          {
            status: "ended",
            endedAt: T0 - 9 * DAY,
          },
        );
        expect(await record(h, earlier)).toEqual({ outcome: "recorded", firstPaid: false });
        expect((await h.store.subscriptionOf(organizationId))?.subscriptionId).toBe(
          state.subscriptionId,
        );
        expect((await facts(h, organizationId))?.invoices.map((i) => i.invoiceId)).toEqual([
          state.invoices[0]!.invoiceId,
        ]);
      });

      it("gives the allowance the subscription in force, else the one that ended last", async () => {
        const h = harness();
        const { organizationId, state, plan: p } = await subscribed(h);
        await record(h, { ...state, status: "ended", endedAt: T1 });
        const later = stateOf(
          organizationId,
          p.priceId,
          [paidInvoice(p.priceId, T1 + DAY, T2 + DAY)],
          {
            billingCycleAnchor: T1 + DAY,
          },
        );
        await record(h, later);
        expect((await facts(h, organizationId))?.billingCycleAnchor).toBe(T1 + DAY);
        await record(h, { ...later, status: "ended", endedAt: T2 });
        expect(await facts(h, organizationId)).toMatchObject({
          billingCycleAnchor: T1 + DAY,
          endedAt: T2,
        });
      });

      it("never takes back an end, and keeps what the newer of two reads finishing out of order replaced", async () => {
        const h = harness();
        const { organizationId, state, base } = await subscribed(h);
        const reset = T0 + 5 * DAY;
        const newer = {
          ...state,
          billingCycleAnchor: reset,
          invoices: [{ ...base, subscriptionLine: { start: T0, end: reset } }],
        };
        const olderRead = nextRead();
        await record(h, newer);
        await record(h, state, olderRead);
        expect(await facts(h, organizationId)).toMatchObject({
          billingCycleAnchor: reset,
          invoices: [expect.objectContaining({ subscriptionLine: { start: T0, end: reset } })],
        });
        await record(h, { ...newer, status: "ended", endedAt: T1 });
        // A newer read without the end, as a processor that lost it would give.
        await record(h, newer);
        expect((await facts(h, organizationId))?.endedAt).toBe(T1);
        expect(await h.store.subscriptionOf(organizationId)).toBeNull();
      });

      it.each([
        { status: "paused", collectionHalted: false },
        { status: "active", collectionHalted: true },
      ] as const)(
        "records the first read as halted for a subscription $status with collection halted $collectionHalted",
        async (halt) => {
          const h = harness();
          const { organizationId, plan: p, base, state } = await subscribed(h);
          const renewal = openInvoice(p.priceId, T1, T2);
          const read = nextRead();
          await record(h, { ...state, ...halt, invoices: [base, renewal] }, read);
          expect((await facts(h, organizationId))?.invoices).toContainEqual(
            expect.objectContaining({ invoiceId: renewal.invoiceId, haltedAt: read }),
          );
        },
      );

      it("records, for an invoice awaiting payment, its lending window and the first read of the subscription as halted", async () => {
        const h = harness();
        const { organizationId, plan: p, base, state } = await subscribed(h);
        const renewal = openInvoice(p.priceId, T1, T2);
        const invoices = [base, renewal];
        await record(h, { ...state, invoices });
        const renewalFacts = async () =>
          (await facts(h, organizationId))?.invoices.find((i) => i.invoiceId === renewal.invoiceId);
        expect(await renewalFacts()).toMatchObject({
          lendingWindowEnd: T1 + LENDING_WINDOW,
          haltedAt: null,
        });
        const first = nextRead();
        await record(h, { ...state, status: "unpaid", invoices }, first);
        // A later read, with another configured window, moves neither.
        await h.store.recordSubscriptionState(
          { ...state, status: "paused", collectionHalted: true, invoices },
          { readAt: nextRead(), lendingWindow: 28 * DAY },
        );
        await record(h, { ...state, invoices });
        expect(await renewalFacts()).toMatchObject({
          lendingWindowEnd: T1 + LENDING_WINDOW,
          haltedAt: first,
        });
        // A paid invoice records neither: it never lends provisionally.
        expect((await facts(h, organizationId))?.invoices).toContainEqual(
          expect.objectContaining({
            invoiceId: base.invoiceId,
            lendingWindowEnd: null,
            haltedAt: null,
          }),
        );
      });
    });

    describe("invoices", () => {
      it("gives the allowance the invoices of recorded prices, paid or not, with their terms", async () => {
        const h = harness();
        const { organizationId, plan: p, base, state } = await subscribed(h);
        const unpaid = openInvoice(p.priceId, T1, T2);
        const unknownPrice = paidInvoice("price_unrecorded", T1, T2);
        const noLine = paidInvoice(p.priceId, T1, T2, { subscriptionLine: null });
        await record(h, {
          ...state,
          billingCycleAnchor: T0,
          invoices: [base, unpaid, unknownPrice, noLine],
        });
        const read = await facts(h, organizationId);
        expect(read).toEqual({
          billingCycleAnchor: T0,
          endedAt: null,
          invoices: expect.arrayContaining([
            {
              invoiceId: base.invoiceId,
              paidAt: T0,
              failedAt: null,
              reversedAt: null,
              lendingWindowEnd: null,
              haltedAt: null,
              plan: { emailsPerMonth: 20_000, interval: "month" },
              subscriptionLine: { start: T0, end: T1 },
              upgrade: null,
            },
            expect.objectContaining({ invoiceId: unpaid.invoiceId, paidAt: null }),
            expect.objectContaining({ invoiceId: noLine.invoiceId, subscriptionLine: null }),
          ]),
        });
        expect(read?.invoices).toHaveLength(3);
      });

      it("never takes back a paid, uncollectible, or void time, and keeps the first refund or dispute time", async () => {
        const h = harness();
        const { organizationId, base, state } = await subscribed(h);
        const reversed = {
          ...base,
          reversedAt: T0 + 2 * DAY,
          markedUncollectibleAt: T0 + 3 * DAY,
          voidedAt: T0 + 4 * DAY,
        };
        await record(h, { ...state, invoices: [reversed] });
        await record(h, {
          ...state,
          invoices: [{ ...base, reversedAt: T0 + 3 * DAY, markedUncollectibleAt: T0 + 5 * DAY }],
        });
        // A late read from before all of them, finishing last.
        await record(h, { ...state, invoices: [{ ...base, status: "open", paidAt: null }] });
        expect((await facts(h, organizationId))?.invoices).toEqual([
          expect.objectContaining({
            invoiceId: base.invoiceId,
            paidAt: T0,
            failedAt: T0 + 3 * DAY,
            reversedAt: T0 + 2 * DAY,
          }),
        ]);
      });

      it("ends a renewal's lending at the earlier of its uncollectible and void times", async () => {
        const h = harness();
        const { organizationId, plan: p, base, state } = await subscribed(h);
        const renewal = { ...openInvoice(p.priceId, T1, T2), voidedAt: T1 + DAY };
        await record(h, { ...state, invoices: [base, renewal] });
        expect((await facts(h, organizationId))?.invoices).toContainEqual(
          expect.objectContaining({ invoiceId: renewal.invoiceId, failedAt: T1 + DAY }),
        );
      });

      it("takes a refund or dispute recorded on the invoice from a later read", async () => {
        const h = harness();
        const { organizationId, plan: p, state } = await subscribed(h);
        const renewal = paidInvoice(p.priceId, T1, T2);
        await record(h, { ...state, invoices: [...state.invoices, renewal] });
        await record(h, {
          ...state,
          invoices: [...state.invoices, { ...renewal, reversedAt: T1 + DAY }],
        });
        expect((await facts(h, organizationId))?.invoices).toContainEqual(
          expect.objectContaining({ invoiceId: renewal.invoiceId, reversedAt: T1 + DAY }),
        );
      });

      it("keeps each organization's invoices apart", async () => {
        const h = harness();
        const a = await subscribed(h);
        const b = await subscribed(h, 50_000);
        expect((await facts(h, a.organizationId))?.invoices.map((i) => i.invoiceId)).toEqual([
          a.base.invoiceId,
        ]);
        expect((await facts(h, b.organizationId))?.invoices.map((i) => i.invoiceId)).toEqual([
          b.base.invoiceId,
        ]);
      });
    });

    describe("the operator's allowance", () => {
      it("is cleared by the first paid invoice, once, recorded at its paid time", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        await h.budgetSources.setEmailAllowance(organizationId, 10_000, T0 - DAY);
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        const unpaid = stateOf(organizationId, p.priceId, [openInvoice(p.priceId, T0, T1)]);
        await record(h, unpaid);
        expect((await h.budgetSources.emailAllowanceOf(organizationId))?.current.allowance).toBe(
          10_000,
        );
        const invoice = unpaid.invoices[0]!;
        await record(h, {
          ...unpaid,
          invoices: [{ ...invoice, paidAt: T0 + 60_000 }],
        });
        expect(await h.budgetSources.emailAllowanceOf(organizationId)).toMatchObject({
          current: { version: 2, allowance: null },
          changes: [
            { version: 1, allowance: 10_000, changedAt: T0 - DAY },
            { version: 2, allowance: null, changedAt: T0 + 60_000 },
          ],
        });
        // Set again deliberately, it stays through later paid invoices.
        // (An allowance set after the first payment but before it is recorded is the next test.)
        await h.budgetSources.setEmailAllowance(organizationId, 5000, T1);
        await record(h, {
          ...unpaid,
          invoices: [{ ...invoice, paidAt: T0 + 60_000 }, paidInvoice(p.priceId, T1, T2)],
        });
        expect(await h.budgetSources.allowanceSourcesOf(organizationId)).toMatchObject({
          operatorAllowance: 5000,
        });
      });

      it("is not cleared by a first payment recorded after the operator set it again", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        await h.budgetSources.setEmailAllowance(organizationId, 10_000, T0 - DAY);
        // Paid at T0, recorded only after the operator set 5000 at T0 + 1 hour.
        await h.budgetSources.setEmailAllowance(organizationId, 5000, T0 + 3_600_000);
        await record(h, stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]));
        expect((await h.budgetSources.emailAllowanceOf(organizationId))?.current).toEqual({
          version: 2,
          allowance: 5000,
        });
      });

      it("gives way to the paid allowance its records compute", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        await h.budgetSources.setEmailAllowance(organizationId, 10_000, T0 - DAY);
        const sources = async () => {
          const read = await h.budgetSources.allowanceSourcesOf(organizationId);
          if (read === null) throw new Error("the organization was not found");
          return read;
        };
        expect(effectiveAllowanceAt(await sources(), T0)).toMatchObject({
          source: "operator",
          emails: 10_000,
        });
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        await record(h, stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]));
        expect(effectiveAllowanceAt(await sources(), T0)).toEqual({
          source: "paid",
          emails: 20_000,
          start: T0,
          end: T1,
        });
        // No renewal recorded: none, as the operator's allowance was cleared.
        expect(effectiveAllowanceAt(await sources(), T1)).toBeNull();
      });

      it("is not cleared by a paid invoice of a price it has no record of", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        await h.budgetSources.setEmailAllowance(organizationId, 10_000, T0 - DAY);
        await record(
          h,
          stateOf(organizationId, "price_unrecorded", [paidInvoice("price_unrecorded", T0, T1)]),
        );
        expect(await h.budgetSources.allowanceSourcesOf(organizationId)).toMatchObject({
          operatorAllowance: 10_000,
        });
      });

      it("records no change when the first paid invoice finds none set", async () => {
        const h = harness();
        const { organizationId } = await subscribed(h);
        expect(await h.budgetSources.emailAllowanceOf(organizationId)).toMatchObject({
          current: { version: 0, allowance: null },
          changes: [],
        });
      });
    });

    describe("the organization's first paid invoice (ADR 0080)", () => {
      it("is reported to the one write that records it, never before it is paid or again", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        const unpaid = stateOf(organizationId, p.priceId, [openInvoice(p.priceId, T0, T1)]);
        expect(await record(h, unpaid)).toEqual({ outcome: "recorded", firstPaid: false });
        const paid = {
          ...unpaid,
          invoices: [{ ...unpaid.invoices[0]!, status: "paid" as const, paidAt: T0 }],
        };
        expect(await record(h, paid)).toEqual({ outcome: "recorded", firstPaid: true });
        expect(await record(h, paid)).toEqual({ outcome: "recorded", firstPaid: false });
        const renewed = { ...paid, invoices: [...paid.invoices, paidInvoice(p.priceId, T1, T2)] };
        expect(await record(h, renewed)).toEqual({ outcome: "recorded", firstPaid: false });
      });

      it("is reported to one of two writes recording it at once", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        const state = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
        const outcomes = await Promise.all([record(h, state), record(h, state)]);
        expect(outcomes.filter((o) => o.outcome === "recorded" && o.firstPaid)).toHaveLength(1);
      });

      it("is not reported for a paid invoice of a price it has no record of", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        const state = stateOf(organizationId, "price_unrecorded", [
          paidInvoice("price_unrecorded", T0, T1),
        ]);
        expect(await record(h, state)).toEqual({ outcome: "recorded", firstPaid: false });
      });

      it("is reported once per organization", async () => {
        const h = harness();
        const p = plan(20_000);
        await h.store.recordPrice(p, T0);
        for (const { organizationId } of [await h.seedOrganization(), await h.seedOrganization()]) {
          const state = stateOf(organizationId, p.priceId, [paidInvoice(p.priceId, T0, T1)]);
          expect(await record(h, state)).toEqual({ outcome: "recorded", firstPaid: true });
        }
      });
    });

    describe("invoice mails", () => {
      it("marks each mail about an invoice once, for its own organization only", async () => {
        const h = harness();
        const { organizationId, base } = await subscribed(h);
        const other = await h.seedOrganization();
        expect(
          await h.store.markInvoiceMail(other.organizationId, base.invoiceId, "payment_failed", T1),
        ).toBe(false);
        expect(
          await h.store.markInvoiceMail(organizationId, base.invoiceId, "payment_failed", T1),
        ).toBe(true);
        expect(
          await h.store.markInvoiceMail(organizationId, base.invoiceId, "payment_failed", T1 + 1),
        ).toBe(false);
        expect(
          await h.store.markInvoiceMail(organizationId, base.invoiceId, "lending_ended", T1 + 2),
        ).toBe(true);
        expect(
          await h.store.markInvoiceMail(organizationId, "in_missing", "lending_ended", T1),
        ).toBe(false);
      });

      it("marks a mail once when two ask at once", async () => {
        const h = harness();
        const { organizationId, base } = await subscribed(h);
        const marks = await Promise.all(
          [1, 2, 3].map(() =>
            h.store.markInvoiceMail(organizationId, base.invoiceId, "payment_failed", T1),
          ),
        );
        expect(marks.filter(Boolean)).toHaveLength(1);
      });

      it("gives a mark back only to its own time and organization, so it can be marked again", async () => {
        const h = harness();
        const { organizationId, base } = await subscribed(h);
        const other = await h.seedOrganization();
        const mark = (at: number) =>
          h.store.markInvoiceMail(organizationId, base.invoiceId, "payment_failed", at);
        expect(await mark(T1)).toBe(true);
        // Another organization's release, or one of another mark's time, changes nothing.
        await h.store.releaseInvoiceMail(
          other.organizationId,
          base.invoiceId,
          "payment_failed",
          T1,
        );
        await h.store.releaseInvoiceMail(organizationId, base.invoiceId, "payment_failed", T1 + 1);
        await h.store.releaseInvoiceMail(organizationId, base.invoiceId, "lending_ended", T1);
        expect(await mark(T1 + 2)).toBe(false);
        await h.store.releaseInvoiceMail(organizationId, base.invoiceId, "payment_failed", T1);
        expect(await mark(T1 + 3)).toBe(true);
        expect(await mark(T1 + 4)).toBe(false);
      });
    });

    describe("upgrade quotes", () => {
      async function quoted(h: OrganizationBillingStoreHarness) {
        const s = await subscribed(h);
        const to = plan(50_000);
        await h.store.recordPrice(to, T0);
        const quote = (
          change: Partial<SubscriptionUpgradeQuote> = {},
        ): SubscriptionUpgradeQuote => ({
          quoteId: `quo_${unique()}`,
          organizationId: s.organizationId,
          subscriptionId: s.state.subscriptionId,
          userId: s.userId,
          fromPriceId: s.plan.priceId,
          toPriceId: to.priceId,
          amountDueCents: 1000,
          currency: "usd",
          prorationAt: T0 + 10 * DAY,
          expiresAt: T0 + 11 * DAY,
          ...change,
        });
        return { ...s, to, quote };
      }
      const now = T0 + 10 * DAY;

      it("claims one quote of an organization at a time, for its own admin, until it expires or is released", async () => {
        const h = harness();
        const { store } = h;
        const { organizationId, userId, quote } = await quoted(h);
        const first = quote();
        const second = quote();
        await store.recordUpgradeQuote(first);
        await store.recordUpgradeQuote(first);
        await store.recordUpgradeQuote(second);
        expect(
          await store.claimUpgradeQuote(organizationId, first.quoteId, "usr_other", now),
        ).toEqual({
          outcome: "not_found",
        });
        expect(await store.claimUpgradeQuote(organizationId, first.quoteId, userId, now)).toEqual({
          outcome: "claimed",
          quote: first,
        });
        // Claimed again with an unknown outcome, it answers again.
        expect(await store.claimUpgradeQuote(organizationId, first.quoteId, userId, now)).toEqual({
          outcome: "claimed",
          quote: first,
        });
        expect(await store.claimUpgradeQuote(organizationId, second.quoteId, userId, now)).toEqual({
          outcome: "another_in_progress",
        });
        await store.releaseUpgradeQuote(organizationId, first.quoteId);
        expect(
          (await store.claimUpgradeQuote(organizationId, second.quoteId, userId, now)).outcome,
        ).toBe("claimed");
        // An expired quote is not claimed.
        expect(
          await store.claimUpgradeQuote(organizationId, first.quoteId, userId, second.expiresAt),
        ).toEqual({ outcome: "expired" });
      });

      it("lets an expired claim hold back no other quote", async () => {
        const h = harness();
        const { organizationId, userId, quote } = await quoted(h);
        const short = quote({ expiresAt: now + 1000 });
        const long = quote({ expiresAt: now + DAY });
        await h.store.recordUpgradeQuote(short);
        await h.store.recordUpgradeQuote(long);
        expect(
          (await h.store.claimUpgradeQuote(organizationId, short.quoteId, userId, now)).outcome,
        ).toBe("claimed");
        expect(
          (await h.store.claimUpgradeQuote(organizationId, long.quoteId, userId, now)).outcome,
        ).toBe("another_in_progress");
        expect(
          (await h.store.claimUpgradeQuote(organizationId, long.quoteId, userId, short.expiresAt))
            .outcome,
        ).toBe("claimed");
      });

      it("answers used for a quote whose invoice is recorded", async () => {
        const h = harness();
        const { organizationId, userId, quote } = await quoted(h);
        const q = quote();
        await h.store.recordUpgradeQuote(q);
        await h.store.claimUpgradeQuote(organizationId, q.quoteId, userId, now);
        await h.store.recordUpgradeInvoice(organizationId, q.quoteId, `in_${unique()}`);
        await h.store.releaseUpgradeQuote(organizationId, q.quoteId);
        expect(await h.store.claimUpgradeQuote(organizationId, q.quoteId, userId, now)).toEqual({
          outcome: "used",
        });
      });

      it("lets a claimed quote whose invoice is recorded hold back another until released", async () => {
        const h = harness();
        const { organizationId, userId, quote } = await quoted(h);
        const first = quote();
        const second = quote({ prorationAt: now + 1000 });
        await h.store.recordUpgradeQuote(first);
        await h.store.recordUpgradeQuote(second);
        await h.store.claimUpgradeQuote(organizationId, first.quoteId, userId, now);
        await h.store.recordUpgradeInvoice(organizationId, first.quoteId, `in_${unique()}`);
        expect(
          (await h.store.claimUpgradeQuote(organizationId, second.quoteId, userId, now)).outcome,
        ).toBe("another_in_progress");
        await h.store.releaseUpgradeQuote(organizationId, first.quoteId);
        expect(
          (await h.store.claimUpgradeQuote(organizationId, second.quoteId, userId, now)).outcome,
        ).toBe("claimed");
      });

      it("answers expired for a stale quote: off its from price, or priced before an invoiced upgrade", async () => {
        const h = harness();
        const { organizationId, userId, state, quote, to } = await quoted(h);
        const invoiced = quote({ prorationAt: now - DAY });
        const earlier = quote({ prorationAt: now - 2 * DAY });
        const later = quote();
        for (const q of [invoiced, earlier, later]) await h.store.recordUpgradeQuote(q);
        await h.store.recordUpgradeInvoice(organizationId, invoiced.quoteId, `in_${unique()}`);
        expect(
          await h.store.claimUpgradeQuote(organizationId, earlier.quoteId, userId, now),
        ).toEqual({ outcome: "expired" });
        expect(
          (await h.store.claimUpgradeQuote(organizationId, later.quoteId, userId, now)).outcome,
        ).toBe("claimed");
        await h.store.releaseUpgradeQuote(organizationId, later.quoteId);
        await record(h, { ...state, priceId: to.priceId });
        expect(await h.store.claimUpgradeQuote(organizationId, later.quoteId, userId, now)).toEqual(
          {
            outcome: "expired",
          },
        );
      });

      it("claims a quote whose confirmation was attempted again, also stale or expired or while another is claimed, for its retry window", async () => {
        const h = harness();
        const { organizationId, userId, state, quote, to } = await quoted(h);
        const q = quote({ expiresAt: now + HOUR });
        const other = quote();
        for (const each of [q, other]) await h.store.recordUpgradeQuote(each);
        expect(
          (await h.store.claimUpgradeQuote(organizationId, q.quoteId, userId, now)).outcome,
        ).toBe("claimed");
        await h.store.markUpgradeAttempted(organizationId, q.quoteId, now);
        await h.store.markUpgradeAttempted(organizationId, q.quoteId, now + DAY);
        // The upgrade was paid, so a newer read moves the subscription to the quote's price and
        // ends its claim; a later quote is claimed meanwhile, and the quote expires.
        await record(h, { ...state, priceId: to.priceId });
        expect(
          (await h.store.claimUpgradeQuote(organizationId, other.quoteId, userId, now)).outcome,
        ).toBe("expired");
        const later = now + 2 * HOUR;
        expect(await h.store.claimUpgradeQuote(organizationId, q.quoteId, userId, later)).toEqual({
          outcome: "claimed",
          quote: q,
          attempted: true,
        });
        // Never for another admin, nor once its window from the first attempt ended.
        expect(
          (await h.store.claimUpgradeQuote(organizationId, q.quoteId, `usr_${unique()}`, later))
            .outcome,
        ).toBe("not_found");
        expect(
          (
            await h.store.claimUpgradeQuote(
              organizationId,
              q.quoteId,
              userId,
              now + UPGRADE_RETRY_WINDOW_MS,
            )
          ).outcome,
        ).toBe("expired");
        // Once its invoice is recorded, it is used.
        const invoiceId = `in_${unique()}`;
        expect(await h.store.recordUpgradeInvoice(organizationId, q.quoteId, invoiceId)).toBe(
          "recorded",
        );
        expect(
          (await h.store.claimUpgradeQuote(organizationId, q.quoteId, userId, later)).outcome,
        ).toBe("used");
      });

      it("never marks another organization's quote attempted", async () => {
        const h = harness();
        const { organizationId, userId, quote, state, to } = await quoted(h);
        const other = await h.seedOrganization();
        const q = quote();
        await h.store.recordUpgradeQuote(q);
        await h.store.markUpgradeAttempted(other.organizationId, q.quoteId, now);
        await record(h, { ...state, priceId: to.priceId });
        expect(
          (await h.store.claimUpgradeQuote(organizationId, q.quoteId, userId, now)).outcome,
        ).toBe("expired");
      });

      it("answers not_found for another organization's quote", async () => {
        const h = harness();
        const { userId, quote } = await quoted(h);
        const other = await h.seedOrganization();
        const q = quote();
        await h.store.recordUpgradeQuote(q);
        expect(
          await h.store.claimUpgradeQuote(other.organizationId, q.quoteId, userId, now),
        ).toEqual({
          outcome: "not_found",
        });
        expect(await h.store.recordUpgradeInvoice(other.organizationId, q.quoteId, "in_x")).toBe(
          "not_found",
        );
      });

      it("ends the claim once a recorded state shows the subscription on the quote's price", async () => {
        const h = harness();
        const { organizationId, userId, state, quote, to } = await quoted(h);
        const first = quote();
        await h.store.recordUpgradeQuote(first);
        await h.store.claimUpgradeQuote(organizationId, first.quoteId, userId, now);
        // Neither an older read finishing late nor another subscription's read ends it.
        const older = nextRead();
        const newer = nextRead();
        await record(h, state, newer);
        await record(h, { ...state, priceId: to.priceId }, older);
        const other = { ...state, subscriptionId: `sub_${unique()}`, priceId: to.priceId };
        await record(h, other);
        const waiting = quote();
        await h.store.recordUpgradeQuote(waiting);
        expect(
          (await h.store.claimUpgradeQuote(organizationId, waiting.quoteId, userId, now)).outcome,
        ).toBe("another_in_progress");
        await record(h, { ...state, priceId: to.priceId });
        const second = quote({ fromPriceId: to.priceId });
        await h.store.recordUpgradeQuote(second);
        expect(
          (await h.store.claimUpgradeQuote(organizationId, second.quoteId, userId, now)).outcome,
        ).toBe("claimed");
      });

      it("marks the allowance push due when it records an upgrade's invoice, past a push whose version was taken before", async () => {
        const h = harness();
        const { organizationId, quote } = await quoted(h);
        const due = async () =>
          (await h.budgetSources.dueAllowancePushes(now, 10_000)).includes(organizationId);
        const pushed = async () => {
          const version = await h.budgetSources.advanceAllowanceVersion(organizationId, now);
          await h.budgetSources.recordAllowancePushed(organizationId, version!, T2);
        };
        await pushed();
        expect(await due()).toBe(false);
        // With no push in flight, the record alone leaves one due.
        const first = quote();
        await h.store.recordUpgradeQuote(first);
        expect(
          await h.store.recordUpgradeInvoice(organizationId, first.quoteId, `in_${unique()}`),
        ).toBe("recorded");
        expect(await due()).toBe(true);
        await pushed();
        const q = quote();
        await h.store.recordUpgradeQuote(q);
        const invoiceId = `in_${unique()}`;
        // A push that read the sources before the record finishes after it.
        const before = await h.budgetSources.advanceAllowanceVersion(organizationId, now);
        expect(await h.store.recordUpgradeInvoice(organizationId, q.quoteId, invoiceId)).toBe(
          "recorded",
        );
        await h.budgetSources.recordAllowancePushed(organizationId, before!, T2);
        expect(await due()).toBe(true);
        // A record refused as a conflict changes nothing to push.
        await pushed();
        const other = quote();
        await h.store.recordUpgradeQuote(other);
        expect(await h.store.recordUpgradeInvoice(organizationId, other.quoteId, invoiceId)).toBe(
          "conflict",
        );
        expect(await due()).toBe(false);
      });

      it("records the upgrade's invoice once, which the allowance takes as that upgrade", async () => {
        const h = harness();
        const { organizationId, state, quote, to } = await quoted(h);
        const q = quote();
        await h.store.recordUpgradeQuote(q);
        const invoiceId = `in_${unique()}`;
        expect(await h.store.recordUpgradeInvoice(organizationId, q.quoteId, invoiceId)).toBe(
          "recorded",
        );
        expect(await h.store.recordUpgradeInvoice(organizationId, q.quoteId, invoiceId)).toBe(
          "recorded",
        );
        expect(await h.store.recordUpgradeInvoice(organizationId, q.quoteId, "in_other")).toBe(
          "conflict",
        );
        const other = quote();
        await h.store.recordUpgradeQuote(other);
        expect(await h.store.recordUpgradeInvoice(organizationId, other.quoteId, invoiceId)).toBe(
          "conflict",
        );
        expect(
          await h.store.recordUpgradeInvoice(organizationId, `quo_${unique()}`, invoiceId),
        ).toBe("not_found");
        await record(h, {
          ...state,
          priceId: to.priceId,
          invoices: [
            ...state.invoices,
            paidInvoice(to.priceId, q.prorationAt, T1, { invoiceId, paidAt: q.prorationAt + 1000 }),
          ],
        });
        expect((await facts(h, organizationId))?.invoices).toContainEqual({
          invoiceId,
          paidAt: q.prorationAt + 1000,
          failedAt: null,
          reversedAt: null,
          lendingWindowEnd: null,
          haltedAt: null,
          plan: { emailsPerMonth: 50_000, interval: "month" },
          subscriptionLine: { start: q.prorationAt, end: T1 },
          upgrade: { prorationAt: q.prorationAt, previousEmailsPerMonth: 20_000 },
        });
      });

      it("leaves out an upgrade's invoice whose previous price has no record", async () => {
        const h = harness();
        const { organizationId, state, quote, to } = await quoted(h);
        const q = quote({ fromPriceId: "price_unrecorded" });
        await h.store.recordUpgradeQuote(q);
        const invoiceId = `in_${unique()}`;
        await h.store.recordUpgradeInvoice(organizationId, q.quoteId, invoiceId);
        await record(h, {
          ...state,
          invoices: [...state.invoices, paidInvoice(to.priceId, q.prorationAt, T1, { invoiceId })],
        });
        expect((await facts(h, organizationId))?.invoices.map((i) => i.invoiceId)).toEqual([
          state.invoices[0]!.invoiceId,
        ]);
      });

      it("refuses as an upgrade's an invoice recorded as a base or for another subscription", async () => {
        const h = harness();
        const { organizationId, base, quote } = await quoted(h);
        const q = quote();
        await h.store.recordUpgradeQuote(q);
        // The renewal or creation invoice, whose line starts before the quote's instant.
        expect(await h.store.recordUpgradeInvoice(organizationId, q.quoteId, base.invoiceId)).toBe(
          "conflict",
        );
        const elsewhere = await subscribed(h);
        expect(
          await h.store.recordUpgradeInvoice(organizationId, q.quoteId, elsewhere.base.invoiceId),
        ).toBe("conflict");
        expect(await facts(h, organizationId)).toMatchObject({
          invoices: [expect.objectContaining({ invoiceId: base.invoiceId, upgrade: null })],
        });
      });
    });

    describe("billing history", () => {
      it("records each action once by its ID, oldest first, per organization", async () => {
        const h = harness();
        const { organizationId, userId } = await h.seedOrganization();
        const other = await h.seedOrganization();
        const entry = (at: number, action: "checkout_started" | "portal_opened") => ({
          id: `obh_${unique()}`,
          organizationId,
          userId,
          action,
          reference: action === "checkout_started" ? `cs_${unique()}` : null,
          at,
        });
        const later = entry(T1, "portal_opened");
        const earlier = entry(T0, "checkout_started");
        await h.store.recordBillingAction(later);
        await h.store.recordBillingAction(earlier);
        await h.store.recordBillingAction({ ...earlier, at: T2 });
        expect(await h.store.billingHistoryOf(organizationId, 10)).toEqual([later, earlier]);
        // The latest `limit`, newest first.
        expect(await h.store.billingHistoryOf(organizationId, 1)).toEqual([later]);
        expect(await h.store.billingHistoryOf(other.organizationId, 10)).toEqual([]);
      });
    });

    describe("billing record", () => {
      it("answers an organization with no subscription and its workspace, and null for an unknown one", async () => {
        const h = harness();
        const { organizationId } = await h.seedOrganization();
        expect(await h.store.billingRecordOf(organizationId)).toEqual({
          organizationId,
          workspaceCount: 1,
          subscription: null,
          pendingCheckout: null,
        });
        expect(await h.store.billingRecordOf(`org_unknown_${unique()}`)).toBeNull();
      });

      it("answers the pending Checkout's expiry while one is reserved", async () => {
        const h = harness();
        const { organizationId, userId } = await h.seedOrganization();
        await h.store.reserveCheckout(
          {
            organizationId,
            attemptId: `att_${unique()}`,
            priceId: "price_any",
            userId,
            expiresAt: T0 + DAY,
          },
          T0,
        );
        expect(await h.store.billingRecordOf(organizationId)).toMatchObject({
          pendingCheckout: { expiresAt: T0 + DAY, plan: null },
        });
      });

      it("answers the pending Checkout's plan when its price is on record", async () => {
        const h = harness();
        const { organizationId, userId } = await h.seedOrganization();
        const p = plan(50_000);
        await h.store.recordPrice(p, T0);
        await h.store.reserveCheckout(
          {
            organizationId,
            attemptId: `att_${unique()}`,
            priceId: p.priceId,
            userId,
            expiresAt: T0 + DAY,
          },
          T0,
        );
        expect(await h.store.billingRecordOf(organizationId)).toMatchObject({
          pendingCheckout: { expiresAt: T0 + DAY, plan: p },
        });
      });

      it("answers the subscription as last read, with its plan, its invoices, and the newest read's scheduled change", async () => {
        const h = harness();
        const { organizationId, plan: p, base, state } = await subscribed(h);
        const lower = plan(10_000);
        await h.store.recordPrice(lower, T0);
        const renewal = {
          ...openInvoice(p.priceId, T1, T2),
          paymentFailed: true,
        };
        const read = nextRead();
        await record(
          h,
          {
            ...state,
            invoices: [base, renewal],
            status: "payment_due",
            scheduledChange: { priceId: lower.priceId, at: T2 },
          },
          read,
        );
        // An older read finishing later changes nothing it replaced.
        await record(h, { ...state, scheduledChange: null }, T0 - 1);
        expect(await h.store.billingRecordOf(organizationId)).toEqual({
          organizationId,
          workspaceCount: 1,
          pendingCheckout: null,
          subscription: {
            organizationId,
            customerId: state.customerId,
            subscriptionId: state.subscriptionId,
            status: "payment_due",
            priceId: p.priceId,
            plan: p,
            renewsAt: T1,
            endsAtRenewal: false,
            endedAt: null,
            scheduledChange: { priceId: lower.priceId, at: T2, plan: lower },
            invoices: [
              {
                invoiceId: base.invoiceId,
                priceId: p.priceId,
                status: "paid",
                paymentFailed: false,
                subscriptionLine: { start: T0, end: T1 },
                lendingWindowEnd: null,
                upgrade: false,
              },
              {
                invoiceId: renewal.invoiceId,
                priceId: p.priceId,
                status: "open",
                paymentFailed: true,
                subscriptionLine: { start: T1, end: T2 },
                lendingWindowEnd: T1 + LENDING_WINDOW,
                upgrade: false,
              },
            ],
          },
        });
        // A newer read without a scheduled change clears it; a state that omits it reads as none.
        const { scheduledChange: _omitted, ...withoutField } = { ...state, scheduledChange: null };
        await record(h, withoutField);
        expect(await h.store.billingRecordOf(organizationId)).toMatchObject({
          subscription: { scheduledChange: null },
        });
      });

      it("answers a scheduled change to a price with no record without its plan", async () => {
        const h = harness();
        const { organizationId, state } = await subscribed(h);
        await record(h, { ...state, scheduledChange: { priceId: "price_unrecorded", at: T1 } });
        expect(await h.store.billingRecordOf(organizationId)).toMatchObject({
          subscription: { scheduledChange: { priceId: "price_unrecorded", at: T1, plan: null } },
        });
      });

      it("never answers another organization's subscription", async () => {
        const h = harness();
        await subscribed(h);
        const other = await h.seedOrganization();
        expect(await h.store.billingRecordOf(other.organizationId)).toMatchObject({
          subscription: null,
        });
      });
    });
  });
}
