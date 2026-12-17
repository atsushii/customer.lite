// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { linesBetween, type Box } from "../src/workflows/canvas/lines";
import type { GraphEdge } from "../src/workflows/graph/graph";
import type { Layout } from "../src/workflows/graph/layout";

/** A box from its left, top, width and height. */
function box(left: number, top: number, width: number, height: number): Box {
  return {
    left,
    right: left + width,
    x: left + width / 2,
    top,
    bottom: top + height,
    y: top + height / 2,
  };
}

function cells(entries: Record<string, [column: number, row: number]>): Pick<Layout, "cells"> {
  return {
    cells: new Map(Object.entries(entries).map(([key, [column, row]]) => [key, { column, row }])),
  };
}

describe("the lines between the diagram's boxes", () => {
  it("draws a way down as a straight line from the bottom of one box to the top of the next", () => {
    const boxes = new Map([
      ["a", box(0, 0, 100, 40)],
      ["b", box(0, 80, 100, 40)],
    ]);
    const edges: GraphEdge[] = [{ from: "a", to: "b", label: "Met", drawn: true }];
    expect(linesBetween(boxes, edges, cells({ a: [0, 0], b: [0, 1] }))).toEqual([
      { key: "a>b", path: "M 50 40 V 80", label: { text: "Met", x: 50, y: 70 } },
    ]);
  });

  it("draws a way to a box level with it straight across, labelled half way", () => {
    const boxes = new Map([
      ["c", box(0, 0, 100, 40)],
      ["end", box(180, 10, 60, 20)],
    ]);
    const edges: GraphEdge[] = [{ from: "c", to: "end", label: "Not met", drawn: true }];
    expect(linesBetween(boxes, edges, cells({ c: [0, 0], end: [1, 0] }))).toEqual([
      { key: "c>end", path: "M 100 20 H 180", label: { text: "Not met", x: 140, y: 20 } },
    ]);
  });

  it("bends a way down to another column half way between the rows", () => {
    const boxes = new Map([
      ["t", box(0, 0, 100, 40)],
      ["b", box(200, 80, 100, 40)],
    ]);
    const edges: GraphEdge[] = [{ from: "t", to: "b", drawn: true }];
    expect(linesBetween(boxes, edges, cells({ t: [0, 0], b: [1, 1] }))).toEqual([
      { key: "t>b", path: "M 50 40 V 60 H 250 V 80", label: undefined },
    ]);
  });

  it("draws no line no run takes, nor one to a box that is not shown", () => {
    const boxes = new Map([
      ["exit", box(0, 0, 100, 40)],
      ["late", box(0, 80, 100, 40)],
    ]);
    const edges: GraphEdge[] = [
      { from: "exit", to: "late", drawn: false },
      { from: "late", to: "hidden", drawn: true },
    ];
    expect(
      linesBetween(boxes, edges, cells({ exit: [0, 0], late: [0, 1], hidden: [1, 1] })),
    ).toEqual([]);
  });
});
