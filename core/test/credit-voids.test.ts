// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { creditsVoidedBy } from "../src/index";

// What a refund or dispute of a purchase's payment voids of its credit grant (ADR 0063, amendment
// of 2026-12-09): all of it for a dispute held or lost, or a refund in full; the refunded share,
// rounded up, for a partial refund; nothing otherwise, a dispute won included.

describe("creditsVoidedBy", () => {
  it("voids nothing for a payment neither refunded nor disputed", () => {
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 0, dispute: "none" })).toBe(0);
  });

  it("voids every credit of a payment refunded in full, or more, as a refund in another currency could read", () => {
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 2_000, dispute: "none" })).toBe(20_000);
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 2_001, dispute: "none" })).toBe(20_000);
  });

  it("voids every credit of a payment whose dispute is open or lost", () => {
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 0, dispute: "held" })).toBe(20_000);
  });

  it("voids only what a refund took back once a dispute is won", () => {
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 0, dispute: "won" })).toBe(0);
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 1_000, dispute: "won" })).toBe(10_000);
  });

  it("voids the refunded share of a partial refund, rounded up", () => {
    expect(creditsVoidedBy(20_000, { paid: 2_000, refunded: 1_000, dispute: "none" })).toBe(10_000);
    expect(creditsVoidedBy(10_000, { paid: 3, refunded: 1, dispute: "none" })).toBe(3_334);
    expect(creditsVoidedBy(1, { paid: 1_000, refunded: 1, dispute: "none" })).toBe(1);
  });

  it("is exact for the largest amounts, where a float product would round", () => {
    const paid = 99_999_999;
    expect(creditsVoidedBy(1_000_000_000, { paid, refunded: paid - 1, dispute: "none" })).toBe(
      999_999_990,
    );
  });

  it("voids every credit of a payment that took nothing but was refunded", () => {
    expect(creditsVoidedBy(20_000, { paid: 0, refunded: 1, dispute: "none" })).toBe(20_000);
  });

  it.each([
    ["a negative refund", { paid: 2_000, refunded: -1 }],
    ["part of a cent", { paid: 2_000, refunded: 0.5 }],
    ["a negative payment", { paid: -1, refunded: 0 }],
  ])("throws on %s, a reading of the processor that is wrong", (_label, amounts) => {
    expect(() => creditsVoidedBy(20_000, { ...amounts, dispute: "none" })).toThrow();
  });
});
