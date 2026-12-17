// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { budgetPeriodOf, endOfBudgetPeriod } from "../src/index";

// ADR 0063: until plans are billed, the budget's period is the UTC calendar month.
describe("budget period", () => {
  // A zone 14 hours ahead of UTC, so a period read from local time would be the wrong month.
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Pacific/Kiritimati";
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("is the UTC month of the instant, whatever the local zone would say", () => {
    expect(budgetPeriodOf(Date.UTC(2026, 10, 30, 23, 59, 59, 999))).toBe("2026-11");
    expect(budgetPeriodOf(Date.UTC(2026, 11, 1))).toBe("2026-12");
    expect(budgetPeriodOf(Date.UTC(2027, 0, 1))).toBe("2027-01");
  });

  it("ends at the first instant of the next month, across a year", () => {
    expect(endOfBudgetPeriod(budgetPeriodOf(Date.UTC(2026, 10, 15, 12)))).toBe(
      Date.UTC(2026, 11, 1),
    );
    expect(endOfBudgetPeriod(budgetPeriodOf(Date.UTC(2026, 11, 31, 23, 59)))).toBe(
      Date.UTC(2027, 0, 1),
    );
    expect(endOfBudgetPeriod("2026-12")).toBe(Date.UTC(2027, 0, 1));
  });
});
