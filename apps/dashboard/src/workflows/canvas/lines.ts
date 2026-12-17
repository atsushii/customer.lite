// SPDX-License-Identifier: AGPL-3.0-only
import type { GraphEdge } from "../graph/graph";
import type { Layout } from "../graph/layout";

// The geometry of the diagram's lines (ADR 0065): pure, from the boxes the canvas measures.

/** A drawn item's box, in the grid's own pixels, unzoomed. */
export interface Box {
  left: number;
  right: number;
  /** The middle, across. */
  x: number;
  top: number;
  bottom: number;
  /** The middle, down. */
  y: number;
}

export interface Line {
  key: string;
  /** An SVG path. */
  path: string;
  label?: { text: string; x: number; y: number } | undefined;
}

/**
 * The lines of the edges a run takes between the boxes shown. A way to an item on the same row,
 * as a condition's exit, goes straight across; a way down goes from the bottom middle of one box
 * to the top middle of the next, bending half way between the rows when it changes column.
 */
export function linesBetween(
  boxes: ReadonlyMap<string, Box>,
  edges: readonly GraphEdge[],
  layout: Pick<Layout, "cells">,
): Line[] {
  return edges.flatMap((edge) => {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!edge.drawn || from === undefined || to === undefined) return [];
    const key = `${edge.from}>${edge.to}`;
    if (layout.cells.get(edge.from)?.row === layout.cells.get(edge.to)?.row) {
      const { y } = to;
      return [
        {
          key,
          path: `M ${from.right} ${y} H ${to.left}`,
          label:
            edge.label === undefined
              ? undefined
              : { text: edge.label, x: from.right + (to.left - from.right) / 2, y },
        },
      ];
    }
    const bend = from.bottom + (to.top - from.bottom) / 2;
    const path =
      from.x === to.x
        ? `M ${from.x} ${from.bottom} V ${to.top}`
        : `M ${from.x} ${from.bottom} V ${bend} H ${to.x} V ${to.top}`;
    return [
      {
        key,
        path,
        label:
          edge.label === undefined
            ? undefined
            : { text: edge.label, x: to.x, y: bend + (to.top - bend) / 2 },
      },
    ];
  });
}
