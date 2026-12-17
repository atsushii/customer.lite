// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeliveryChart, type ChartColumn, type ChartSeries } from "../src/metrics/DeliveryChart";

// The chart draws any series of segments that split a column's total (DESIGN.md, "Figures and
// the chart"), each segment's count found by its key.

const SERIES: ChartSeries = {
  title: (interval) => `Things each ${interval}`,
  caption: (interval) => `Things each ${interval}`,
  total: { name: "Things", words: "things" },
  segments: [
    { key: "red", className: "chart-delivered", name: "Red", words: "red" },
    { key: "blue", className: "chart-no-result", name: "Blue", words: "blue" },
  ],
};

function column(counts: Record<string, number>): ChartColumn {
  return { key: "d", label: "Nov 22", shortLabel: "Nov 22", counts };
}

describe("a chart of a series of segments", () => {
  it("says each column's total, the sum of its segments, and each segment's count by its key", () => {
    const html = renderToStaticMarkup(
      <DeliveryChart series={SERIES} interval="day" columns={[column({ blue: 2, red: 5 })]} />,
    );
    expect(html).toContain("Things each day");
    expect(html).toContain("Nov 22: 7 things: 5 red; 2 blue");
  });

  it("refuses a column without a count for one of the segments, rather than draw a zero", () => {
    expect(() =>
      renderToStaticMarkup(
        <DeliveryChart series={SERIES} interval="day" columns={[column({ red: 5 })]} />,
      ),
    ).toThrow(/no count for "blue"/);
  });
});
