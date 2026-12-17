// SPDX-License-Identifier: AGPL-3.0-only
// An organization's effective allowance (ADR 0068): a paid allowance computed from its
// subscription's invoices, or else the operator's allowance (ADR 0063). A paid allowance's
// allowance period follows the subscription: the subscription period on a monthly plan, and on
// an annual plan the months that start at the billing cycle anchor. The operator's allowance keeps
// the UTC calendar month. Every time is milliseconds since the Unix epoch, in UTC.

import { budgetPeriodOf, endOfBudgetPeriod, startOfBudgetPeriod } from "./period";

/** The terms of a price as the control plane recorded them when it first offered it (ADR 0068). */
export interface PlanTerms {
  emailsPerMonth: number;
  interval: "month" | "year";
}

/** An interval of time, from `start` (included) to `end` (excluded). */
export interface TimeSpan {
  start: number;
  end: number;
}

/** An invoice of a subscription, with what the control plane recorded about it (ADR 0068). */
export interface AllowanceInvoice {
  invoiceId: string;
  /** When it was paid; null while it is not. */
  paidAt: number | null;
  /** When it was marked uncollectible or voided, whichever came first; null if neither. */
  failedAt: number | null;
  /** When it was first refunded, in full or in part, or disputed; null if never. */
  reversedAt: number | null;
  /**
   * The end of its lending window, recorded when it was first read awaiting payment, so a later
   * change of configuration does not move it; null when none was recorded, and then it never lends.
   */
  lendingWindowEnd: number | null;
  /**
   * When the control plane first read the subscription as unpaid or paused, or its collection as
   * paused, while this invoice awaited payment; null if it never did.
   */
  haltedAt: number | null;
  /** The recorded terms of the price it is for. */
  plan: PlanTerms;
  /** The period its subscription line covers; null when it has none. */
  subscriptionLine: TimeSpan | null;
  /**
   * For the invoice an upgrade recorded against its quote, the quote's proration instant and the
   * emails per month of the plan it moved from; null for any other invoice.
   */
  upgrade: { prorationAt: number; previousEmailsPerMonth: number } | null;
}

/** What a subscription's paid allowance is computed from: the facts its processor reported. */
export interface SubscriptionAllowanceFacts {
  /** The billing cycle anchor, as the processor reports it after any reset. */
  billingCycleAnchor: number;
  /** When it ended at once or at the end of its period; null while it has not. */
  endedAt: number | null;
  /** Its invoices whose price the control plane recorded. */
  invoices: readonly AllowanceInvoice[];
}

/** What an organization's effective allowance is computed from (ADR 0068). */
export interface OrganizationAllowanceSources {
  /** The operator's allowance in emails per UTC month; null when none is set (ADR 0063). */
  operatorAllowance: number | null;
  /** The organization's latest subscription that was not refused as a second one; null if none. */
  subscription: SubscriptionAllowanceFacts | null;
}

/**
 * A paid allowance and its allowance period. An `end` at or before the time it was computed for
 * means it ended early, by a refund, a dispute, the subscription's end, or the end of lending on
 * a renewal awaiting payment: the push keeps its start and moves its end back (ADR 0068).
 */
export interface PaidAllowance extends TimeSpan {
  emails: number;
  /** Whether it lends on a renewal whose invoice awaits payment. */
  provisional: boolean;
}

/** An allowance and the allowance period it is valid in, as the control plane pushes it. */
export interface EffectiveAllowance extends TimeSpan {
  source: "paid" | "operator";
  emails: number;
}

const MONTHS_PER: Record<PlanTerms["interval"], number> = { month: 1, year: 12 };

const DAY = 86_400_000;

/** The longest lending window: 28 days, the shortest allowance period (ADR 0068). */
export const MAX_LENDING_WINDOW = 28 * DAY;

/**
 * The lending window of a renewal awaiting payment (ADR 0068), from its subscription period's
 * start: the processor's retry period plus three days for the invoice's finalization and first
 * attempt, at most `MAX_LENDING_WINDOW`.
 */
export function lendingWindowOf(retryPeriod: number): number {
  return Math.min(retryPeriod + 3 * DAY, MAX_LENDING_WINDOW);
}

/**
 * The `k`th monthly boundary from `anchor`: the anchor's day of the month and time of day, or
 * the month's last day when it has no such day, as Stripe bills a subscription anchored on the 31st.
 */
function monthsFrom(anchor: number, k: number): number {
  const a = new Date(anchor);
  const year = a.getUTCFullYear();
  const month = a.getUTCMonth() + k;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(
    year,
    month,
    Math.min(a.getUTCDate(), lastDay),
    a.getUTCHours(),
    a.getUTCMinutes(),
    a.getUTCSeconds(),
    a.getUTCMilliseconds(),
  );
}

/** The `k` whose boundary from `anchor`, every `step` months, is the last at or before `t`. */
function boundaryIndex(anchor: number, step: number, t: number): number {
  const a = new Date(anchor);
  const b = new Date(t);
  const months =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  let k = Math.floor(months / step);
  while (monthsFrom(anchor, k * step) > t) k--;
  while (monthsFrom(anchor, (k + 1) * step) <= t) k++;
  return k;
}

/** Whether `t` is one of the monthly boundaries from `anchor`, every `step` months. */
function isBoundary(anchor: number, step: number, t: number): boolean {
  return monthsFrom(anchor, boundaryIndex(anchor, step, t) * step) === t;
}

/**
 * Whether `span` is one whole subscription period of `interval`: from a boundary of the anchor to
 * the next, or, when the anchor was reset after it or is not re-read yet, from its own start.
 */
function isWholeSubscriptionPeriod(
  anchor: number,
  interval: PlanTerms["interval"],
  span: TimeSpan,
): boolean {
  const step = MONTHS_PER[interval];
  const fromAnchor =
    isBoundary(anchor, step, span.start) &&
    monthsFrom(anchor, (boundaryIndex(anchor, step, span.start) + 1) * step) === span.end;
  return fromAnchor || monthsFrom(span.start, step) === span.end;
}

/**
 * The allowance period that contains `at`, within the subscription period from `periodStart` to
 * `periodEnd`: that period on a monthly plan; on an annual plan, the month from the anchor's
 * boundary at or before `at`, cut to the subscription period, so none crosses a renewal.
 */
export function allowancePeriodAt(
  subscription: {
    anchor: number;
    interval: PlanTerms["interval"];
    periodStart: number;
    periodEnd: number;
  },
  at: number,
): TimeSpan {
  const { anchor, interval, periodStart, periodEnd } = subscription;
  if (interval === "month") return { start: periodStart, end: periodEnd };
  // A period that does not start on the anchor's months (one read before the anchor was reset)
  // counts its months from its own start.
  const from = anchor <= periodStart && isBoundary(anchor, 1, periodStart) ? anchor : periodStart;
  const k = boundaryIndex(from, 1, at);
  return {
    start: Math.max(monthsFrom(from, k), periodStart),
    end: Math.min(monthsFrom(from, k + 1), periodEnd),
  };
}

/** `emails` times the share of `period` left at `at`, in whole seconds, rounded down. */
function prorated(emails: number, period: TimeSpan, at: number): number {
  const left = Math.floor((period.end - at) / 1000);
  const total = Math.floor((period.end - period.start) / 1000);
  return total <= 0 ? 0 : Math.floor((emails * Math.max(left, 0)) / total);
}

const before = (time: number | null, at: number) => time !== null && time <= at;

type Base = AllowanceInvoice & { subscriptionLine: TimeSpan };

/** Whether `invoice` was paid by `at` and is not refunded or disputed by then. */
const countsAt = (invoice: AllowanceInvoice, at: number) =>
  before(invoice.paidAt, at) && !before(invoice.reversedAt, at);

/**
 * The base of the subscription period that contains `at`: the creation or renewal invoice whose
 * line covers that whole period, preferring a paid one, then one awaiting payment, over a failed
 * one; undefined when there is none.
 */
function baseAt(facts: SubscriptionAllowanceFacts, at: number): Base | undefined {
  const rank = (i: AllowanceInvoice) => (before(i.paidAt, at) ? 0 : before(i.failedAt, at) ? 2 : 1);
  return wholePeriodInvoices(facts)
    .filter((i) => i.subscriptionLine.start <= at && at < i.subscriptionLine.end)
    .sort(
      (a, b) =>
        b.subscriptionLine.start - a.subscriptionLine.start ||
        rank(a) - rank(b) ||
        (a.invoiceId < b.invoiceId ? -1 : 1),
    )[0];
}

/** The invoices that are not an upgrade's and whose line covers one whole subscription period. */
function wholePeriodInvoices(facts: SubscriptionAllowanceFacts): Base[] {
  return facts.invoices.filter(
    (i): i is Base =>
      i.upgrade === null &&
      i.subscriptionLine !== null &&
      isWholeSubscriptionPeriod(facts.billingCycleAnchor, i.plan.interval, i.subscriptionLine),
  );
}

/**
 * The base `base` renews, at `at`: the one of the period before it, which ends where it starts,
 * paid by `at` and not refunded or disputed before `base`'s period started. Undefined for a first
 * invoice, or one after a period that was never paid or no longer counted when it ended; a refund
 * or dispute later ends the lending on `base` at its time.
 */
function renewedBase(facts: SubscriptionAllowanceFacts, base: Base, at: number): Base | undefined {
  const start = base.subscriptionLine.start;
  return wholePeriodInvoices(facts).find(
    (i) => i.subscriptionLine.end === start && before(i.paidAt, at) && !before(i.reversedAt, start),
  );
}

/**
 * The emails per month the paid upgrades of the base's subscription period priced at or before
 * `at` move to, chained in order, and what they add to the allowance period `period`: each adds
 * the difference from the plan it moved from, or the plan the subscription was on by then,
 * whichever is higher, prorated for the allowance period it was priced in and in full for each
 * later one. A refund or dispute by `reversedBy` (by default `at`) stops what it adds, while the
 * subscription stays on its price, so the next upgrade counts from it.
 */
function upgradesAt(
  facts: SubscriptionAllowanceFacts,
  base: Base,
  period: TimeSpan,
  at: number,
  reversedBy = at,
): { emailsPerMonth: number; paidEmailsPerMonth: number; added: number } {
  const subscription = subscriptionOf(facts, base);
  const upgrades = facts.invoices
    .filter(
      (i): i is AllowanceInvoice & { upgrade: NonNullable<AllowanceInvoice["upgrade"]> } =>
        i.upgrade !== null &&
        i.plan.interval === base.plan.interval &&
        i.upgrade.prorationAt >= subscription.periodStart &&
        i.upgrade.prorationAt < subscription.periodEnd &&
        i.upgrade.prorationAt <= at &&
        before(i.paidAt, at),
    )
    .sort(
      (a, b) =>
        a.upgrade.prorationAt - b.upgrade.prorationAt || (a.invoiceId < b.invoiceId ? -1 : 1),
    );
  let emailsPerMonth = base.plan.emailsPerMonth;
  let paidEmailsPerMonth = emailsPerMonth;
  let added = 0;
  for (const invoice of upgrades) {
    const difference =
      invoice.plan.emailsPerMonth -
      Math.max(emailsPerMonth, invoice.upgrade.previousEmailsPerMonth);
    if (difference <= 0) continue;
    emailsPerMonth = invoice.plan.emailsPerMonth;
    if (before(invoice.reversedAt, reversedBy)) continue;
    paidEmailsPerMonth = Math.max(paidEmailsPerMonth, invoice.plan.emailsPerMonth);
    const pricedIn = allowancePeriodAt(subscription, invoice.upgrade.prorationAt);
    added +=
      pricedIn.start === period.start
        ? prorated(difference, pricedIn, invoice.upgrade.prorationAt)
        : difference;
  }
  return { emailsPerMonth, paidEmailsPerMonth, added };
}

function subscriptionOf(facts: SubscriptionAllowanceFacts, base: Base) {
  return {
    anchor: facts.billingCycleAnchor,
    interval: base.plan.interval,
    periodStart: base.subscriptionLine.start,
    periodEnd: base.subscriptionLine.end,
  };
}

/**
 * When lending on the renewal `base`, awaiting payment, ends (ADR 0068): the earliest of the end
 * of its subscription period's first allowance period, its lending window's end (at most
 * `MAX_LENDING_WINDOW` from its start, so a window recorded longer never lends past it), the time
 * it was marked uncollectible or voided, refunded or disputed, or the subscription read as halted,
 * the subscription's end, and the time the base it renews was refunded or disputed.
 */
function lendingEndOf(
  facts: SubscriptionAllowanceFacts,
  base: Base,
  renewed: Base,
  lendingWindowEnd: number,
): number {
  const subscription = subscriptionOf(facts, base);
  const firstPeriod = allowancePeriodAt(subscription, subscription.periodStart);
  return Math.min(
    firstPeriod.end,
    Math.min(lendingWindowEnd, base.subscriptionLine.start + MAX_LENDING_WINDOW),
    base.reversedAt ?? Infinity,
    base.failedAt ?? Infinity,
    base.haltedAt ?? Infinity,
    facts.endedAt ?? Infinity,
    renewed.reversedAt ?? Infinity,
  );
}

/** What a renewal awaiting payment lends, or lent, from its subscription period's start. */
export interface RenewalLending extends TimeSpan {
  invoiceId: string;
  /** Whether it was paid by the time asked about; it then lends as an ordinary base. */
  paid: boolean;
}

/**
 * The renewal that is the base of the subscription period containing `at`, with the span it lends
 * on while awaiting payment, whatever it is at `at`: before, while, or after it lends, or paid. The
 * span ends where the allowance pushed for it does (`paidAllowanceAt`). Null when that base is
 * not a renewal, was never recorded awaiting payment, or there is none: such an invoice never lends
 * before it is paid, so the mails about a failing renewal (ADR 0068) concern only this one.
 */
export function renewalLendingAt(
  facts: SubscriptionAllowanceFacts,
  at: number,
): RenewalLending | null {
  const base = baseAt(facts, at);
  if (base === undefined || base.lendingWindowEnd === null) return null;
  const renewed = renewedBase(facts, base, at);
  if (renewed === undefined) return null;
  return {
    invoiceId: base.invoiceId,
    start: base.subscriptionLine.start,
    end: lendingEndOf(facts, base, renewed, base.lendingWindowEnd),
    paid: before(base.paidAt, at),
  };
}

/**
 * What the renewal `invoiceId` lends, or lent, as seen at the instant of its own period nearest to
 * `at`. Null when it never lends, or another invoice is its period's base.
 */
export function renewalLendingOf(
  facts: SubscriptionAllowanceFacts,
  invoiceId: string,
  at: number,
): RenewalLending | null {
  const line = facts.invoices.find((i) => i.invoiceId === invoiceId)?.subscriptionLine ?? null;
  if (line === null) return null;
  const within = Math.min(Math.max(at, line.start), line.end - 1);
  const lending = renewalLendingAt(facts, within);
  return lending?.invoiceId === invoiceId ? lending : null;
}

/**
 * The renewal whose lending is the latest to concern `at`: the one `renewalLendingAt` finds or,
 * when the base of the period containing `at` lends on no renewal, the latest renewal recorded
 * awaiting payment whose period ended by `at`, as it lent at its period's last instant, so a
 * lending that ran to its period's end, or was first read after it, is still found, for at most
 * `MAX_LENDING_WINDOW` after that end, unless the base at `at` is paid by then. `paid` says whether
 * it was paid by `at`.
 */
export function renewalLendingBy(
  facts: SubscriptionAllowanceFacts,
  at: number,
): RenewalLending | null {
  const current = renewalLendingAt(facts, at);
  if (current !== null) return current;
  // A base paid by `at` lends again: no earlier renewal's lending concerns it.
  if (before(baseAt(facts, at)?.paidAt ?? null, at)) return null;
  const latest = wholePeriodInvoices(facts)
    .filter((i) => i.lendingWindowEnd !== null && i.subscriptionLine.end <= at)
    .sort((a, b) => b.subscriptionLine.start - a.subscriptionLine.start)[0];
  if (latest === undefined || at >= latest.subscriptionLine.end + MAX_LENDING_WINDOW) return null;
  const ended = renewalLendingOf(facts, latest.invoiceId, at);
  if (ended === null) return null;
  return { ...ended, paid: before(latest.paidAt, at) };
}

/**
 * The paid allowance at `at`, and its allowance period (ADR 0068), or null when none applies.
 * The base is the invoice that starts or renews the subscription period containing `at`, paid by
 * then; or a renewal whose invoice awaits payment, which lends provisionally in the first
 * allowance period of its subscription period until the earliest of its lending window's end, the
 * time it was marked uncollectible or voided, the subscription's end, and the first read of the
 * subscription as unpaid or paused; a provisional base lends its plan's emails per month or the
 * plan in force at the previous period's end, whichever is fewer. Each paid upgrade adds to a
 * paid base (`upgradesAt`).
 * A refund or dispute of the base, or the subscription's end, ends its allowance period then: the
 * result keeps the period's start with that end, also after it, until the period is over.
 */
export function paidAllowanceAt(
  facts: SubscriptionAllowanceFacts,
  at: number,
): PaidAllowance | null {
  const base = baseAt(facts, at);
  if (base === undefined) return null;
  const subscription = subscriptionOf(facts, base);
  const period = allowancePeriodAt(subscription, at);
  let end = Math.min(period.end, base.reversedAt ?? Infinity, facts.endedAt ?? Infinity);
  if (before(base.paidAt, at)) {
    if (end <= period.start) return null;
    const emails = base.plan.emailsPerMonth + upgradesAt(facts, base, period, at).added;
    return { emails, start: period.start, end, provisional: false };
  }
  const renewed = renewedBase(facts, base, at);
  if (renewed === undefined || base.lendingWindowEnd === null) return null;
  end = Math.min(end, lendingEndOf(facts, base, renewed, base.lendingWindowEnd));
  if (end <= period.start) return null;
  // The plan in force at the previous period's last instant, its upgrades paid by then included
  // while not refunded or disputed by `at`, as for the previous base.
  const lastInstant = renewed.subscriptionLine.end - 1;
  const lastPeriod = allowancePeriodAt(subscriptionOf(facts, renewed), lastInstant);
  const lastPaid = upgradesAt(facts, renewed, lastPeriod, lastInstant, at).paidEmailsPerMonth;
  return {
    emails: Math.min(base.plan.emailsPerMonth, lastPaid),
    start: period.start,
    end,
    provisional: true,
  };
}

/**
 * Whether the subscription's paid allowance is in effect at `at` (ADR 0068): its period's base is
 * paid and not refunded or disputed, or is a renewal lending while it awaits payment, and the
 * subscription has not ended. The operator's allowance and credits are not its. API access by key
 * or grant on the managed service requires it (ADR 0076).
 */
export function hasPaidAllowanceAt(facts: SubscriptionAllowanceFacts, at: number): boolean {
  const paid = paidAllowanceAt(facts, at);
  return paid !== null && at < paid.end;
}

/**
 * The allowance period that contains `at` of the subscription period whose base was paid by `at`
 * and is not refunded or disputed then (ADR 0068); null when there is no such base, as on a renewal
 * awaiting payment or after a period with no base recorded. An upgrade is priced in it, and its
 * quote can no longer be confirmed once it has ended.
 */
export function paidAllowancePeriodAt(
  facts: SubscriptionAllowanceFacts,
  at: number,
): TimeSpan | null {
  const base = baseAt(facts, at);
  if (base === undefined || !countsAt(base, at)) return null;
  return allowancePeriodAt(subscriptionOf(facts, base), at);
}

/**
 * The emails an upgrade to `emailsPerMonth`, priced at `prorationAt`, adds to the allowance period
 * it is priced in, by the rule the grant uses (ADR 0068); null when the subscription has no paid
 * base then, as an upgrade is refused on a renewal awaiting payment.
 */
export function upgradeEmailsAt(
  facts: SubscriptionAllowanceFacts,
  emailsPerMonth: number,
  prorationAt: number,
): number | null {
  const base = baseAt(facts, prorationAt);
  if (base === undefined || !countsAt(base, prorationAt)) return null;
  const period = allowancePeriodAt(subscriptionOf(facts, base), prorationAt);
  const current = upgradesAt(facts, base, period, prorationAt).emailsPerMonth;
  return prorated(Math.max(emailsPerMonth - current, 0), period, prorationAt);
}

/**
 * The organization's effective allowance at `at` (ADR 0068): the paid allowance while one is
 * valid; else the operator's for the UTC calendar month; else a paid allowance that ended early,
 * so the push ends the period the budget holds; else none.
 */
export function effectiveAllowanceAt(
  sources: OrganizationAllowanceSources,
  at: number,
): EffectiveAllowance | null {
  const paid = sources.subscription === null ? null : paidAllowanceAt(sources.subscription, at);
  const asPushed = (p: PaidAllowance): EffectiveAllowance => ({
    source: "paid",
    emails: p.emails,
    start: p.start,
    end: p.end,
  });
  if (paid !== null && at < paid.end) return asPushed(paid);
  if (sources.operatorAllowance !== null) {
    const month = budgetPeriodOf(at);
    return {
      source: "operator",
      emails: sources.operatorAllowance,
      start: startOfBudgetPeriod(month),
      end: endOfBudgetPeriod(month),
    };
  }
  return paid === null ? null : asPushed(paid);
}

/** What the control plane pushes to the organization's budget at a time, and when it is due again. */
export interface AllowancePushPlan {
  allowance: EffectiveAllowance;
  /** When the next push is due: the end of an allowance that ends later; null when only a change brings one. */
  nextPushAt: number | null;
}

/**
 * The allowance to push at `at` (ADR 0068): the effective allowance, or, with none, no emails for
 * the operator's UTC calendar month, so a budget that held an allowance stops lending from it. The
 * next push is due when the pushed allowance period ends; with no allowance, or one that already
 * ended, none is due until an operator change or a verified event recomputes it.
 */
export function allowancePushAt(
  sources: OrganizationAllowanceSources,
  at: number,
): AllowancePushPlan {
  const effective = effectiveAllowanceAt(sources, at);
  if (effective === null) {
    const month = budgetPeriodOf(at);
    return {
      allowance: {
        source: "operator",
        emails: 0,
        start: startOfBudgetPeriod(month),
        end: endOfBudgetPeriod(month),
      },
      nextPushAt: null,
    };
  }
  return { allowance: effective, nextPushAt: effective.end > at ? effective.end : null };
}
