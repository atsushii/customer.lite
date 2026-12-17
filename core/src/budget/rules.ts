// SPDX-License-Identifier: AGPL-3.0-only
// The arithmetic of an organization's send budget (ADR 0013, ADR 0063, ADR 0068) as pure functions
// over its state: which allowance period a push counts in, what a lease lends, what a report gives
// back and where it goes, and when waiting projects wake. The budget learns its
// allowance periods from the control plane's pushes and never rolls into a next one by itself. The
// store that keeps the budget runs the operations around them (idempotency, binding, waking).

import type {
  AllowancePush,
  AllowanceSource,
  CreditGrantCap,
  CreditGrantPush,
  LeaseSource,
} from "../ports";

/** An allowance period as the budget counts it: pushed with its source and start, which name it. */
export interface AllowanceCount {
  source: AllowanceSource;
  start: number;
  /** The first instant it no longer lends; a push may move it, also into the past. */
  end: number;
  emails: number;
  /** What its lease grants lent of it, less what reports gave back. */
  lent: number;
}

/** The allowance period a lease grant drew from: its source and start. */
export interface AllowanceKey {
  source: AllowanceSource;
  start: number;
}

/**
 * The organization's allowance as the budget holds it (ADR 0068): the last push's version, the
 * count that lends and the one before it, and the latest start pushed for each source.
 */
export interface BudgetAccount {
  version: number;
  current: AllowanceCount | null;
  previous: AllowanceCount | null;
  latestStart: Record<AllowanceSource, number | null>;
}

/** A credit grant as the budget keeps it: what it holds, until when, and what is lent of it. */
export interface CreditGrantState {
  creditGrantId: string;
  amount: number;
  expiresAt: number;
  lent: number;
}

/** How much one lease grant lends at most, and for how long at most. */
export interface LeaseTerms {
  leaseUnits: number;
  leaseTtlMs: number;
}

/** What a new lease grant lends: from one source, how many units, until when. */
export interface LeaseDraw {
  source: LeaseSource;
  /** The allowance period it draws from; null for a credit grant. */
  allowance: AllowanceKey | null;
  amount: number;
  expiresAt: number;
}

/**
 * The most units one lease grant may lend. Leases never lend past the allowance plus unexpired
 * credits, so they add no overshoot; the cap bounds how many units one project store can hold
 * back from the organization's other stores until the lease expires.
 */
export const MAX_LEASE_UNITS = 100;

/** The lease terms the budget uses unless its store is given others. */
export const DEFAULT_LEASE_TERMS: LeaseTerms = { leaseUnits: 20, leaseTtlMs: 60 * 60 * 1000 };

/** The longest idempotency key a lease request may carry. */
export const MAX_LEASE_KEY_LENGTH = 128;

function assertWholeNumber(value: number, what: string, min: number): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${what} must be a whole number of at least ${min}`);
  }
}

export function assertLeaseTerms(terms: LeaseTerms): void {
  assertWholeNumber(terms.leaseUnits, "leaseUnits", 1);
  if (terms.leaseUnits > MAX_LEASE_UNITS) {
    throw new Error(`leaseUnits must be at most ${MAX_LEASE_UNITS}`);
  }
  assertWholeNumber(terms.leaseTtlMs, "leaseTtlMs", 1);
}

export function assertLeaseKey(idempotencyKey: string): void {
  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.length === 0 ||
    idempotencyKey.length > MAX_LEASE_KEY_LENGTH
  ) {
    throw new Error(`idempotencyKey must have 1 to ${MAX_LEASE_KEY_LENGTH} characters`);
  }
}

const ALLOWANCE_SOURCES: readonly AllowanceSource[] = ["paid", "operator"];

export function assertAllowancePush(push: AllowancePush): void {
  if (!ALLOWANCE_SOURCES.includes(push.source)) throw new Error("source must be paid or operator");
  assertWholeNumber(push.version, "version", 1);
  assertWholeNumber(push.emails, "emails", 0);
  assertWholeNumber(push.start, "start", 0);
  assertWholeNumber(push.end, "end", 0);
}

export function assertCreditGrantPush(push: CreditGrantPush): void {
  if (push.creditGrantId === "") throw new Error("creditGrantId must not be empty");
  assertWholeNumber(push.amount, "amount", 1);
  assertWholeNumber(push.expiresAt, "expiresAt", 0);
}

/** How a purchase's credit grant keys begin: one processor's never match another's. */
export const purchaseGrantKeyPrefix = (processor: string) => `purchase:${processor}:`;

/** A purchase's credit grant key, unique in the installation: by processor and checkout. */
export const purchaseGrantKey = (processor: string, checkoutId: string) =>
  `${purchaseGrantKeyPrefix(processor)}${checkoutId}`;

export function assertCreditGrantCap(cap: CreditGrantCap): void {
  if (cap.creditGrantId === "") throw new Error("creditGrantId must not be empty");
  assertWholeNumber(cap.amount, "amount", 0);
}

/** Throws on a consumed count that is not a whole number of at least 0. */
export function assertConsumedCount(consumed: number): void {
  assertWholeNumber(consumed, "consumed", 0);
}

/** Throws on a consumed count that is not a whole number within the lease. */
export function assertConsumed(lease: { amount: number }, consumed: number): void {
  assertConsumedCount(consumed);
  if (consumed > lease.amount) throw new Error("consumed is more than the lease grant lent");
}

/** A new account: no allowance pushed, nothing lent. */
export function newBudgetAccount(): BudgetAccount {
  return { version: 0, current: null, previous: null, latestStart: { paid: null, operator: null } };
}

/** What a push does to the account (ADR 0068). */
export type AllowancePushResult =
  | { outcome: "applied"; account: BudgetAccount }
  | { outcome: "unchanged" }
  /**
   * Refused: the account takes the push's version, so an older read changes nothing, and its
   * current count stops lending.
   */
  | { outcome: "refused"; reason: "ended" | "earlier_start"; account: BudgetAccount };

const isCountOf = (count: AllowanceCount | null, key: AllowanceKey): count is AllowanceCount =>
  count !== null && count.source === key.source && count.start === key.start;

/**
 * The account after a push (ADR 0068). A version not newer than the one held changes nothing. A
 * push of a count the account holds, the current one or the previous, keeps that count and makes
 * it current with the push's emails and end, also an end in the past (a refund); so a push that
 * goes back resumes its count instead of resetting it. Any other push begins a new count, unless
 * its end has passed or its start is not later than the latest pushed for its source (a count of
 * that start was held and dropped, and beginning it again would lend its period twice): the new
 * count is current, the old current is kept as previous, and the one before is dropped. A refused
 * push still takes its version, and the current count stops lending: the push says another applies.
 */
export function applyAllowancePush(
  account: BudgetAccount,
  push: AllowancePush,
  now: number,
): AllowancePushResult {
  if (push.version <= account.version) return { outcome: "unchanged" };
  // A newer push names the allowance that applies now. When it is refused, the current count,
  // which it is not, stops lending now, as a refund's push would end it: a paid count refunded to
  // the operator's month it dropped lends nothing rather than go on lending the paid emails.
  const held = account.current;
  const stopped = held === null ? null : { ...held, end: Math.min(held.end, now) };
  const update = { emails: push.emails, end: push.end };
  if (isCountOf(account.current, push)) {
    return {
      outcome: "applied",
      account: { ...account, version: push.version, current: { ...account.current, ...update } },
    };
  }
  if (isCountOf(account.previous, push)) {
    return {
      outcome: "applied",
      account: {
        ...account,
        version: push.version,
        current: { ...account.previous, ...update },
        previous: account.current,
      },
    };
  }
  const refused = (reason: "ended" | "earlier_start"): AllowancePushResult => ({
    outcome: "refused",
    reason,
    account: { ...account, version: push.version, current: stopped },
  });
  if (push.end <= now) return refused("ended");
  const latest = account.latestStart[push.source];
  if (latest !== null && push.start <= latest) return refused("earlier_start");
  return {
    outcome: "applied",
    account: {
      version: push.version,
      current: { source: push.source, start: push.start, ...update, lent: 0 },
      previous: account.current,
      latestStart: { ...account.latestStart, [push.source]: push.start },
    },
  };
}

/** Whether the count lends at `now`: inside its allowance period. */
const lendsAt = (count: AllowanceCount, now: number) => count.start <= now && now < count.end;

/** The current allowance's units not lent, none outside its period or past a decrease. */
export function allowanceLeft(account: BudgetAccount, now: number): number {
  const count = account.current;
  return count !== null && lendsAt(count, now) ? Math.max(0, count.emails - count.lent) : 0;
}

/** The credit grant's units not lent; none once it has expired. */
export function creditLeft(credit: CreditGrantState, now: number): number {
  return credit.expiresAt > now ? Math.max(0, credit.amount - credit.lent) : 0;
}

/**
 * The next lease grant (ADR 0063, ADR 0068): from the organization's allowance while its period
 * lends and it has units, else from the organization's credit grant that expires first (by ID
 * when two expire together), never mixed, so it is smaller when that source runs low. An
 * allowance lease ends no later than its period; a credit lease no later than its grant, whatever
 * the allowance period. Null when no source has units. `credits` are the organization's.
 */
export function drawLease(
  account: BudgetAccount,
  credits: readonly CreditGrantState[],
  now: number,
  terms: LeaseTerms,
): LeaseDraw | null {
  const latestEnd = now + terms.leaseTtlMs;
  const fromAllowance = allowanceLeft(account, now);
  if (fromAllowance > 0 && account.current !== null) {
    const { source, start, end } = account.current;
    return {
      source: { kind: "allowance" },
      allowance: { source, start },
      amount: Math.min(terms.leaseUnits, fromAllowance),
      expiresAt: Math.min(latestEnd, end),
    };
  }
  const credit = credits
    .filter((c) => creditLeft(c, now) > 0)
    .sort(
      (a, b) =>
        a.expiresAt - b.expiresAt ||
        (a.creditGrantId < b.creditGrantId ? -1 : a.creditGrantId > b.creditGrantId ? 1 : 0),
    )[0];
  if (credit === undefined) return null;
  return {
    source: { kind: "credit", creditGrantId: credit.creditGrantId },
    allowance: null,
    amount: Math.min(terms.leaseUnits, creditLeft(credit, now)),
    expiresAt: Math.min(latestEnd, credit.expiresAt),
  };
}

/**
 * The units a report gives back (ADR 0013): the lease's units not consumed, less what earlier
 * reports gave back. A repeated or higher count gives back nothing.
 */
export function unitsGivenBack(
  lease: { amount: number; reportedConsumed: number | null },
  consumed: number,
): number {
  return Math.max(0, (lease.reportedConsumed ?? lease.amount) - consumed);
}

/**
 * Whether units given back return to the lease's source: to its allowance period's count while
 * the budget still holds it (current or previous), to a credit grant only while it is unexpired.
 * Otherwise they lapse (ADR 0063, ADR 0068).
 */
export function sourceStillLends(
  lease: { source: LeaseSource; allowance: AllowanceKey | null },
  account: BudgetAccount,
  credit: CreditGrantState | null,
  now: number,
): boolean {
  if (lease.source.kind === "allowance") {
    return lease.allowance !== null && heldCountOf(account, lease.allowance) !== null;
  }
  return credit !== null && credit.expiresAt > now;
}

/** Which held count a lease's allowance key names: `current`, `previous`, or neither. */
export function heldCountOf(
  account: BudgetAccount,
  key: AllowanceKey,
): "current" | "previous" | null {
  if (isCountOf(account.current, key)) return "current";
  if (isCountOf(account.previous, key)) return "previous";
  return null;
}

/**
 * When the allowance lets waiting projects send: now while it lends with units left, at its start
 * while that lies ahead and it has units, else never by itself: only the next push brings units.
 */
export function allowanceWakeAt(account: BudgetAccount, now: number): number | null {
  const count = account.current;
  if (count === null || count.emails - count.lent <= 0) return null;
  if (lendsAt(count, now)) return now;
  return now < count.start ? count.start : null;
}

/**
 * Whether the organization's projects waiting for units can send now: its allowance lends, or it
 * has credit units at `now` (`hasCreditUnits`).
 */
export function canWakeNow(account: BudgetAccount, hasCreditUnits: boolean, now: number): boolean {
  return allowanceLeft(account, now) > 0 || hasCreditUnits;
}

/**
 * When the organization's waiting projects can next be woken: now if they can send now, else when
 * the allowance's period starts if that lies ahead with units, else null: only a push brings
 * units.
 */
export function waitingWakeAt(
  account: BudgetAccount,
  hasCreditUnits: boolean,
  now: number,
): number | null {
  if (canWakeNow(account, hasCreditUnits, now)) return now;
  return allowanceWakeAt(account, now);
}
