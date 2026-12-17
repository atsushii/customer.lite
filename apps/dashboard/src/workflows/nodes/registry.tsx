// SPDX-License-Identifier: AGPL-3.0-only
import {
  isObject,
  stepId,
  type KnownStep,
  type RawObject,
  type StepOf,
  type StepType,
} from "../definition";
import { conditionNode } from "./condition";
import { anyStepNode, type StepNode, type TriggerNode, type UnknownNode } from "./contract";
import { delayNode } from "./delay";
import { exitNode } from "./exit";
import { ifElseNode } from "./if-else";
import { sendEmailNode } from "./send-email";
import { triggerNode } from "./trigger";
import { unknownNode } from "./unknown";

// The one list of a workflow's node types (ADR 0065): the only file that imports each
// `nodes/<type>/` module. It has a node type for every step type of the API client's
// `workflows.upsert` input, which is generated from core's `workflowStepSchema`, so a step
// type added in core fails to compile here until its module is registered. The order is the
// order a step type is offered in. The few parts of a node type that a view outside the
// registry needs by name, such as a send step's panel on the go-live panel, are exported here,
// so views still import no node module.

export { ConditionCheck, ConditionStep, needsValue } from "./condition";
export { DelayStep } from "./delay";
export { ExitStep } from "./exit";
export { SendEmailStep } from "./send-email";

/** The node types of a workflow: the trigger, each step type, and the fallback for others. */
export interface WorkflowNodes {
  readonly trigger: TriggerNode;
  readonly steps: { readonly [type: string]: StepNode<RawObject> };
  readonly unknown: UnknownNode;
}

/** Every step type of the API, with its node type. */
export const STEP_NODES: { readonly [T in StepType]: StepNode<StepOf<T>> } = {
  send_email: sendEmailNode,
  delay: delayNode,
  condition: conditionNode,
  if_else: ifElseNode,
  exit: exitNode,
};

function registered<T extends StepType>(type: T): [T, StepNode<RawObject>] {
  return [type, anyStepNode(STEP_NODES[type])];
}

/** The node types the dashboard draws a workflow with. */
export const WORKFLOW_NODES: WorkflowNodes = {
  trigger: triggerNode,
  steps: Object.fromEntries((Object.keys(STEP_NODES) as StepType[]).map(registered)),
  unknown: unknownNode,
};

/** The node type of a step's `type`, or undefined for a type `nodes` does not have. */
export function nodeOfType(
  type: unknown,
  nodes: WorkflowNodes = WORKFLOW_NODES,
): StepNode<RawObject> | undefined {
  return typeof type === "string" && Object.hasOwn(nodes.steps, type)
    ? nodes.steps[type]
    : undefined;
}

/** A step read by its node type, or null for a step to show raw. */
export interface ReadStep {
  node: StepNode<RawObject>;
  step: RawObject;
}

/** The step and its node type, if the type is one of `nodes` and the step has its fields. */
export function readStep(step: RawObject, nodes: WorkflowNodes = WORKFLOW_NODES): ReadStep | null {
  if (!isObject(step) || typeof step.id !== "string") return null;
  const node = nodeOfType(step.type, nodes);
  const read = node?.read(step) ?? null;
  return node === undefined || read === null ? null : { node, step: read };
}

/** The step as a known step type with the fields that type needs, or null to show it raw. */
export function asKnownStep(step: RawObject): KnownStep | null {
  return (readStep(step)?.step as KnownStep | undefined) ?? null;
}

/** The label of a step's type when the type is known, for a step that is shown raw. */
export function knownLabel(
  step: RawObject,
  nodes: WorkflowNodes = WORKFLOW_NODES,
): string | undefined {
  return nodeOfType(isObject(step) ? step.type : undefined, nodes)?.label;
}

/** A step's type as its node names it: "Send email", or "Unknown step". */
export function stepTypeLabel(step: RawObject, nodes: WorkflowNodes = WORKFLOW_NODES): string {
  return knownLabel(step, nodes) ?? "Unknown step";
}

/** A step as one item of a list, in words only: "a wait of 3 days". */
export function stepInWords(step: RawObject, nodes: WorkflowNodes = WORKFLOW_NODES): string {
  const read = readStep(step, nodes);
  if (read !== null) return read.node.inWords(read.step);
  return (
    nodeOfType(isObject(step) ? step.type : undefined, nodes)?.unreadableInWords ??
    "a step this dashboard cannot read"
  );
}

/**
 * A new step of `type` with an ID used neither in `steps` nor in `reserved` (such as the IDs of
 * steps removed in this edit or of the live version's), for example `send-email-2`. Steps are
 * matched by ID wherever two versions are compared, so a new step that took such an ID would
 * read as that step changed rather than as new.
 */
export function newStep<T extends StepType>(
  type: T,
  steps: readonly RawObject[],
  reserved: Iterable<unknown> = [],
): StepOf<T> {
  const taken = new Set([...steps.map(stepId), ...reserved]);
  const prefix = type.replaceAll("_", "-");
  let n = 1;
  while (taken.has(`${prefix}-${n}`)) n += 1;
  return (STEP_NODES[type] as StepNode<StepOf<T>>).create(`${prefix}-${n}`);
}
