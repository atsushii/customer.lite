// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  type AllowanceInvoice,
  allowancePeriodAt,
  allowancePushAt,
  effectiveAllowanceAt,
  lendingWindowOf,
  paidAllowanceAt,
  renewalLendingAt,
  type SubscriptionAllowanceFacts,
  upgradeEmailsAt,
} from "../src/index";

// ADR 0068: an organization's effective allowance. A paid allowance's period follows its
// subscription (an annual plan's months start at the billing cycle anchor); it is computed from
// the subscription's invoices, never accumulated; a renewal lends while its invoice awaits
// payment, until Stripe's retries end; the operator's allowance keeps the UTC calendar month and
// applies only while no paid allowance is valid.

const SECOND = 1000;
const DAY = 86_400_000;
const at = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) =>
  Date.UTC(y, m - 1, d, h, mi, s);

const monthly = { emailsPerMonth: 20_000, interval: "month" as const };
const annual = { emailsPerMonth: 20_000, interval: "year" as const };

function invoice(change: Partial<AllowanceInvoice> & { id: string }): AllowanceInvoice {
  const { id, ...rest } = change;
  return {
    invoiceId: id,
    paidAt: rest.subscriptionLine?.start ?? 0,
    failedAt: null,
    reversedAt: null,
    lendingWindowEnd: null,
    haltedAt: null,
    plan: monthly,
    subscriptionLine: null,
    upgrade: null,
    ...rest,
  };
}

describe("allowance period of a subscription", () => {
  it("is the subscription period on a monthly plan", () => {
    const sub = {
      anchor: at(2027, 1, 20, 9),
      interval: "month" as const,
      periodStart: at(2027, 2, 20, 9),
      periodEnd: at(2027, 3, 20, 9),
    };
    expect(allowancePeriodAt(sub, at(2027, 3, 1))).toEqual({
      start: at(2027, 2, 20, 9),
      end: at(2027, 3, 20, 9),
    });
  });

  // The anchor's day and time of day, or the month's last day when it has no such day, and back
  // to the day the month after, as Stripe bills a monthly subscription.
  it.each([
    [28, [at(2027, 2, 28, 10, 20, 30), at(2027, 3, 28, 10, 20, 30), at(2027, 4, 28, 10, 20, 30)]],
    [29, [at(2027, 2, 28, 10, 20, 30), at(2027, 3, 29, 10, 20, 30), at(2027, 4, 29, 10, 20, 30)]],
    [30, [at(2027, 2, 28, 10, 20, 30), at(2027, 3, 30, 10, 20, 30), at(2027, 4, 30, 10, 20, 30)]],
    [31, [at(2027, 2, 28, 10, 20, 30), at(2027, 3, 31, 10, 20, 30), at(2027, 4, 30, 10, 20, 30)]],
  ])(
    "starts an annual plan anchored on the %ith of January on its day, or the month's last",
    (day, starts) => {
      const anchor = at(2027, 1, day, 10, 20, 30);
      const sub = {
        anchor,
        interval: "year" as const,
        periodStart: anchor,
        periodEnd: at(2028, 1, day, 10, 20, 30),
      };
      expect(allowancePeriodAt(sub, anchor)).toEqual({ start: anchor, end: starts[0] });
      for (let i = 0; i < starts.length - 1; i++) {
        // The first and last instants of each month belong to it; the next starts at its end.
        expect(allowancePeriodAt(sub, starts[i]!)).toEqual({
          start: starts[i],
          end: starts[i + 1],
        });
        expect(allowancePeriodAt(sub, starts[i + 1]! - 1)).toEqual({
          start: starts[i],
          end: starts[i + 1],
        });
      }
    },
  );

  it("follows an anchor on 29 February into years without one and back", () => {
    const anchor = at(2028, 2, 29, 12);
    const sub = {
      anchor,
      interval: "year" as const,
      periodStart: anchor,
      periodEnd: at(2029, 2, 28, 12),
    };
    expect(allowancePeriodAt(sub, at(2028, 3, 30))).toEqual({
      start: at(2028, 3, 29, 12),
      end: at(2028, 4, 29, 12),
    });
    // The year's last month ends when the subscription period does, never past a renewal.
    expect(allowancePeriodAt(sub, at(2029, 2, 28, 11))).toEqual({
      start: at(2029, 1, 29, 12),
      end: at(2029, 2, 28, 12),
    });
    const leap = {
      anchor,
      interval: "year" as const,
      periodStart: at(2031, 2, 28, 12),
      periodEnd: at(2032, 2, 29, 12),
    };
    expect(allowancePeriodAt(leap, at(2032, 2, 29, 11))).toEqual({
      start: at(2032, 1, 29, 12),
      end: at(2032, 2, 29, 12),
    });
  });

  it("counts a year's months from its own start when it is not on the anchor's months", () => {
    // An anchor reset later than the period it reads, or one the period does not fall on.
    const year = { periodStart: at(2027, 1, 31), periodEnd: at(2028, 1, 31) };
    for (const anchor of [at(2027, 6, 10), at(2026, 11, 15)]) {
      expect(allowancePeriodAt({ anchor, interval: "year", ...year }, at(2027, 3, 5))).toEqual({
        start: at(2027, 2, 28),
        end: at(2027, 3, 31),
      });
    }
  });
});

describe("paid allowance", () => {
  const anchor = at(2027, 1, 20, 9);
  const jan = { start: anchor, end: at(2027, 2, 20, 9) };
  const feb = { start: at(2027, 2, 20, 9), end: at(2027, 3, 20, 9) };
  const mar = { start: at(2027, 3, 20, 9), end: at(2027, 4, 20, 9) };
  const facts = (...invoices: AllowanceInvoice[]): SubscriptionAllowanceFacts => ({
    billingCycleAnchor: anchor,
    endedAt: null,
    invoices,
  });
  const paid = (span: { start: number; end: number }, emails = 20_000) => ({
    emails,
    ...span,
    provisional: false,
  });

  it("is the plan's emails for the period the paid creation or renewal invoice covers", () => {
    const f = facts(
      invoice({ id: "in_1", subscriptionLine: jan }),
      invoice({ id: "in_2", subscriptionLine: feb, plan: { ...monthly, emailsPerMonth: 50_000 } }),
    );
    expect(paidAllowanceAt(f, anchor)).toEqual(paid(jan));
    expect(paidAllowanceAt(f, feb.start + 1)).toEqual(paid(feb, 50_000));
    // Before the subscription, and after its last recorded period: none.
    expect(paidAllowanceAt(f, anchor - 1)).toBeNull();
    expect(paidAllowanceAt(f, feb.end)).toBeNull();
  });

  it("takes a monthly plan anchored on the 31st through short months", () => {
    const a = at(2027, 1, 31, 7);
    const lines = [
      { start: a, end: at(2027, 2, 28, 7) },
      { start: at(2027, 2, 28, 7), end: at(2027, 3, 31, 7) },
      { start: at(2027, 3, 31, 7), end: at(2027, 4, 30, 7) },
    ];
    const f: SubscriptionAllowanceFacts = {
      billingCycleAnchor: a,
      endedAt: null,
      invoices: lines.map((line, i) => invoice({ id: `in_${i}`, subscriptionLine: line })),
    };
    for (const line of lines) expect(paidAllowanceAt(f, line.end - 1)).toEqual(paid(line));
  });

  it("takes no invoice whose line does not cover a whole subscription period as a base", () => {
    // A proration whose upgrade recording was lost: its line starts mid-period.
    const lost = invoice({ id: "in_p", subscriptionLine: { start: at(2027, 2, 1), end: jan.end } });
    expect(paidAllowanceAt(facts(lost), at(2027, 2, 2))).toBeNull();
  });

  it("takes a whole period that starts off the anchor's boundaries, as after a reset", () => {
    // An interval change at renewal: a year from the phase's start, the anchor not yet re-read.
    const year = { start: mar.start, end: at(2028, 3, 20, 9) };
    const f = facts(
      invoice({ id: "in_1", subscriptionLine: jan }),
      invoice({ id: "in_y", plan: annual, subscriptionLine: year }),
    );
    expect(paidAllowanceAt(f, at(2027, 5, 1))).toEqual(
      paid({ start: at(2027, 4, 20, 9), end: at(2027, 5, 20, 9) }),
    );
  });

  it("counts a base only from its payment", () => {
    const f = facts(invoice({ id: "in_1", subscriptionLine: jan, paidAt: at(2027, 1, 21) }));
    expect(paidAllowanceAt(f, at(2027, 1, 21) - 1)).toBeNull();
    expect(paidAllowanceAt(f, at(2027, 1, 21))).toEqual(paid(jan));
  });

  it("ends early from a refund or dispute of the base, or the subscription's end, keeping its start", () => {
    const refundedAt = at(2027, 2, 1);
    const f = facts(invoice({ id: "in_1", subscriptionLine: jan, reversedAt: refundedAt }));
    const endedEarly = paid({ start: jan.start, end: refundedAt });
    expect(paidAllowanceAt(f, refundedAt - 1)).toEqual(endedEarly);
    // After it, the same period with its end moved back, so the push ends what the budget holds.
    expect(paidAllowanceAt(f, refundedAt)).toEqual(endedEarly);
    expect(paidAllowanceAt(f, jan.end - 1)).toEqual(endedEarly);

    const endedAt = at(2027, 2, 5);
    const ended = { ...facts(invoice({ id: "in_1", subscriptionLine: jan })), endedAt };
    expect(paidAllowanceAt(ended, endedAt)).toEqual(paid({ start: jan.start, end: endedAt }));
    // After its period, none.
    expect(paidAllowanceAt(ended, jan.end)).toBeNull();
  });

  it("has none in a later month of a year whose base was refunded earlier", () => {
    const year = { start: anchor, end: at(2028, 1, 20, 9) };
    const f: SubscriptionAllowanceFacts = {
      billingCycleAnchor: anchor,
      endedAt: null,
      invoices: [
        invoice({ id: "in_y", plan: annual, subscriptionLine: year, reversedAt: at(2027, 3, 1) }),
      ],
    };
    expect(paidAllowanceAt(f, at(2027, 3, 2))).toEqual(
      paid({ start: at(2027, 2, 20, 9), end: at(2027, 3, 1) }),
    );
    expect(paidAllowanceAt(f, at(2027, 5, 1))).toBeNull();
  });

  describe("a renewal awaiting payment", () => {
    // Awaiting payment, with the longest lending window, recorded when it first lent.
    const awaiting = (
      span: { start: number; end: number },
      change: Partial<AllowanceInvoice> = {},
    ) =>
      invoice({
        id: `in_${span.start}`,
        subscriptionLine: span,
        paidAt: null,
        lendingWindowEnd: span.start + 28 * DAY,
        ...change,
      });
    const provisional = (span: { start: number; end: number }) => ({
      emails: 20_000,
      ...span,
      provisional: true,
    });

    it("lends from its period's start while its invoice is a draft or open", () => {
      const f = facts(invoice({ id: "in_1", subscriptionLine: jan }), awaiting(feb));
      expect(paidAllowanceAt(f, feb.start)).toEqual(provisional(feb));
      expect(paidAllowanceAt(f, feb.end - 1)).toEqual(provisional(feb));
    });

    it("becomes an ordinary base once paid, keeping its period", () => {
      const f = facts(
        invoice({ id: "in_1", subscriptionLine: jan }),
        awaiting(feb, { paidAt: at(2027, 2, 25) }),
      );
      expect(paidAllowanceAt(f, at(2027, 2, 24))).toEqual(provisional(feb));
      expect(paidAllowanceAt(f, at(2027, 2, 25))).toEqual(paid(feb));
    });

    it("stops lending when the invoice is marked uncollectible or voided", () => {
      const failedAt = at(2027, 3, 5);
      const f = facts(invoice({ id: "in_1", subscriptionLine: jan }), awaiting(feb, { failedAt }));
      const ended = { emails: 20_000, start: feb.start, end: failedAt, provisional: true };
      expect(paidAllowanceAt(f, failedAt - 1)).toEqual(ended);
      expect(paidAllowanceAt(f, failedAt)).toEqual(ended);
    });

    it("stops lending at the subscription's end and at its first read as unpaid or paused", () => {
      const stop = at(2027, 3, 1);
      const paidJan = invoice({ id: "in_1", subscriptionLine: jan });
      for (const f of [
        { ...facts(paidJan, awaiting(feb)), endedAt: stop },
        facts(paidJan, awaiting(feb, { haltedAt: stop })),
      ]) {
        expect(paidAllowanceAt(f, stop - 1)).toEqual({ ...provisional(feb), end: stop });
        expect(paidAllowanceAt(f, stop)).toEqual({ ...provisional(feb), end: stop });
      }
    });

    it("grants nothing for a renewal paid after the subscription ended", () => {
      const endedAt = at(2027, 3, 4);
      const paidAt = at(2027, 3, 6);
      const f = {
        ...facts(invoice({ id: "in_1", subscriptionLine: jan }), awaiting(feb, { paidAt })),
        endedAt,
      };
      for (const t of [paidAt, at(2027, 3, 10)]) {
        expect(paidAllowanceAt(f, t)).toEqual({ ...paid(feb), end: endedAt });
      }
      expect(paidAllowanceAt(f, feb.end)).toBeNull();
    });

    it("stops lending at the end of its lending window, and lends nothing without one", () => {
      const windowEnd = feb.start + 17 * DAY;
      const paidJan = invoice({ id: "in_1", subscriptionLine: jan });
      const f = facts(paidJan, awaiting(feb, { lendingWindowEnd: windowEnd }));
      expect(paidAllowanceAt(f, feb.start)).toEqual({ ...provisional(feb), end: windowEnd });
      expect(paidAllowanceAt(f, windowEnd)).toEqual({ ...provisional(feb), end: windowEnd });
      // A window recorded longer than the longest one lends no more than 28 days.
      const mar = { start: feb.end, end: at(2027, 4, 20, 9) };
      const paidFeb = invoice({ id: "in_2", subscriptionLine: feb });
      const long = facts(
        paidJan,
        paidFeb,
        awaiting(mar, { lendingWindowEnd: mar.start + 40 * DAY }),
      );
      expect(paidAllowanceAt(long, mar.start)?.end).toBe(mar.start + 28 * DAY);
      const unrecorded = facts(paidJan, awaiting(feb, { lendingWindowEnd: null }));
      expect(paidAllowanceAt(unrecorded, feb.start)).toBeNull();
    });

    it("lends no more than the plan in force at the previous period's end, its paid upgrades included", () => {
      const paidJan = invoice({ id: "in_1", subscriptionLine: jan });
      const higher = awaiting(feb, { plan: { ...monthly, emailsPerMonth: 100_000 } });
      expect(paidAllowanceAt(facts(paidJan, higher), feb.start)?.emails).toBe(20_000);
      const upgraded = invoice({
        id: "in_up",
        plan: { ...monthly, emailsPerMonth: 50_000 },
        paidAt: at(2027, 2, 1),
        subscriptionLine: { start: at(2027, 2, 1), end: jan.end },
        upgrade: { prorationAt: at(2027, 2, 1), previousEmailsPerMonth: 20_000 },
      });
      expect(paidAllowanceAt(facts(paidJan, upgraded, higher), feb.start)?.emails).toBe(50_000);
      // A refunded upgrade is no longer part of what was paid.
      const refunded = { ...upgraded, reversedAt: at(2027, 2, 5) };
      expect(paidAllowanceAt(facts(paidJan, refunded, higher), feb.start)?.emails).toBe(20_000);
      // Refunded while the renewal lends, it stops counting from then.
      const refundedLater = { ...upgraded, reversedAt: feb.start + DAY };
      const lending = facts(paidJan, refundedLater, higher);
      expect(paidAllowanceAt(lending, feb.start)?.emails).toBe(50_000);
      expect(paidAllowanceAt(lending, feb.start + DAY)?.emails).toBe(20_000);
      // A renewal into a lower plan lends its own emails; once paid, a higher plan its own.
      const lower = awaiting(feb, { plan: { ...monthly, emailsPerMonth: 10_000 } });
      expect(paidAllowanceAt(facts(paidJan, lower), feb.start)?.emails).toBe(10_000);
      const paidHigher = { ...higher, paidAt: feb.start };
      expect(paidAllowanceAt(facts(paidJan, paidHigher), feb.start)?.emails).toBe(100_000);
    });

    it("stops lending when the previous period's base is refunded or disputed meanwhile", () => {
      const reversal = feb.start + 3 * DAY;
      const f = facts(
        invoice({ id: "in_1", subscriptionLine: jan, reversedAt: reversal }),
        awaiting(feb),
      );
      // It lent from the period's start; from the refund on, the span ends at it.
      const ended = { ...provisional(feb), end: reversal };
      expect(paidAllowanceAt(f, feb.start)).toEqual(ended);
      expect(paidAllowanceAt(f, reversal)).toEqual(ended);
      // Refunded before the period started, the renewal never lends.
      const before = facts(
        invoice({ id: "in_1", subscriptionLine: jan, reversedAt: feb.start - 1 }),
        awaiting(feb),
      );
      expect(paidAllowanceAt(before, feb.start)).toBeNull();
      expect(
        effectiveAllowanceAt({ operatorAllowance: null, subscription: f }, reversal + DAY),
      ).toMatchObject({ source: "paid", start: feb.start, end: reversal });
    });

    it("lends again for the rest of the period when paid after lending ended", () => {
      const f = facts(
        invoice({ id: "in_1", subscriptionLine: jan }),
        awaiting(feb, { failedAt: at(2027, 3, 1), paidAt: at(2027, 3, 3) }),
      );
      expect(paidAllowanceAt(f, at(2027, 3, 2))?.end).toBe(at(2027, 3, 1));
      expect(paidAllowanceAt(f, at(2027, 3, 3))).toEqual(paid(feb));
    });

    it("never lends on a first invoice before it is paid", () => {
      expect(paidAllowanceAt(facts(awaiting(jan)), jan.start)).toBeNull();
    });

    it("never lends on a renewal after a period whose base was not paid or no longer counts", () => {
      const unpaidPrevious = facts(awaiting(jan, { failedAt: at(2027, 2, 10) }), awaiting(feb));
      expect(paidAllowanceAt(unpaidPrevious, feb.start)).toBeNull();
      const refundedPrevious = facts(
        invoice({ id: "in_1", subscriptionLine: jan, reversedAt: at(2027, 2, 1) }),
        awaiting(feb),
      );
      expect(paidAllowanceAt(refundedPrevious, feb.start)).toBeNull();
      // Nor after a renewal that was itself only provisional.
      const chained = facts(
        invoice({ id: "in_1", subscriptionLine: jan }),
        awaiting(feb),
        awaiting(mar),
      );
      expect(paidAllowanceAt(chained, mar.start)).toBeNull();
    });

    it("lends only the first month of an annual renewal until it is paid", () => {
      const a = at(2027, 1, 10);
      const year1 = { start: a, end: at(2028, 1, 10) };
      const year2 = { start: at(2028, 1, 10), end: at(2029, 1, 10) };
      const f: SubscriptionAllowanceFacts = {
        billingCycleAnchor: a,
        endedAt: null,
        invoices: [
          invoice({ id: "in_y1", plan: annual, subscriptionLine: year1 }),
          awaiting(year2, { plan: annual, lendingWindowEnd: year2.end }),
        ],
      };
      // Its first month, and within it the longest lending window.
      const firstMonth = { start: year2.start, end: at(2028, 2, 10) };
      const lent = { ...provisional(firstMonth), end: year2.start + 28 * DAY };
      expect(paidAllowanceAt(f, year2.start)).toEqual(lent);
      expect(paidAllowanceAt(f, firstMonth.end)).toBeNull();
    });

    it("lends on a reissued renewal awaiting payment over a voided one", () => {
      const f = facts(
        invoice({ id: "in_1", subscriptionLine: jan }),
        awaiting(feb, { invoiceId: "in_a_void", failedAt: feb.start + 1 }),
        awaiting(feb, { invoiceId: "in_b_reissued" }),
      );
      expect(paidAllowanceAt(f, feb.start + 2)).toEqual(provisional(feb));
    });

    describe("renewalLendingAt", () => {
      const paidJan = invoice({ id: "in_1", subscriptionLine: jan });

      it("names the renewal invoice and the span it lends, ending where the pushed allowance does", () => {
        const windowEnd = feb.start + 17 * DAY;
        const f = facts(paidJan, awaiting(feb, { lendingWindowEnd: windowEnd }));
        const lending = { invoiceId: `in_${feb.start}`, start: feb.start, end: windowEnd };
        expect(renewalLendingAt(f, feb.start)).toEqual({ ...lending, paid: false });
        // The same end after lending ended, while the invoice is still the period's base.
        expect(renewalLendingAt(f, windowEnd + DAY)).toEqual({ ...lending, paid: false });
        expect(renewalLendingAt(f, feb.start)?.end).toBe(paidAllowanceAt(f, feb.start)?.end);
      });

      it("ends at the earliest stop, as the pushed allowance does", () => {
        const stop = feb.start + 5 * DAY;
        for (const f of [
          facts(paidJan, awaiting(feb, { failedAt: stop })),
          facts(paidJan, awaiting(feb, { haltedAt: stop })),
          { ...facts(paidJan, awaiting(feb)), endedAt: stop },
          facts(paidJan, awaiting(feb, { reversedAt: stop })),
        ]) {
          expect(renewalLendingAt(f, stop + DAY)?.end).toBe(stop);
          expect(renewalLendingAt(f, stop - 1)?.end).toBe(paidAllowanceAt(f, stop - 1)?.end);
        }
      });

      it("says when the renewal was paid", () => {
        const f = facts(paidJan, awaiting(feb, { paidAt: feb.start + DAY }));
        expect(renewalLendingAt(f, feb.start)?.paid).toBe(false);
        expect(renewalLendingAt(f, feb.start + DAY)?.paid).toBe(true);
      });

      it("is null for a first invoice, a renewal never recorded lending, and a paid period", () => {
        expect(renewalLendingAt(facts(awaiting(jan)), jan.start)).toBeNull();
        expect(
          renewalLendingAt(facts(paidJan, awaiting(feb, { lendingWindowEnd: null })), feb.start),
        ).toBeNull();
        expect(renewalLendingAt(facts(paidJan), jan.start)).toBeNull();
        expect(renewalLendingAt(facts(paidJan, awaiting(feb)), feb.end)).toBeNull();
      });

      it("ends an annual renewal's lending within its first month", () => {
        const a = at(2027, 1, 10);
        const year1 = { start: a, end: at(2028, 1, 10) };
        const year2 = { start: at(2028, 1, 10), end: at(2029, 1, 10) };
        const f: SubscriptionAllowanceFacts = {
          billingCycleAnchor: a,
          endedAt: null,
          invoices: [
            invoice({ id: "in_y1", plan: annual, subscriptionLine: year1 }),
            awaiting(year2, { plan: annual, lendingWindowEnd: year2.end }),
          ],
        };
        expect(renewalLendingAt(f, at(2028, 5, 1))?.end).toBe(year2.start + 28 * DAY);
      });
    });

    it("takes a paid invoice for a period over a void one", () => {
      const f = facts(
        invoice({ id: "in_1", subscriptionLine: jan }),
        awaiting(feb, { invoiceId: "in_void", failedAt: feb.start + 1 }),
        invoice({ id: "in_2", subscriptionLine: feb, paidAt: feb.start + 2 }),
      );
      expect(paidAllowanceAt(f, feb.start + 3)).toEqual(paid(feb));
    });
  });

  const upgrade = (
    prorationAt: number,
    change: Partial<AllowanceInvoice> = {},
    to = 50_000,
    from = 20_000,
  ) =>
    invoice({
      id: `in_up_${prorationAt}_${to}`,
      plan: { ...monthly, emailsPerMonth: to },
      paidAt: prorationAt,
      subscriptionLine: { start: prorationAt, end: jan.end },
      upgrade: { prorationAt, previousEmailsPerMonth: from },
      ...change,
    });

  it("adds an upgrade's difference prorated by the seconds left in its period, then in full", () => {
    // A third of a 31-day period left: 30,000 more times a third.
    const third = jan.end - (jan.end - jan.start) / 3;
    const f = facts(
      invoice({ id: "in_1", subscriptionLine: jan }),
      upgrade(third),
      invoice({ id: "in_2", subscriptionLine: feb, plan: { ...monthly, emailsPerMonth: 50_000 } }),
    );
    // Before its proration instant it adds nothing.
    expect(paidAllowanceAt(f, third - 1)?.emails).toBe(20_000);
    expect(paidAllowanceAt(f, third)?.emails).toBe(30_000);
    expect(paidAllowanceAt(f, feb.start)?.emails).toBe(50_000);
  });

  it("counts the next upgrade from the plan a refunded upgrade moved to", () => {
    // The subscription stays on the refunded upgrade's price, so the next one adds only its step.
    const base = invoice({ id: "in_1", subscriptionLine: jan });
    const refunded = upgrade(jan.start, { reversedAt: jan.start + DAY });
    // Quoted from the base's plan, it still adds only the step from the refunded upgrade's.
    const next = upgrade(jan.start + 2 * DAY, {}, 100_000, 20_000);
    const f = facts(base, refunded, next);
    const left = (jan.end - (jan.start + 2 * DAY)) / (jan.end - jan.start);
    expect(paidAllowanceAt(f, jan.start + 2 * DAY)?.emails).toBe(
      20_000 + Math.floor(50_000 * left),
    );
  });

  it("prorates an upgrade at its period's start in full, and one second before its end to nothing", () => {
    const base = invoice({ id: "in_1", subscriptionLine: jan });
    expect(paidAllowanceAt(facts(base, upgrade(jan.start)), jan.start)?.emails).toBe(50_000);
    expect(paidAllowanceAt(facts(base, upgrade(jan.end - SECOND)), jan.end - 1)?.emails).toBe(
      20_000,
    );
  });

  it("adds an upgrade only once its invoice is paid", () => {
    const f = facts(
      invoice({ id: "in_1", subscriptionLine: jan }),
      upgrade(jan.start, { paidAt: at(2027, 1, 25) }),
    );
    expect(paidAllowanceAt(f, at(2027, 1, 25) - 1)?.emails).toBe(20_000);
    expect(paidAllowanceAt(f, at(2027, 1, 25))?.emails).toBe(50_000);
    expect(
      paidAllowanceAt(
        facts(invoice({ id: "in_1", subscriptionLine: jan }), upgrade(jan.start, { paidAt: null })),
        jan.end - 1,
      )?.emails,
    ).toBe(20_000);
  });

  it("chains two upgrades in one period, each adding from the plan it moved from", () => {
    const base = invoice({ id: "in_1", subscriptionLine: jan });
    const third = jan.end - (jan.end - jan.start) / 3;
    // 20,000 to 50,000 at the start, then 50,000 to 100,000 with a third left.
    const chained = facts(base, upgrade(jan.start), upgrade(third, {}, 100_000, 50_000));
    expect(paidAllowanceAt(chained, third)?.emails).toBe(50_000 + Math.floor(50_000 / 3));
    expect(paidAllowanceAt(chained, jan.end - 1)?.emails).toBe(50_000 + Math.floor(50_000 / 3));
    // Two quotes made on the old plan and both confirmed add from the plan it was on by then.
    const stale = facts(base, upgrade(jan.start), upgrade(third, {}, 100_000, 20_000));
    expect(paidAllowanceAt(stale, third)?.emails).toBe(50_000 + Math.floor(50_000 / 3));
  });

  it("adds nothing for an upgrade to a lower plan or another interval", () => {
    const base = invoice({ id: "in_1", subscriptionLine: jan });
    expect(paidAllowanceAt(facts(base, upgrade(jan.start, {}, 10_000)), jan.start)?.emails).toBe(
      20_000,
    );
    const otherInterval = upgrade(jan.start, { plan: { ...annual, emailsPerMonth: 50_000 } });
    expect(paidAllowanceAt(facts(base, otherInterval), jan.start)?.emails).toBe(20_000);
  });

  it("adds a year's upgrade prorated to its month, and in full to each later month", () => {
    const yearAnchor = at(2027, 1, 31, 8);
    const year = { start: yearAnchor, end: at(2028, 1, 31, 8) };
    // Half of the sixth month (30 June to 31 July) left.
    const sixth = { start: at(2027, 6, 30, 8), end: at(2027, 7, 31, 8) };
    const halfway = sixth.start + (sixth.end - sixth.start) / 2;
    const f: SubscriptionAllowanceFacts = {
      billingCycleAnchor: yearAnchor,
      endedAt: null,
      invoices: [
        invoice({ id: "in_y", plan: annual, subscriptionLine: year }),
        invoice({
          id: "in_up",
          plan: { ...annual, emailsPerMonth: 50_000 },
          paidAt: halfway,
          subscriptionLine: { start: halfway, end: year.end },
          upgrade: { prorationAt: halfway, previousEmailsPerMonth: 20_000 },
        }),
      ],
    };
    expect(paidAllowanceAt(f, halfway)).toEqual(paid(sixth, 35_000));
    expect(paidAllowanceAt(f, sixth.end)).toEqual(
      paid({ start: sixth.end, end: at(2027, 8, 31, 8) }, 50_000),
    );
    // The last month ends with the year.
    expect(paidAllowanceAt(f, year.end - 1)).toEqual(
      paid({ start: at(2027, 12, 31, 8), end: year.end }, 50_000),
    );
  });

  it("puts an annual upgrade priced at a month's end into the next month in full", () => {
    const yearAnchor = at(2027, 1, 20, 9);
    const year = { start: yearAnchor, end: at(2028, 1, 20, 9) };
    const f: SubscriptionAllowanceFacts = {
      billingCycleAnchor: yearAnchor,
      endedAt: null,
      invoices: [
        invoice({ id: "in_y", plan: annual, subscriptionLine: year }),
        invoice({
          id: "in_up",
          plan: { ...annual, emailsPerMonth: 50_000 },
          paidAt: jan.end,
          subscriptionLine: { start: jan.end, end: year.end },
          upgrade: { prorationAt: jan.end, previousEmailsPerMonth: 20_000 },
        }),
      ],
    };
    expect(paidAllowanceAt(f, jan.end - 1)?.emails).toBe(20_000);
    expect(paidAllowanceAt(f, jan.end)?.emails).toBe(50_000);
  });

  it("stops an upgrade's added emails from its refund, keeping the period", () => {
    const refundedAt = at(2027, 2, 10);
    const f = facts(
      invoice({ id: "in_1", subscriptionLine: jan }),
      upgrade(jan.start, { reversedAt: refundedAt }),
    );
    expect(paidAllowanceAt(f, refundedAt - 1)).toEqual(paid(jan, 50_000));
    expect(paidAllowanceAt(f, refundedAt)).toEqual(paid(jan));
  });

  it("adds nothing from an upgrade of an earlier subscription period", () => {
    const f = facts(
      invoice({ id: "in_1", subscriptionLine: jan }),
      upgrade(jan.start),
      invoice({ id: "in_2", subscriptionLine: feb }),
    );
    expect(paidAllowanceAt(f, feb.start)?.emails).toBe(20_000);
  });

  it("previews an upgrade's emails with the grant's rule", () => {
    const third = jan.end - (jan.end - jan.start) / 3;
    const base = invoice({ id: "in_1", subscriptionLine: jan });
    expect(upgradeEmailsAt(facts(base), 50_000, third)).toBe(10_000);
    expect(upgradeEmailsAt(facts(base, upgrade(jan.start)), 100_000, third)).toBe(
      Math.floor(50_000 / 3),
    );
    // None on a provisional base, as an upgrade is refused then, and none without a base.
    expect(
      upgradeEmailsAt(
        facts(base, invoice({ id: "in_2", subscriptionLine: feb, paidAt: null })),
        50_000,
        feb.start,
      ),
    ).toBeNull();
    expect(upgradeEmailsAt(facts(), 50_000, third)).toBeNull();
  });
});

describe("lending window", () => {
  it("is the retry period plus three days, at most 28 days", () => {
    expect(lendingWindowOf(14 * DAY)).toBe(17 * DAY);
    expect(lendingWindowOf(21 * DAY)).toBe(24 * DAY);
    expect(lendingWindowOf(30 * DAY)).toBe(28 * DAY);
  });
});

describe("effective allowance", () => {
  const anchor = at(2027, 1, 20, 9);
  const paid: SubscriptionAllowanceFacts = {
    billingCycleAnchor: anchor,
    endedAt: null,
    invoices: [
      invoice({ id: "in_1", subscriptionLine: { start: anchor, end: at(2027, 2, 20, 9) } }),
    ],
  };

  it("is the paid allowance while one is valid, whatever the operator set", () => {
    expect(effectiveAllowanceAt({ operatorAllowance: 5, subscription: paid }, anchor)).toEqual({
      source: "paid",
      emails: 20_000,
      start: anchor,
      end: at(2027, 2, 20, 9),
    });
  });

  it("is the operator's for the UTC calendar month otherwise, and none without either", () => {
    expect(
      effectiveAllowanceAt({ operatorAllowance: 10_000, subscription: paid }, at(2027, 2, 21)),
    ).toEqual({ source: "operator", emails: 10_000, start: at(2027, 2, 1), end: at(2027, 3, 1) });
    expect(
      effectiveAllowanceAt({ operatorAllowance: 0, subscription: null }, at(2027, 12, 31, 23)),
    ).toEqual({ source: "operator", emails: 0, start: at(2027, 12, 1), end: at(2028, 1, 1) });
    expect(
      effectiveAllowanceAt({ operatorAllowance: null, subscription: null }, anchor),
    ).toBeNull();
  });

  it("is a paid allowance that ended early when no operator's allowance stands in", () => {
    const refunded: SubscriptionAllowanceFacts = {
      ...paid,
      invoices: [{ ...paid.invoices[0]!, reversedAt: at(2027, 2, 1) }],
    };
    const ended = { source: "paid", emails: 20_000, start: anchor, end: at(2027, 2, 1) };
    expect(
      effectiveAllowanceAt({ operatorAllowance: null, subscription: refunded }, at(2027, 2, 2)),
    ).toEqual(ended);
    expect(
      effectiveAllowanceAt({ operatorAllowance: 7, subscription: refunded }, at(2027, 2, 2)),
    ).toEqual({ source: "operator", emails: 7, start: at(2027, 2, 1), end: at(2027, 3, 1) });
  });
});

describe("the allowance push", () => {
  const anchor = at(2027, 1, 20, 9);
  const paid: SubscriptionAllowanceFacts = {
    billingCycleAnchor: anchor,
    endedAt: null,
    invoices: [
      invoice({ id: "in_1", subscriptionLine: { start: anchor, end: at(2027, 2, 20, 9) } }),
    ],
  };

  it("pushes the effective allowance, due again when its period ends", () => {
    expect(allowancePushAt({ operatorAllowance: 5, subscription: paid }, at(2027, 2, 1))).toEqual({
      allowance: { source: "paid", emails: 20_000, start: anchor, end: at(2027, 2, 20, 9) },
      nextPushAt: at(2027, 2, 20, 9),
    });
    expect(
      allowancePushAt({ operatorAllowance: 10_000, subscription: null }, at(2027, 2, 21)),
    ).toEqual({
      allowance: { source: "operator", emails: 10_000, start: at(2027, 2, 1), end: at(2027, 3, 1) },
      nextPushAt: at(2027, 3, 1),
    });
  });

  it("pushes no emails for the UTC month without an allowance, so a cleared one stops lending, and none is due", () => {
    expect(
      allowancePushAt({ operatorAllowance: null, subscription: null }, at(2027, 2, 21)),
    ).toEqual({
      allowance: { source: "operator", emails: 0, start: at(2027, 2, 1), end: at(2027, 3, 1) },
      nextPushAt: null,
    });
  });

  it("pushes a paid allowance that ended early with its end in the past, and none is due", () => {
    const refunded: SubscriptionAllowanceFacts = {
      ...paid,
      invoices: [{ ...paid.invoices[0]!, reversedAt: at(2027, 2, 1) }],
    };
    expect(
      allowancePushAt({ operatorAllowance: null, subscription: refunded }, at(2027, 2, 2)),
    ).toEqual({
      allowance: { source: "paid", emails: 20_000, start: anchor, end: at(2027, 2, 1) },
      nextPushAt: null,
    });
  });
});
