// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkflowGraph } from "./graph";

// Where each node of a workflow graph goes (ADR 0065): a tree from the trigger, top-down. Pure.

export interface Cell {
  column: number;
  row: number;
}

export interface Layout {
  /** Each node's cell, by key. */
  cells: Map<string, Cell>;
  rows: number;
  /** Each column, left to right: whether it holds ends only, so it can be narrow. */
  columns: { endsOnly: boolean }[];
}

/**
 * Places the tree of `graph` top-down: a node's row is its depth; its first way on stays in its
 * column, and each other way on moves right to the first column where the subtree it heads
 * overlaps nothing placed before it. An end that is not the first way on, such as a condition's
 * exit, sits level with its node, to its right. So the ends of a chain of conditions share one
 * column beside the chain instead of stepping further right each time.
 */
export function layout(graph: WorkflowGraph): Layout {
  const children = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const { from, to } of graph.edges) {
    children.set(from, [...(children.get(from) ?? []), to]);
    hasParent.add(to);
  }
  const root = graph.nodes.find((node) => !hasParent.has(node.key));
  const ends = new Set(graph.nodes.flatMap((node) => (node.kind === "end" ? [node.key] : [])));
  const cells = new Map<string, Cell>();
  if (root !== undefined) {
    for (const [key, cell] of subtree(root.key, children, ends)) cells.set(key, cell);
  }
  const rows = Math.max(0, ...[...cells.values()].map((cell) => cell.row + 1));
  const width = Math.max(0, ...[...cells.values()].map((cell) => cell.column + 1));
  const kinds = new Map(graph.nodes.map((node) => [node.key, node.kind]));
  const columns = Array.from({ length: width }, (_, column) => ({
    endsOnly: [...cells].every(([key, cell]) => cell.column !== column || kinds.get(key) === "end"),
  }));
  return { cells, rows, columns };
}

/** The cells of the subtree under `key`, with `key` at row 0 and column 0. */
function subtree(
  key: string,
  children: ReadonlyMap<string, readonly string[]>,
  ends: ReadonlySet<string>,
): Map<string, Cell> {
  const placed = new Map<string, Cell>([[key, { column: 0, row: 0 }]]);
  const taken = new Set(["0,0"]);
  let column = 0;
  (children.get(key) ?? []).forEach((child, index) => {
    const cells = subtree(child, children, ends);
    // The first way on stays in the column; each other starts right of the one before it, and
    // an end among them stays on this row.
    const down = index > 0 && ends.has(child) ? 0 : 1;
    let shift = index === 0 ? 0 : column + 1;
    while (
      [...cells.values()].some((cell) => taken.has(`${cell.row + down},${cell.column + shift}`))
    ) {
      shift += 1;
    }
    column = shift;
    for (const [inner, cell] of cells) {
      const moved = { column: cell.column + shift, row: cell.row + down };
      placed.set(inner, moved);
      taken.add(`${moved.row},${moved.column}`);
    }
  });
  return placed;
}
