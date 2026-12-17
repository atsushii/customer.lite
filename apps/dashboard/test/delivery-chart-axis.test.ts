// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { axisScale } from "../src/metrics/DeliveryChart";

describe("the chart's axis", () => {
  it.each([
    [0, { top: 1, step: 1 }],
    [1, { top: 1, step: 1 }],
    [3, { top: 3, step: 1 }],
    [9, { top: 10, step: 5 }],
    [27, { top: 30, step: 10 }],
    [45, { top: 60, step: 20 }],
    [999, { top: 1000, step: 500 }],
  ])("reaches %i with a round top and step", (tallest, scale) => {
    expect(axisScale(tallest)).toEqual(scale);
  });

  it("has at most four steps, and its top is at least the tallest column", () => {
    for (let tallest = 1; tallest <= 5000; tallest += 7) {
      const { top, step } = axisScale(tallest);
      expect(top).toBeGreaterThanOrEqual(tallest);
      expect(top / step).toBeLessThanOrEqual(4);
    }
  });
});
