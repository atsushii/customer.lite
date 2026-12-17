// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isHighBounce } from "../src/metrics/bounce";

const ofSent = (count: number, outOf: number) => ({ count, outOf, of: "sent" });

describe("a bounce share marked High", () => {
  it("is 2% or more of at least 100 sent", () => {
    expect(isHighBounce(ofSent(2, 100))).toBe(true);
    expect(isHighBounce(ofSent(1, 100))).toBe(false);
    expect(isHighBounce(ofSent(2, 99))).toBe(false);
    expect(isHighBounce(ofSent(3, 150))).toBe(true);
    expect(isHighBounce(ofSent(2, 101))).toBe(false);
  });
});
