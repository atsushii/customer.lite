// SPDX-License-Identifier: AGPL-3.0-only
import { stepId, stepKeys, TRIGGER_KEY, type FlowDefinition, type RawObject } from "../definition";
import type { StepNode } from "../nodes/contract";
import { outgoing, readDefinitionGraph, type DefinitionGraph } from "./definition-graph";

// A workflow definition as a graph of nodes and edges (ADR 0065): the trigger, each step, and
// the ends of the run, with the ways the engine goes from one to the next. Pure: it knows node
// types only through the contract, and stores nothing; the definition is the only source.

/** The key of the end a run reaches when it passes the last step. */
export const COMPLETES_KEY = "end:completes";

export type GraphNode =
  | { kind: "trigger"; key: string }
  /** `reached` is false for a step after an exit, which no run reaches. */
  | { kind: "step"; key: string; index: number; reached: boolean }
  /** Where a run ends: it completes, or it exits at a split. */
  | { kind: "end"; key: string; end: "completes" | "exits" };

export interface GraphEdge {
  from: string;
  to: string;
  /** What taking this way means, at a split: "Met". */
  label?: string;
  /**
   * Whether a run goes this way. The line from an exit to the step after it is not one, but
   * keeps that step in its place in the layout.
   */
  drawn: boolean;
}

export interface WorkflowGraph {
  /** This layout has explicit branching, so narrow canvases scroll between columns. */
  branched?: boolean;
  /** In run order: the trigger, each step, then the ends; a split's end after its step. */
  nodes: GraphNode[];
  /** Each node has one edge into it at most: the graph is a tree from the trigger. */
  edges: GraphEdge[];
}

/**
 * A step's node type by its `type`, or undefined for a type the dashboard does not know. By its
 * type, not by whether its fields can be read: an exit ends a run however it is written.
 */
export type NodeTypeOf = (step: RawObject) => StepNode<RawObject> | undefined;

/** The key of the end where a run exits at the split of the step with this key. */
export function exitKey(stepKey: string): string {
  return `end:exits:${stepKey}`;
}

/**
 * The graph of a definition: the trigger, then each step in order, each going on to the next,
 * and the run's completion after the last. A step whose node type has a split goes on by its
 * `continues` way and also ends by its `ends` way. A step that ends the run goes on to nothing,
 * so later steps are not reached. A step of a type the dashboard does not know goes on, as the
 * engine runs every step but an exit in order.
 */
export function toGraph(definition: FlowDefinition, nodeOf: NodeTypeOf): WorkflowGraph {
  const explicit = readDefinitionGraph(definition);
  if (explicit) return explicitGraph(explicit, definition.steps, nodeOf);
  const { steps } = definition;
  const keys = stepKeys(steps);
  const nodes: GraphNode[] = [{ kind: "trigger", key: TRIGGER_KEY }];
  const ends: GraphNode[] = [];
  const edges: GraphEdge[] = [edge(TRIGGER_KEY, keys[0] ?? COMPLETES_KEY, undefined, true)];
  let reached = true;
  steps.forEach((step, index) => {
    const key = keys[index]!;
    const next = keys[index + 1] ?? COMPLETES_KEY;
    const last = index === steps.length - 1;
    nodes.push({ kind: "step", key, index, reached });
    const node = reached ? nodeOf(step) : undefined;
    if (!reached || node?.endsRun === true) {
      // No run goes on from here; a later step stays below it in the layout.
      reached = false;
      if (!last) edges.push(edge(key, next, undefined, false));
      return;
    }
    const split = node?.split;
    edges.push(edge(key, next, split?.continues.label, true));
    if (split !== undefined) {
      ends.push({ kind: "end", key: exitKey(key), end: "exits" });
      edges.push(edge(key, exitKey(key), split.ends.label, true));
    }
  });
  if (reached) ends.push({ kind: "end", key: COMPLETES_KEY, end: "completes" });
  return { nodes: [...nodes, ...ends], edges };
}

function explicitGraph(
  definition: DefinitionGraph,
  steps: readonly RawObject[],
  nodeOf: NodeTypeOf,
): WorkflowGraph {
  const keys = stepKeys(steps);
  const byId = new Map(steps.map((step, index) => [stepId(step), index]));
  const nodes: GraphNode[] = [{ kind: "trigger", key: TRIGGER_KEY }];
  const edges: GraphEdge[] = [];

  const visit = (from: string, id: string | null, branch?: string) => {
    if (id === null) {
      const key = `end:completes:${from}:${branch ?? "next"}`;
      nodes.push({ kind: "end", key, end: "completes" });
      edges.push(edge(from, key, branch, true));
      return;
    }
    const index = byId.get(id)!;
    const key = keys[index]!;
    nodes.push({ kind: "step", key, index, reached: true });
    edges.push(edge(from, key, branch, true));
    const transition = outgoing(definition, id);
    if (transition === undefined) return;
    if ("yes" in transition) {
      visit(key, transition.yes, "Yes");
      visit(key, transition.no, "No");
      return;
    }
    const split = nodeOf(steps[index]!)?.split;
    visit(key, transition.next, split?.continues.label);
    if (split) {
      const end = exitKey(key);
      nodes.push({ kind: "end", key: end, end: "exits" });
      edges.push(edge(key, end, split.ends.label, true));
    }
  };
  visit(TRIGGER_KEY, definition.entryStepId);
  return {
    nodes,
    edges,
    branched: Object.values(definition.transitions).some((item) => "yes" in item),
  };
}

function edge(from: string, to: string, label: string | undefined, drawn: boolean): GraphEdge {
  return label === undefined ? { from, to, drawn } : { from, to, label, drawn };
}
