// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { markLabels, type ChartColumn } from "../src/metrics/DeliveryChart";
import { listWords } from "../src/metrics/share";

/** `n` columns, with the versions that first ran in some of them. */
function columns(n: number, firstRan: Record<number, string[]>): ChartColumn[] {
  return Array.from({ length: n }, (_, i) => ({
    key: String(i),
    label: String(i),
    shortLabel: String(i),
    counts: { delivered_ok: 1, pending: 0, problem: 0 },
    firstRan: firstRan[i],
  }));
}

describe("the labels over the columns in which versions first ran", () => {
  it("labels a marked column with its versions, from the rule rightwards", () => {
    expect(markLabels(columns(30, { 3: ["v3"] }))[3]).toEqual({
      words: "v3 first run",
      align: "start",
    });
  });

  it("names two versions of one interval in one label", () => {
    expect(markLabels(columns(30, { 3: ["v3", "v4"] }))[3]?.words).toBe("v3, v4 first run");
  });

  it("ends a label in the last third of the chart at its rule, so it stays over the plot", () => {
    expect(markLabels(columns(30, { 20: ["v3"] }))[20]?.align).toBe("end");
    expect(markLabels(columns(30, { 19: ["v3"] }))[19]?.align).toBe("start");
  });

  it("joins marks nearer than half the chart into one label, at the later rule", () => {
    const labels = markLabels(columns(13, { 9: ["v2"], 11: ["v3"] }));
    expect(labels[9]).toBeUndefined();
    expect(labels[11]).toEqual({ words: "v2, v3 first run", align: "end" });
  });

  it("labels marks half the chart apart or more on their own", () => {
    const labels = markLabels(columns(12, { 2: ["v2"], 8: ["v3"] }));
    expect(labels[2]?.words).toBe("v2 first run");
    expect(labels[8]?.words).toBe("v3 first run");
  });

  it("labels no column that no version first ran in", () => {
    expect(markLabels(columns(5, {})).every((label) => label === undefined)).toBe(true);
  });
});

describe("names in a sentence", () => {
  it("joins one, two and three names as English does", () => {
    expect(listWords(["v2"])).toBe("v2");
    expect(listWords(["v2", "v3"])).toBe("v2 and v3");
    expect(listWords(["v1", "v2", "v3"])).toBe("v1, v2, and v3");
  });
});
