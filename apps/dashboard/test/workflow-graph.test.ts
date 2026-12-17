// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { FlowDefinition, RawObject } from "../src/workflows/definition";
import { layout } from "../src/workflows/graph/layout";
import { toGraph, type WorkflowGraph } from "../src/workflows/graph/graph";
import { anyStepNode } from "../src/workflows/nodes/contract";
import { readStep, WORKFLOW_NODES, type WorkflowNodes } from "../src/workflows/nodes/registry";
import { sendWebhookNode } from "./fixtures/send-webhook-node";

const nodeOf = (step: RawObject) => readStep(step)?.node;

const send = (id: string) => ({
  id,
  type: "send_email",
  from: "a@b.example",
  subject: "Hi",
  body: "B",
});
const wait = (id: string) => ({ id, type: "delay", seconds: 3600 });
const check = (id: string) => ({ id, type: "condition", attribute: "plan", operator: "exists" });
const exit = (id: string) => ({ id, type: "exit" });

function definition(...steps: RawObject[]): FlowDefinition {
  return { trigger: { type: "event", event: "signup" }, steps };
}

/** The drawn edges as "from > to (label)". */
function drawn(graph: WorkflowGraph): string[] {
  return graph.edges
    .filter((edge) => edge.drawn)
    .map(
      (edge) => `${edge.from} > ${edge.to}${edge.label === undefined ? "" : ` (${edge.label})`}`,
    );
}

describe("toGraph", () => {
  it("draws a chain from the trigger through each step to the run's completion", () => {
    const graph = toGraph(definition(send("welcome"), wait("wait")), nodeOf);
    expect(graph.nodes.map((node) => node.key)).toEqual([
      "trigger",
      "id:welcome",
      "id:wait",
      "end:completes",
    ]);
    expect(drawn(graph)).toEqual([
      "trigger > id:welcome",
      "id:welcome > id:wait",
      "id:wait > end:completes",
    ]);
  });

  it("forks at a condition: met goes on to the next step, not met to an end", () => {
    const graph = toGraph(definition(check("pro"), send("tips")), nodeOf);
    expect(drawn(graph)).toEqual([
      "trigger > id:pro",
      "id:pro > id:tips (Met)",
      "id:pro > end:exits:id:pro (Not met)",
      "id:tips > end:completes",
    ]);
    expect(graph.nodes.find((node) => node.key === "end:exits:id:pro")).toMatchObject({
      kind: "end",
      end: "exits",
    });
  });

  it("forks at a last condition into the run's completion and an end", () => {
    expect(drawn(toGraph(definition(check("pro")), nodeOf))).toEqual([
      "trigger > id:pro",
      "id:pro > end:completes (Met)",
      "id:pro > end:exits:id:pro (Not met)",
    ]);
  });

  it("ends the run at an exit step: no line on, and later steps are never reached", () => {
    const graph = toGraph(definition(send("a"), exit("stop"), send("b")), nodeOf);
    expect(drawn(graph)).toEqual(["trigger > id:a", "id:a > id:stop"]);
    // Laid out below the exit, but never drawn as a way on.
    expect(graph.edges).toContainEqual({ from: "id:stop", to: "id:b", drawn: false });
    const reached = graph.nodes.flatMap((node) =>
      node.kind === "step" ? [[node.key, node.reached]] : [],
    );
    expect(reached).toEqual([
      ["id:a", true],
      ["id:stop", true],
      ["id:b", false],
    ]);
    expect(graph.nodes.some((node) => node.key === "end:completes")).toBe(false);
  });

  it("goes on past a step it cannot read, as the engine would run it", () => {
    const graph = toGraph(definition({ id: "x", type: "send_sms" }, send("a")), nodeOf);
    expect(drawn(graph)).toEqual(["trigger > id:x", "id:x > id:a", "id:a > end:completes"]);
  });

  it("keys steps without a unique ID by position", () => {
    const graph = toGraph(definition(send("a"), send("a")), nodeOf);
    expect(graph.nodes.map((node) => node.key)).toEqual([
      "trigger",
      "at:0",
      "at:1",
      "end:completes",
    ]);
  });

  it("draws a new step type's split from its node module alone", () => {
    const branching = {
      ...sendWebhookNode,
      split: {
        continues: { label: "2xx", words: "2xx: the run continues" },
        ends: { label: "Error", words: "Error: the run exits" },
      },
    };
    const nodes: WorkflowNodes["steps"] = {
      ...WORKFLOW_NODES.steps,
      send_webhook: anyStepNode(branching),
    };
    const graph = toGraph(
      definition({ id: "hook", type: "send_webhook", url: "https://x.example" }),
      (step) => (typeof step.type === "string" ? nodes[step.type] : undefined),
    );
    expect(drawn(graph)).toEqual([
      "trigger > id:hook",
      "id:hook > end:completes (2xx)",
      "id:hook > end:exits:id:hook (Error)",
    ]);
  });
});

/** The layout as rows of "key@column", top to bottom. */
function grid(graph: WorkflowGraph): string[][] {
  const placed = layout(graph);
  const rows: string[][] = Array.from({ length: placed.rows }, () => []);
  for (const node of graph.nodes) {
    const cell = placed.cells.get(node.key)!;
    rows[cell.row]!.push(`${node.key}@${cell.column}`);
  }
  return rows;
}

describe("layout", () => {
  it("puts a chain in one column, a row each", () => {
    const graph = toGraph(definition(send("a"), wait("w")), nodeOf);
    expect(grid(graph)).toEqual([["trigger@0"], ["id:a@0"], ["id:w@0"], ["end:completes@0"]]);
    expect(layout(graph).columns).toEqual([{ endsOnly: false }]);
  });

  it("puts a condition's exit level with it, to its right", () => {
    const graph = toGraph(definition(check("pro"), send("tips")), nodeOf);
    expect(grid(graph)).toEqual([
      ["trigger@0"],
      ["id:pro@0", "end:exits:id:pro@1"],
      ["id:tips@0"],
      ["end:completes@0"],
    ]);
    expect(layout(graph).columns).toEqual([{ endsOnly: false }, { endsOnly: true }]);
  });

  it("keeps the ends of a chain of conditions in one column, not a staircase", () => {
    const graph = toGraph(definition(check("a"), check("b"), check("c")), nodeOf);
    const placed = layout(graph);
    expect(
      ["end:exits:id:a", "end:exits:id:b", "end:exits:id:c"].map(
        (key) => placed.cells.get(key)?.column,
      ),
    ).toEqual([1, 1, 1]);
    expect(placed.columns).toHaveLength(2);
  });

  it("moves a branch right until it overlaps nothing placed", () => {
    // A tree by hand: the trigger forks into two chains of two steps each.
    const graph: WorkflowGraph = {
      nodes: [
        { kind: "trigger", key: "t" },
        { kind: "step", key: "a", index: 0, reached: true },
        { kind: "step", key: "a2", index: 1, reached: true },
        { kind: "step", key: "b", index: 2, reached: true },
        { kind: "step", key: "b2", index: 3, reached: true },
      ],
      edges: [
        { from: "t", to: "a", drawn: true },
        { from: "a", to: "a2", drawn: true },
        { from: "t", to: "b", drawn: true },
        { from: "b", to: "b2", drawn: true },
      ],
    };
    expect(grid(graph)).toEqual([["t@0"], ["a@0", "b@1"], ["a2@0", "b2@1"]]);
  });
});
