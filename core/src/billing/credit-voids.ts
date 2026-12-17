// SPDX-License-Identifier: AGPL-3.0-only
import type { PaymentReversal } from "../extensions/payments";

// What a refund or dispute of a credit purchase's payment takes back of its credit grant (ADR
// 0063, amendment of 2026-12-09). Only unused credits are voided: the budget lends at most the
// grant's amount less its voided units, and never reclaims a unit already lent, so the balance
// never goes below zero and nothing is recorded as owed.

function assertAmount(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`a payment's ${what} must be a whole number of at least 0`);
  }
}

/**
 * The units of a grant of `credits` that the payment's reversal voids: all of them while a dispute
 * is held (open or lost) or once refunds return at least what was paid; the refunded share,
 * rounded up so no refunded part of a credit stays spendable, for a partial refund; none
 * otherwise. A dispute won voids nothing by itself. Throws on amounts that are no whole numbers of
 * at least 0, a reading of the processor that is wrong.
 */
export function creditsVoidedBy(credits: number, reversal: PaymentReversal): number {
  assertAmount(reversal.paid, "amount paid");
  assertAmount(reversal.refunded, "amount refunded");
  if (reversal.dispute === "held") return credits;
  if (reversal.refunded === 0) return 0;
  if (reversal.refunded >= reversal.paid) return credits;
  // Exact in BigInt: the product of a grant's credits and a payment's amount can pass 2^53.
  const paid = BigInt(reversal.paid);
  return Number((BigInt(credits) * BigInt(reversal.refunded) + paid - 1n) / paid);
}
