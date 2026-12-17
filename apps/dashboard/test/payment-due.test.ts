// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type {
  Billing,
  HistoryEntry,
  Subscription,
  UnpaidInvoice,
} from "../src/billing/billing-client";
import {
  goneChangeScheduledAt,
  lendsNow,
  paidPeriodAt,
  paymentDue,
  type PaymentDue,
} from "../src/billing/payment-due";

// The rules of what the Billing page says of unpaid invoices and of a scheduled change that is
// gone, on a fixed clock (ADR 0068). The sentences are tested on the page.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 1, 9);

const subscription = (change: Partial<Subscription> = {}): Subscription => ({
  status: "active",
  plan: null,
  renewsAt: null,
  endsAtRenewal: false,
  endedAt: null,
  scheduledChange: null,
  awaitingPayment: false,
  failingRenewal: null,
  unpaidInvoices: [],
  ...change,
});
const invoice = (change: Partial<UnpaidInvoice> = {}): UnpaidInvoice => ({
  kind: "renewal",
  status: "open",
  paymentFailed: false,
  periodStart: NOW - HOUR,
  ...change,
});
const START = NOW - 10 * DAY;
const END = NOW + 20 * DAY;
const period = (
  change: Partial<NonNullable<NonNullable<Billing["balance"]>["allowance"]>> = {},
): Billing["balance"] => ({
  allowance: { source: "paid", emails: 10, left: 5, start: START, end: END, ...change },
  creditsLeft: 0,
});
const billing = (
  change: Partial<Subscription> = {},
  balance: Billing["balance"] = period(),
): Billing => ({
  organizationId: "org_1",
  standing: "subscribed",
  workspaces: 1,
  pendingCheckout: null,
  subscription: subscription(change),
  balance,
  creditPack: null,
});

describe("paymentDue", () => {
  const failing = { failingRenewal: { lendingEndsAt: null } };
  const first = invoice({ kind: "first" });
  const upgrade = invoice({ kind: "upgrade" });
  const other = invoice({ kind: "other", periodStart: null });
  const cases: [string, Partial<Subscription>, PaymentDue | null][] = [
    ["nothing unpaid", {}, null],
    ["ended, with an open invoice", { status: "ended", unpaidInvoices: [invoice()] }, null],
    [
      "a failing renewal before any other",
      { ...failing, unpaidInvoices: [upgrade] },
      "renewal_failed",
    ],
    ["incomplete, its invoice not read yet", { status: "incomplete" }, "first"],
    ["a first invoice", { unpaidInvoices: [first] }, "first"],
    ["an upgrade before a renewal", { unpaidInvoices: [upgrade, invoice()] }, "upgrade"],
    [
      "a renewal just under a day old",
      { unpaidInvoices: [invoice({ periodStart: NOW - DAY + 1 })] },
      "renewing",
    ],
    [
      "a renewal a day old",
      { unpaidInvoices: [invoice({ periodStart: NOW - DAY })] },
      "renewal_unconfirmed",
    ],
    [
      "an open renewal of a paused one",
      { status: "paused", unpaidInvoices: [invoice()] },
      "renewal_unconfirmed",
    ],
    [
      "a draft renewal, however late",
      { unpaidInvoices: [invoice({ status: "draft", periodStart: NOW - 3 * DAY })] },
      "renewing",
    ],
    [
      "a draft renewal of a paused one",
      { status: "paused", unpaidInvoices: [invoice({ status: "draft" })] },
      null,
    ],
    [
      "the earlier of two open renewals",
      { unpaidInvoices: [invoice({ periodStart: NOW - 31 * DAY }), invoice()] },
      "renewal_unconfirmed",
    ],
    [
      "an open renewal of an earlier period",
      { unpaidInvoices: [invoice({ periodStart: NOW - 31 * DAY }), invoice({ status: "draft" })] },
      "renewal_unconfirmed",
    ],
    [
      "an earlier open renewal of a paused one",
      {
        status: "paused",
        unpaidInvoices: [invoice({ periodStart: NOW - 31 * DAY }), invoice({ status: "draft" })],
      },
      "renewal_unconfirmed",
    ],
    [
      "an open invoice of no known kind before a renewal in progress",
      { unpaidInvoices: [other, invoice({ status: "draft" })] },
      "other",
    ],
    ["an invoice of no known kind", { unpaidInvoices: [other] }, "other"],
    ["a payment due with no invoice read", { status: "payment_due" }, "other"],
    ["unpaid with no invoice read", { status: "unpaid" }, "other"],
  ];
  it.each(cases)("%s", (_, change, due) => {
    expect(paymentDue(subscription(change), NOW)).toBe(due);
  });
});

describe("paidPeriodAt", () => {
  it.each([
    ["valid from its start", period({ start: NOW }), true],
    ["valid to its end", period({ end: NOW + 1 }), true],
    ["not at its end", period({ end: NOW }), false],
    ["not before its start", period({ start: NOW + 1 }), false],
    ["not an operator's", period({ source: "operator" }), false],
    ["not one that was not read", null, false],
  ] as const)("%s", (_, balance, valid) => {
    expect(paidPeriodAt(balance, NOW) !== null).toBe(valid);
  });
});

describe("lendsNow", () => {
  const renewals = (...starts: number[]) => ({
    unpaidInvoices: starts.map((periodStart) => invoice({ periodStart })),
  });
  it.each([
    ["the renewal's period is held", billing(renewals(START)), true],
    ["only the period before it is held", billing(renewals(START + 1)), false],
    ["of two, the latest one's is not held", billing(renewals(START, START + DAY)), false],
    ["no renewal is unpaid", billing(), false],
    ["the balance was not read", billing(renewals(START), null), null],
  ] as const)("%s", (_, state, lends) => {
    expect(lendsNow(state, NOW)).toBe(lends);
  });
});

describe("goneChangeScheduledAt", () => {
  const entry = (action: HistoryEntry["action"], at: number): HistoryEntry => ({
    action,
    at,
    by: null,
  });
  const at = NOW - DAY;
  const scheduled = [entry("plan_change_scheduled", at)];
  it.each([
    ["scheduled, and gone", billing(), scheduled, at],
    ["still scheduled", billing({ scheduledChange: { plan: null, at: END } }), scheduled, null],
    ["cancelled here", billing(), [entry("plan_change_cancelled", NOW - HOUR), ...scheduled], null],
    ["upgraded since", billing(), [entry("upgrade_confirmed", NOW - HOUR), ...scheduled], null],
    ["another action since", billing(), [entry("portal_opened", NOW - HOUR), ...scheduled], at],
    ["at the period's start", billing(), [entry("plan_change_scheduled", START)], START],
    ["before the period", billing(), [entry("plan_change_scheduled", START - 1)], null],
    ["ten minutes ago", billing(), [entry("plan_change_scheduled", NOW - 10 * MINUTE)], null],
    [
      "over ten minutes ago",
      billing(),
      [entry("plan_change_scheduled", NOW - 10 * MINUTE - 1)],
      NOW - 10 * MINUTE - 1,
    ],
    [
      "within ten minutes of the renewal, by a clock that may be late",
      billing({}, period({ end: NOW + 10 * MINUTE })),
      scheduled,
      null,
    ],
    [
      "over ten minutes before the renewal",
      billing({}, period({ end: NOW + 10 * MINUTE + 1 })),
      scheduled,
      at,
    ],
    ["ended", billing({ status: "ended" }), scheduled, null],
    ["the balance not read", billing({}, null), scheduled, null],
    ["the history not read", billing(), null, null],
  ] as [string, Billing, HistoryEntry[] | null, number | null][])(
    "%s",
    (_, state, history, gone) => {
      expect(goneChangeScheduledAt(state, history, NOW)).toBe(gone);
    },
  );
});
