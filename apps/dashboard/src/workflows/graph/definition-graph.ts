// SPDX-License-Identifier: AGPL-3.0-only
import {
  ID_FORMAT,
  isObject,
  sameDefinition,
  stepId,
  type FlowDefinition,
  type RawObject,
  type WorkflowDefinition,
} from "../definition";

export type DefinitionGraph = NonNullable<WorkflowDefinition["graph"]>;
type Transition = DefinitionGraph["transitions"][string];
type Branch = "yes" | "no";
export type InsertionPoint =
  { stepId: null; branch: "next" } | { stepId: string; branch: "next" | Branch };
export const TRIGGER_POINT = { stepId: null, branch: "next" } as const;

function isTarget(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && ID_FORMAT.test(value));
}

function transitionOf(value: unknown): Transition | null {
  if (!isObject(value)) return null;
  const fields = Object.keys(value);
  if (fields.length === 1 && Object.hasOwn(value, "next") && isTarget(value.next)) {
    return { next: value.next };
  }
  return fields.length === 2 &&
    Object.hasOwn(value, "yes") &&
    isTarget(value.yes) &&
    Object.hasOwn(value, "no") &&
    isTarget(value.no)
    ? { yes: value.yes, no: value.no }
    : null;
}

function stepIds(steps: readonly RawObject[]): string[] | null {
  const ids = steps.map(stepId);
  return ids.every((id): id is string => id !== undefined && ID_FORMAT.test(id)) &&
    new Set(ids).size === steps.length
    ? ids
    : null;
}

/** Treat unknown formats as opaque, so editing never silently rewrites their topology. */
export function readDefinitionGraph(definition: FlowDefinition): DefinitionGraph | null {
  const graph = definition.graph;
  const ids = stepIds(definition.steps);
  if (
    !ids ||
    !isObject(graph) ||
    graph.version !== 1 ||
    typeof graph.entryStepId !== "string" ||
    !isObject(graph.transitions) ||
    Object.keys(graph).length !== 3
  )
    return null;

  const transitions = new Map<string, Transition>();
  for (const [id, raw] of Object.entries(graph.transitions)) {
    const transition = transitionOf(raw);
    if (transition === null) return null;
    transitions.set(id, transition);
  }
  const byId = new Map(definition.steps.map((step, index) => [ids[index]!, step]));
  for (const id of transitions.keys()) if (!byId.has(id)) return null;
  for (const [id, step] of byId) {
    const transition = transitions.get(id);
    if (step.type === "exit") {
      if (transition) return null;
    } else if (!transition || (step.type === "if_else") !== "yes" in transition) return null;
  }
  const seen = new Set<string>();
  const pending = [graph.entryStepId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (!byId.has(id) || seen.has(id)) return null;
    seen.add(id);
    const transition = transitions.get(id);
    if (transition) {
      for (const target of Object.values(transition)) {
        if (target !== null) pending.push(target);
      }
    }
  }
  if (seen.size !== byId.size) return null;
  return {
    version: 1,
    entryStepId: graph.entryStepId,
    transitions: Object.fromEntries(transitions),
  };
}

/** The legacy chain can acquire a branch only if it can retain all its existing steps. */
export function linearDefinitionGraph(steps: readonly RawObject[]): DefinitionGraph | null {
  const ids = stepIds(steps);
  if (
    !ids?.length ||
    steps.some(
      (step, index) =>
        step.type === "if_else" || (step.type === "exit" && index !== steps.length - 1),
    )
  )
    return null;
  return {
    version: 1,
    entryStepId: ids[0]!,
    transitions: Object.fromEntries(
      steps.flatMap((step, index) =>
        step.type === "exit" ? [] : [[ids[index]!, { next: ids[index + 1] ?? null }]],
      ),
    ),
  };
}

export function outgoing(graph: DefinitionGraph, id: string): Transition | undefined {
  return Object.hasOwn(graph.transitions, id) ? graph.transitions[id] : undefined;
}

export function insertionPoints(graph: DefinitionGraph, id: string): InsertionPoint[] {
  const transition = outgoing(graph, id);
  if (!transition) return [];
  return "next" in transition
    ? [{ stepId: id, branch: "next" }]
    : [
        { stepId: id, branch: "yes" },
        { stepId: id, branch: "no" },
      ];
}

export function insertionTarget(graph: DefinitionGraph, point: InsertionPoint): string | null {
  if (point.stepId === null) return graph.entryStepId;
  const transition = outgoing(graph, point.stepId);
  if (transition === undefined) throw new Error("Missing transition");
  if (point.branch === "next" && "next" in transition) return transition.next;
  if (point.branch !== "next" && "yes" in transition) return transition[point.branch];
  throw new Error("Unknown transition");
}

function withTarget(
  graph: DefinitionGraph,
  point: InsertionPoint,
  target: string | null,
): DefinitionGraph {
  if (point.stepId === null) {
    if (target === null) throw new Error("Missing workflow entry");
    return { ...graph, entryStepId: target };
  }
  const transition = outgoing(graph, point.stepId);
  let updated: Transition;
  if (point.branch === "next" && transition && "next" in transition) {
    updated = { next: target };
  } else if (point.branch !== "next" && transition && "yes" in transition) {
    updated = { ...transition, [point.branch]: target };
  } else {
    throw new Error("Unknown transition");
  }
  return { ...graph, transitions: { ...graph.transitions, [point.stepId]: updated } };
}

export function insertGraphStep(
  graph: DefinitionGraph,
  point: InsertionPoint,
  id: string,
  type: string,
  continuation: Branch,
): DefinitionGraph {
  const target = insertionTarget(graph, point);
  const next = withTarget(graph, point, id);
  if (type === "exit") return next;
  const transition =
    type === "if_else"
      ? { yes: continuation === "yes" ? target : null, no: continuation === "no" ? target : null }
      : { next: target };
  return { ...next, transitions: { ...next.transitions, [id]: transition } };
}

/** A fork with two populated paths cannot be removed without discarding one path. */
export function removeGraphStep(graph: DefinitionGraph, id: string): DefinitionGraph | null {
  const transition = outgoing(graph, id);
  const targets = transition ? Object.values(transition).filter((target) => target !== null) : [];
  if (targets.length > 1) return null;
  const target = targets[0] ?? null;
  const parent =
    graph.entryStepId === id
      ? TRIGGER_POINT
      : Object.keys(graph.transitions)
          .flatMap((from) => insertionPoints(graph, from))
          .find((point) => insertionTarget(graph, point) === id);
  if (parent === undefined || (parent.stepId === null && target === null)) return null;
  const next = withTarget(graph, parent, target);
  const transitions = { ...next.transitions };
  delete transitions[id];
  return { ...next, transitions };
}

/** Graph key order is immaterial when comparing a draft with a saved version. */
export function workflowPathsChanged(before: FlowDefinition, after: FlowDefinition): boolean {
  const oldGraph = readDefinitionGraph(before);
  const newGraph = readDefinitionGraph(after);
  if (!oldGraph || !newGraph) return !sameDefinition(before.graph, after.graph);
  if (oldGraph.entryStepId !== newGraph.entryStepId) return true;
  const keys = new Set([
    ...Object.keys(oldGraph.transitions),
    ...Object.keys(newGraph.transitions),
  ]);
  return [...keys].some((id) => !sameDefinition(outgoing(oldGraph, id), outgoing(newGraph, id)));
}

export function branchPaths(
  graph: DefinitionGraph,
  id: string,
  steps: readonly RawObject[],
): string | undefined {
  const transition = outgoing(graph, id);
  if (!transition || !("yes" in transition)) return undefined;
  const destination = (target: string | null) =>
    target === null
      ? "the run completes"
      : `step ${steps.findIndex((step) => stepId(step) === target) + 1}`;
  return `Yes: ${destination(transition.yes)}. No: ${destination(transition.no)}.`;
}
