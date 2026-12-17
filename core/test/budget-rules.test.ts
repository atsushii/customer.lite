// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  allowanceLeft,
  allowanceWakeAt,
  canWakeNow,
  waitingWakeAt,
  applyAllowancePush,
  assertAllowancePush,
  assertConsumed,
  assertConsumedCount,
  assertCreditGrantPush,
  assertLeaseKey,
  assertLeaseTerms,
  type AllowanceCount,
  type AllowancePush,
  type BudgetAccount,
  creditLeft,
  type CreditGrantState,
  drawLease,
  newBudgetAccount,
  sourceStillLends,
  unitsGivenBack,
} from "../src/index";

// The budget's arithmetic (ADR 0013, ADR 0063, ADR 0068), without a store. The contract suite runs
// the same rules through the Durable Object.

const NOV_10 = Date.UTC(2031, 10, 10);
const NOV_1 = Date.UTC(2031, 10, 1);
const DEC_1 = Date.UTC(2031, 11, 1);
const JAN_1 = Date.UTC(2032, 0, 1);
const terms = { leaseUnits: 20, leaseTtlMs: 3_600_000 };
const count = (over: Partial<AllowanceCount> = {}): AllowanceCount => ({
  source: "operator",
  start: NOV_1,
  end: DEC_1,
  emails: 100,
  lent: 0,
  ...over,
});
const account = (over: Partial<BudgetAccount> = {}): BudgetAccount => ({
  version: 1,
  current: count(),
  previous: null,
  latestStart: { paid: null, operator: NOV_1 },
  ...over,
});
const credit = (over: Partial<CreditGrantState> = {}): CreditGrantState => ({
  creditGrantId: "crg_1",
  amount: 10,
  expiresAt: DEC_1 + 1,
  lent: 0,
  ...over,
});
const push = (over: Partial<AllowancePush> = {}): AllowancePush => ({
  source: "operator",
  emails: 100,
  start: NOV_1,
  end: DEC_1,
  version: 2,
  ...over,
});
const applied = (result: ReturnType<typeof applyAllowancePush>): BudgetAccount => {
  if (result.outcome !== "applied") throw new Error(`expected applied, got ${result.outcome}`);
  return result.account;
};

describe("budget rules", () => {
  describe("an allowance push", () => {
    it("starts the first count of a new budget", () => {
      expect(applied(applyAllowancePush(newBudgetAccount(), push({ version: 1 }), NOV_10))).toEqual(
        account(),
      );
    });

    it("changes nothing for a version not newer than the one held", () => {
      expect(applyAllowancePush(account({ version: 2 }), push({ emails: 5 }), NOV_10)).toEqual({
        outcome: "unchanged",
      });
      expect(applyAllowancePush(account({ version: 3 }), push({ emails: 5 }), NOV_10)).toEqual({
        outcome: "unchanged",
      });
    });

    it("keeps the count of its source and start, whatever its emails or end", () => {
      const lent = account({ current: count({ lent: 60 }) });
      const upgraded = applied(applyAllowancePush(lent, push({ emails: 150 }), NOV_10));
      expect(upgraded.current).toEqual(count({ emails: 150, lent: 60 }));
      expect(upgraded.version).toBe(2);
      // A refund ends it early: accepted by version alone, also with its end in the past.
      const ended = applied(applyAllowancePush(lent, push({ end: NOV_10 - 1 }), NOV_10));
      expect(ended.current).toEqual(count({ end: NOV_10 - 1, lent: 60 }));
    });

    it("begins a new count for another source or a later start, keeping the old one as previous", () => {
      const lent = account({ current: count({ lent: 60 }) });
      const paid = applied(
        applyAllowancePush(
          lent,
          push({ source: "paid", start: NOV_10, end: NOV_10 + 30 * 86_400_000 }),
          NOV_10,
        ),
      );
      expect(paid.current).toEqual(
        count({ source: "paid", start: NOV_10, end: NOV_10 + 30 * 86_400_000, lent: 0 }),
      );
      expect(paid.previous).toEqual(count({ lent: 60 }));
      expect(paid.latestStart).toEqual({ paid: NOV_10, operator: NOV_1 });
      const december = applied(applyAllowancePush(lent, push({ start: DEC_1, end: JAN_1 }), DEC_1));
      expect(december.current).toEqual(count({ start: DEC_1, end: JAN_1 }));
      expect(december.previous).toEqual(count({ lent: 60 }));
    });

    it("resumes the previous count when it is pushed again, so going back cannot reset it", () => {
      const december = account({
        current: count({ start: DEC_1, end: JAN_1, lent: 5 }),
        previous: count({ lent: 60 }),
        latestStart: { paid: null, operator: DEC_1 },
      });
      const back = applied(applyAllowancePush(december, push({ version: 2, emails: 120 }), NOV_10));
      expect(back.current).toEqual(count({ emails: 120, lent: 60 }));
      expect(back.previous).toEqual(count({ start: DEC_1, end: JAN_1, lent: 5 }));
    });

    it("drops the older of the two counts it keeps", () => {
      const twoHeld = account({
        current: count({ start: DEC_1, end: JAN_1 }),
        previous: count(),
        latestStart: { paid: null, operator: DEC_1 },
      });
      const january = applied(
        applyAllowancePush(twoHeld, push({ start: JAN_1, end: Date.UTC(2032, 1, 1) }), JAN_1),
      );
      expect(january.previous).toEqual(count({ start: DEC_1, end: JAN_1 }));
      expect(applyAllowancePush(january, push({ version: 3 }), JAN_1)).toMatchObject({
        outcome: "refused",
        reason: "ended",
      });
    });

    it("refuses a new count whose end has passed or whose start is earlier than the latest held", () => {
      expect(
        applyAllowancePush(account(), push({ start: DEC_1, end: JAN_1 }), JAN_1),
      ).toMatchObject({
        outcome: "refused",
        reason: "ended",
      });
      const december = account({
        current: count({ start: DEC_1, end: JAN_1 }),
        latestStart: { paid: null, operator: DEC_1 },
      });
      expect(
        applyAllowancePush(december, push({ start: NOV_10, end: JAN_1 }), DEC_1),
      ).toMatchObject({
        outcome: "refused",
        reason: "earlier_start",
      });
      // The latest start is per source: an earlier paid start is not refused by an operator one.
      expect(
        applyAllowancePush(december, push({ source: "paid", start: NOV_10, end: JAN_1 }), DEC_1)
          .outcome,
      ).toBe("applied");
    });

    it("refuses to begin again a count it dropped, so going back never lends a period twice", () => {
      // Operator November, all lent; two paid pushes drop it from the two counts held.
      const lentOut = account({ current: count({ lent: 100 }) });
      const paid1 = applied(
        applyAllowancePush(lentOut, push({ source: "paid", start: NOV_10 }), NOV_10),
      );
      const paid2 = applied(
        applyAllowancePush(
          paid1,
          push({ source: "paid", start: NOV_10 + 1, version: 3 }),
          NOV_10 + 1,
        ),
      );
      expect(paid2.previous?.source).toBe("paid");
      // The push says the paid count no longer applies (a refund), so it stops lending now.
      const refused = applyAllowancePush(paid2, push({ version: 4 }), NOV_10 + 2);
      expect(refused).toEqual({
        outcome: "refused",
        reason: "earlier_start",
        account: { ...paid2, version: 4, current: { ...paid2.current, end: NOV_10 + 2 } },
      });
      if (refused.outcome !== "refused") throw new Error(refused.outcome);
      expect(allowanceLeft(refused.account, NOV_10 + 2)).toBe(0);
    });

    it("stops the current count lending on a refused push, as the allowance that applies is another", () => {
      const december = account({
        current: count({ source: "paid", start: DEC_1, end: JAN_1 }),
        latestStart: { paid: DEC_1, operator: null },
      });
      const ended = applyAllowancePush(december, push({ version: 2 }), DEC_1 + 5);
      expect(ended).toMatchObject({ outcome: "refused", reason: "ended" });
      if (ended.outcome !== "refused") throw new Error(ended.outcome);
      expect(ended.account.current).toEqual(
        count({ source: "paid", start: DEC_1, end: DEC_1 + 5 }),
      );
      expect(allowanceLeft(ended.account, DEC_1 + 5)).toBe(0);
      // An end already past stays where it was.
      const past = account({ current: count({ end: NOV_10 }) });
      const again = applyAllowancePush(past, push({ start: NOV_10, end: NOV_10 + 1 }), DEC_1);
      if (again.outcome !== "refused") throw new Error(again.outcome);
      expect(again.account.current?.end).toBe(NOV_10);
    });

    it("takes a refused push's version, so an older read delivered after it changes nothing", () => {
      const december = account({
        current: count({ start: DEC_1, end: JAN_1 }),
        latestStart: { paid: null, operator: DEC_1 },
      });
      const refused = applyAllowancePush(december, push({ version: 5 }), DEC_1);
      if (refused.outcome !== "refused") throw new Error(refused.outcome);
      expect(refused.account.version).toBe(5);
      expect(
        applyAllowancePush(refused.account, push({ start: DEC_1, end: JAN_1, version: 4 }), DEC_1),
      ).toEqual({ outcome: "unchanged" });
    });

    it("throws on a push that is not whole, non-negative numbers of a known source", () => {
      expect(() => assertAllowancePush(push({ version: 0 }))).toThrow();
      expect(() => assertAllowancePush(push({ emails: -1 }))).toThrow();
      expect(() => assertAllowancePush(push({ emails: 1.5 }))).toThrow();
      expect(() => assertAllowancePush(push({ start: Number.NaN }))).toThrow();
      expect(() => assertAllowancePush(push({ end: -1 }))).toThrow();
      expect(() => assertAllowancePush(push({ source: "free" as "paid" }))).toThrow();
      expect(() => assertAllowancePush(push())).not.toThrow();
    });
  });

  it("lends the allowance only inside its period, and none past what it lent", () => {
    expect(allowanceLeft(account(), NOV_10)).toBe(100);
    expect(allowanceLeft(account({ current: count({ lent: 130 }) }), NOV_10)).toBe(0);
    expect(allowanceLeft(account(), DEC_1)).toBe(0);
    expect(allowanceLeft(account(), NOV_1 - 1)).toBe(0);
    expect(allowanceLeft(newBudgetAccount(), NOV_10)).toBe(0);
  });

  it("counts no credit units left past an expiry", () => {
    expect(creditLeft(credit({ lent: 4 }), NOV_10)).toBe(6);
    expect(creditLeft(credit({ expiresAt: NOV_10 }), NOV_10)).toBe(0);
  });

  it("draws from the allowance, then the credit that expires first, then by ID, one source each", () => {
    const credits = [
      credit({ creditGrantId: "crg_b", expiresAt: DEC_1 + 5 }),
      credit({ creditGrantId: "crg_late", expiresAt: DEC_1 + 9 }),
      credit({ creditGrantId: "crg_a", expiresAt: DEC_1 + 5, amount: 3 }),
    ];
    expect(drawLease(account({ current: count({ lent: 95 }) }), credits, NOV_10, terms)).toEqual({
      source: { kind: "allowance" },
      allowance: { source: "operator", start: NOV_1 },
      amount: 5,
      expiresAt: NOV_10 + terms.leaseTtlMs,
    });
    expect(drawLease(account({ current: count({ lent: 100 }) }), credits, NOV_10, terms)).toEqual({
      source: { kind: "credit", creditGrantId: "crg_a" },
      allowance: null,
      amount: 3,
      expiresAt: NOV_10 + terms.leaseTtlMs,
    });
    expect(drawLease(newBudgetAccount(), [], NOV_10, terms)).toBeNull();
  });

  it("ends an allowance lease at its period's end, and a credit lease at its grant, not the period", () => {
    expect(drawLease(account(), [], DEC_1 - 1000, terms)?.expiresAt).toBe(DEC_1);
    const afterPeriod = drawLease(account(), [credit({ expiresAt: JAN_1 })], DEC_1, terms);
    expect(afterPeriod).toMatchObject({ allowance: null, expiresAt: DEC_1 + terms.leaseTtlMs });
    expect(
      drawLease(newBudgetAccount(), [credit({ expiresAt: NOV_10 + 1000 })], NOV_10, terms)
        ?.expiresAt,
    ).toBe(NOV_10 + 1000);
  });

  it("gives back a report's unused units once, and a lower count's difference", () => {
    expect(unitsGivenBack({ amount: 20, reportedConsumed: null }, 5)).toBe(15);
    expect(unitsGivenBack({ amount: 20, reportedConsumed: 5 }, 5)).toBe(0);
    expect(unitsGivenBack({ amount: 20, reportedConsumed: 5 }, 3)).toBe(2);
    expect(unitsGivenBack({ amount: 20, reportedConsumed: 5 }, 9)).toBe(0);
  });

  it("returns units only to a count the budget still holds, or to an unexpired credit grant", () => {
    const novemberLease = {
      source: { kind: "allowance" } as const,
      allowance: { source: "operator" as const, start: NOV_1 },
    };
    expect(sourceStillLends(novemberLease, account(), null, NOV_10)).toBe(true);
    const december = account({
      current: count({ start: DEC_1, end: JAN_1 }),
      previous: count(),
    });
    expect(sourceStillLends(novemberLease, december, null, DEC_1)).toBe(true);
    const january = account({
      current: count({ start: JAN_1 }),
      previous: count({ start: DEC_1 }),
    });
    expect(sourceStillLends(novemberLease, january, null, JAN_1)).toBe(false);
    const paid = { ...novemberLease, allowance: { source: "paid" as const, start: NOV_1 } };
    expect(sourceStillLends(paid, account(), null, NOV_10)).toBe(false);
    const creditLease = {
      source: { kind: "credit", creditGrantId: "crg_1" } as const,
      allowance: null,
    };
    expect(sourceStillLends(creditLease, newBudgetAccount(), credit(), JAN_1)).toBe(false);
    expect(
      sourceStillLends(creditLease, newBudgetAccount(), credit({ expiresAt: JAN_1 + 1 }), JAN_1),
    ).toBe(true);
    expect(sourceStillLends(creditLease, newBudgetAccount(), null, NOV_10)).toBe(false);
  });

  it("wakes the organization's waiting projects now if the allowance lends or it has credit units", () => {
    expect(canWakeNow(account(), false, NOV_10)).toBe(true);
    const spent = account({ current: count({ lent: 100 }) });
    expect(canWakeNow(spent, false, NOV_10)).toBe(false);
    expect(canWakeNow(spent, true, NOV_10)).toBe(true);
  });

  it("wakes the waiting projects now if they can send, else at the allowance's start, else never", () => {
    const spent = account({ current: count({ lent: 100 }) });
    expect(waitingWakeAt(spent, false, NOV_10)).toBeNull();
    expect(waitingWakeAt(spent, true, NOV_10)).toBe(NOV_10);
    expect(waitingWakeAt(account(), false, NOV_1 - 5)).toBe(NOV_1);
    expect(waitingWakeAt(account(), true, NOV_1 - 5)).toBe(NOV_1 - 5);
  });

  it("wakes for the allowance now while it lends, at its start when that lies ahead, else never by itself", () => {
    expect(allowanceWakeAt(account(), NOV_10)).toBe(NOV_10);
    expect(allowanceWakeAt(account({ current: count({ lent: 100 }) }), NOV_10)).toBeNull();
    expect(allowanceWakeAt(account(), DEC_1)).toBeNull();
    expect(allowanceWakeAt(account(), NOV_1 - 5)).toBe(NOV_1);
    expect(allowanceWakeAt(account({ current: count({ emails: 0 }) }), NOV_1 - 5)).toBeNull();
    expect(allowanceWakeAt(newBudgetAccount(), NOV_10)).toBeNull();
  });

  it("refuses lease terms, keys, and counts outside their bounds", () => {
    expect(() => assertLeaseTerms({ leaseUnits: 101, leaseTtlMs: 1000 })).toThrow();
    expect(() => assertLeaseTerms({ leaseUnits: 0, leaseTtlMs: 1000 })).toThrow();
    expect(() => assertLeaseTerms({ leaseUnits: 100, leaseTtlMs: 0 })).toThrow();
    expect(() => assertLeaseTerms({ leaseUnits: 100, leaseTtlMs: 1000 })).not.toThrow();
    expect(() => assertLeaseKey("")).toThrow();
    expect(() => assertLeaseKey("k".repeat(129))).toThrow();
    expect(() => assertLeaseKey("k".repeat(128))).not.toThrow();
    expect(() => assertLeaseKey(42 as unknown as string)).toThrow();
    expect(() => assertCreditGrantPush({ creditGrantId: "", amount: 1, expiresAt: 1 })).toThrow();
    expect(() => assertConsumedCount(-1)).toThrow();
    expect(() => assertConsumedCount(0.5)).toThrow();
    expect(() => assertConsumedCount(7)).not.toThrow();
    expect(() => assertConsumed({ amount: 5 }, 6)).toThrow();
    expect(() => assertConsumed({ amount: 5 }, 0.5)).toThrow();
    expect(() => assertConsumed({ amount: 5 }, 5)).not.toThrow();
  });
});
