// SPDX-License-Identifier: AGPL-3.0-only
// The operator's allowance period: the UTC calendar month, as `YYYY-MM` (ADR 0063, ADR 0068). A
// paid allowance's period follows its subscription (./allowance.ts).

/** The period that contains `at` (milliseconds since the Unix epoch). */
export function budgetPeriodOf(at: number): string {
  if (!Number.isFinite(at)) throw new Error("a budget period needs a time");
  const date = new Date(at);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${month}`;
}

/** The first instant of `period`. */
export function startOfBudgetPeriod(period: string): number {
  const [year, month] = period.split("-").map(Number) as [number, number];
  return Date.UTC(year, month - 1, 1);
}

/** The first instant after `period`. */
export function endOfBudgetPeriod(period: string): number {
  const [year, month] = period.split("-").map(Number) as [number, number];
  return Date.UTC(year, month, 1);
}
