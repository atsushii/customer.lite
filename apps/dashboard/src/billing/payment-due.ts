// SPDX-License-Identifier: AGPL-3.0-only
import type { Billing, HistoryEntry, Subscription, UnpaidInvoice } from "./billing-client";

// What the Billing page says of a subscription's unpaid invoices and of a scheduled change that is
// gone, as far as `billing.get` and `billing.history` let it know (ADR 0068).

const DAY_MS = 24 * 60 * 60_000;

/**
 * How long into its period a renewal's payment is in progress: the processor charges its invoice
 * about an hour after the period starts. One not confirmed by then may wait for the customer.
 */
const RENEWAL_IN_PROGRESS_MS = DAY_MS;

/**
 * How long the processor's report of a change just scheduled may be on its way, and how near the
 * renewal a change may already have applied by the processor's clock.
 */
const CHANGE_REPORT_MS = 10 * 60_000;

/** The latest renewal that is not paid; invoices are ordered by period, oldest first. */
const latestRenewal = ({ unpaidInvoices }: Subscription) =>
  unpaidInvoices.findLast((i) => i.kind === "renewal");

/**
 * The payment a subscription in force waits for: `renewing`, a renewal in progress that needs
 * nothing from its admin; else one that does, `renewal_failed`, `renewal_unconfirmed`, `first`,
 * `upgrade`, or `other`. Null when none is.
 */
export type PaymentDue =
  "renewing" | "renewal_failed" | "renewal_unconfirmed" | "first" | "upgrade" | "other";

export function paymentDue(subscription: Subscription, now: number): PaymentDue | null {
  const { status, unpaidInvoices } = subscription;
  if (status === "ended") return null;
  if (subscription.failingRenewal !== null) return "renewal_failed";
  const kinds = new Set(unpaidInvoices.map((i) => i.kind));
  if (status === "incomplete" || kinds.has("first")) return "first";
  if (kinds.has("upgrade")) return "upgrade";
  const active = status === "active";
  const renewals = unpaidInvoices.filter((i) => i.kind === "renewal");
  if (renewals.some((i) => i.status === "open" && !(active && inProgress(i, now)))) {
    return "renewal_unconfirmed";
  }
  if (unpaidInvoices.some((i) => i.kind === "other" && i.status === "open")) return "other";
  if (active && renewals.length > 0) return "renewing";
  if (status === "payment_due" || status === "unpaid") return "other";
  return kinds.has("other") ? "other" : null;
}

const inProgress = ({ periodStart }: UnpaidInvoice, now: number) =>
  periodStart !== null && now < periodStart + RENEWAL_IN_PROGRESS_MS;

/** Whether the renewal's invoice is still not issued when one is usually charged already. */
export function renewalNotIssued(subscription: Subscription, now: number): boolean {
  const renewal = latestRenewal(subscription);
  return renewal?.status === "draft" && !inProgress(renewal, now);
}

/** Whether the failing renewal is the latest one, so a payment of it adds emails. */
export const failingIsLatest = (subscription: Subscription): boolean =>
  latestRenewal(subscription)?.paymentFailed === true;

/** Whether an invoice can be paid: an issued one, or a first one the processor still reports. */
export const payable = ({ status, unpaidInvoices }: Subscription): boolean =>
  unpaidInvoices.some((i) => i.status === "open") ||
  (status === "incomplete" && unpaidInvoices.length === 0);

/** The paid allowance period the budget holds, while it is valid; null otherwise. */
export function paidPeriodAt(balance: Billing["balance"], now: number) {
  const allowance = balance?.allowance ?? null;
  return allowance !== null &&
    allowance.source === "paid" &&
    allowance.start <= now &&
    now < allowance.end
    ? allowance
    : null;
}

/** Whether emails of the period an unpaid renewal starts can already be sent; null if unknown. */
export function lendsNow(billing: Billing, now: number): boolean | null {
  if (billing.balance === null) return null;
  const renewal = billing.subscription === null ? undefined : latestRenewal(billing.subscription);
  const period = paidPeriodAt(billing.balance, now);
  return period !== null && renewal?.periodStart != null && period.start >= renewal.periodStart;
}

/** The billing actions that decide what plan the next period starts on. */
const PLAN_ACTIONS: ReadonlySet<HistoryEntry["action"]> = new Set([
  "plan_change_scheduled",
  "plan_change_cancelled",
  "upgrade_confirmed",
]);

/**
 * When the plan change was scheduled that is neither scheduled any more nor was cancelled here nor
 * has applied, as happens when the subscription is cancelled in the customer portal; null when
 * there is none, or what is on the page cannot tell: it applied if the period has renewed since,
 * and a change just scheduled may not be reported yet.
 */
export function goneChangeScheduledAt(
  billing: Billing,
  history: readonly HistoryEntry[] | null,
  now: number,
): number | null {
  const { subscription } = billing;
  const period = paidPeriodAt(billing.balance, now);
  if (subscription === null || subscription.status === "ended") return null;
  if (subscription.scheduledChange !== null || period === null) return null;
  if (now + CHANGE_REPORT_MS >= period.end) return null;
  const last = history?.find((e) => PLAN_ACTIONS.has(e.action));
  if (last?.action !== "plan_change_scheduled") return null;
  return last.at >= period.start && last.at < now - CHANGE_REPORT_MS ? last.at : null;
}
