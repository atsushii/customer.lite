// SPDX-License-Identifier: AGPL-3.0-only
import type { ActionInput, ErrorBody } from "@customer-lite/api-client";

// A workflow definition as the dashboard reads and edits it. The step types and
// their fields are core/src/engine/definition.ts's, through the API client's
// `workflows.upsert` input. A definition read from the server may hold a step
// type or a field this dashboard does not know yet: it is shown raw and passed
// on unchanged, never dropped.

export type WorkflowDefinition = ActionInput<"workflows.upsert">["definition"];
export type KnownStep = WorkflowDefinition["steps"][number];
export type StepType = KnownStep["type"];
export type StepOf<T extends StepType> = Extract<KnownStep, { type: T }>;
export type EventTrigger = Extract<WorkflowDefinition["trigger"], { type: "event" }>;
export type OnceTrigger = Extract<WorkflowDefinition["trigger"], { type: "once" }>;

export function asOnceTrigger(trigger: RawObject): OnceTrigger | null {
  if (
    !isObject(trigger) ||
    trigger.type !== "once" ||
    typeof trigger.at !== "string" ||
    typeof trigger.timezone !== "string" ||
    !isObject(trigger.recipients)
  )
    return null;
  const r = trigger.recipients;
  return typeof r.inAudience === "string" ||
    typeof r.customerCount === "number" ||
    (Array.isArray(r.customers) && r.customers.every((id) => typeof id === "string"))
    ? (trigger as OnceTrigger)
    : null;
}

export function audienceWords(recipients: OnceTrigger["recipients"]): string {
  if ("inAudience" in recipients) return recipients.inAudience || "Choose an audience";
  const count =
    "customerCount" in recipients ? recipients.customerCount : recipients.customers.length;
  return `${count} selected customer${count === 1 ? "" : "s"}`;
}

/** A trigger, step, or definition as read: any fields, known or not. */
export type RawObject = { readonly [field: string]: unknown };

export interface FlowDefinition {
  readonly trigger: RawObject;
  readonly steps: readonly RawObject[];
  readonly [field: string]: unknown;
}

/** A `validation_error` issue as the API reports it: a dotted path, such as `definition.steps.2.subject`. */
export type Issue = NonNullable<ErrorBody["error"]["issues"]>[number];

export type Mode = "view" | "edit";

/** The props every step component takes. `issues` paths are relative to the step, such as `subject`. */
export interface StepProps<S> {
  step: S;
  mode: Mode;
  onChange?: (step: S) => void;
  issues?: readonly Issue[];
  /**
   * View mode: the live version's step this one is compared with, of the same type, so the
   * live value shows under each value that differs from it.
   */
  live?: Live<S> | undefined;
}

/** A trigger or step of the live version, and that version's number. */
export interface Live<S> {
  version: number;
  step: S;
}

/** core/src/engine/definition.ts: `steps` has at most 50 items. */
export const MAX_STEPS = 50;

/**
 * The format of a workflow ID and of a step ID, as the server checks it
 * (core/src/actions/registry.ts and core/src/engine/definition.ts).
 */
export const ID_FORMAT = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Whether two values, such as two definitions or two steps, are the same as JSON: field for
 * field in the same order, and step for step.
 */
export function sameDefinition(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** How a step differs from the definition it is compared with. */
export type StepChange = "new" | "edited";

/**
 * The step of `base`, the definition `step` is compared with, that `step` is: the one with its ID
 * (or, for a step without one, one without an ID), the same field for field if one is, else the
 * first. Undefined when `base` has no step with its ID. Positions are not compared.
 */
export function baseStepOf(base: readonly RawObject[], step: RawObject): RawObject | undefined {
  const id = stepId(step);
  const withId = base.filter((other) => stepId(other) === id);
  return withId.find((other) => other === step || sameDefinition(other, step)) ?? withId[0];
}

/** Whether `trigger` differs from the trigger of `base`, field for field. */
export function triggerChanged(base: FlowDefinition, trigger: RawObject): boolean {
  return !sameDefinition(base.trigger, trigger);
}

/**
 * How each of `steps` differs from the steps of `base`: "new" when `base` has no step with its
 * ID, "edited" when its step there (`baseStepOf`) is not the same field for field, and null
 * when it is. A step that only moved has no change.
 */
export function stepChanges(
  base: readonly RawObject[],
  steps: readonly RawObject[],
): (StepChange | null)[] {
  return steps.map((step) => {
    const other = baseStepOf(base, step);
    if (other === undefined) return "new";
    return other === step || sameDefinition(other, step) ? null : "edited";
  });
}

/** Whether a value read from a definition is a plain object; data from elsewhere may not be. */
export function isObject(value: unknown): value is RawObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `type` of a step or trigger as read, for showing; it may be missing or not text. */
export function typeName(value: RawObject): string {
  return isObject(value) && typeof value.type === "string" ? value.type : "(none)";
}

/** A step's ID, if it has a string one. */
export function stepId(step: unknown): string | undefined {
  return isObject(step) && typeof step.id === "string" ? step.id : undefined;
}

/** Whether a value is text, a number or true or false, as a condition's value is. */
export function isScalar(value: unknown): boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

export function asEventTrigger(trigger: RawObject): EventTrigger | null {
  return isObject(trigger) && trigger.type === "event" && typeof trigger.event === "string"
    ? (trigger as EventTrigger)
    : null;
}

/** The fields of `value` outside `known`, or null when there are none. */
export function otherFields(value: RawObject, known: readonly string[]): RawObject | null {
  if (!isObject(value)) return null;
  const entries = Object.entries(value).filter(([field]) => !known.includes(field));
  return entries.length === 0 ? null : Object.fromEntries(entries);
}

function isUnder(issue: Issue, prefix: string): boolean {
  return issue.path === prefix || issue.path.startsWith(`${prefix}.`);
}

function relativeTo(issue: Issue, prefix: string): Issue {
  return { ...issue, path: issue.path.slice(prefix.length + 1) };
}

const TRIGGER_PATH = "definition.trigger";

/** The issues about `field` itself or anything inside it. */
export function issuesOf(issues: readonly Issue[] | undefined, field: string): Issue[] {
  return (issues ?? []).filter((issue) => isUnder(issue, field));
}

/** The issues that name none of `fields`: about the whole step, or a field without a control. */
export function issuesOutside(issues: readonly Issue[], fields: readonly string[]): Issue[] {
  return issues.filter((issue) => !fields.includes(issue.path.split(".")[0]!));
}

const STEP_ISSUE = /^definition\.steps\.(\d+)(\..*)?$/;

/** The position of the step an issue is about, or null when it is not about one step. */
export function issueStepIndex(issue: Issue): number | null {
  const match = STEP_ISSUE.exec(issue.path);
  return match === null ? null : Number(match[1]);
}

/** The key of the trigger's node, in every view; a step's is its key from `stepKeys`. */
export const TRIGGER_KEY = "trigger";

/** React keys of steps: the step's ID while it is a unique string, its position otherwise. */
export function stepKeys(steps: readonly RawObject[]): string[] {
  const ids = steps.map(stepId);
  const counts = new Map<unknown, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return ids.map((id, index) =>
    typeof id === "string" && counts.get(id) === 1 ? `id:${id}` : `at:${index}`,
  );
}

/**
 * The key of the step with the ID `id`, among `keys` from `stepKeys`, or null when no step has
 * it or two steps share it (their keys are by position).
 */
export function stepKeyOfId(keys: readonly string[], id: string): string | null {
  const key = `id:${id}`;
  return keys.includes(key) ? key : null;
}

/** The issues of a refused save, with the definition that was sent, whose positions they name. */
export interface SaveIssues {
  definition: FlowDefinition;
  issues: readonly Issue[];
}

/**
 * The definition issues of a refused save by where the flow shows them, now that the form
 * holds `steps`: on the trigger's node, on each step's node (with paths relative to it, so
 * `definition.steps.2.subject` becomes `subject` and `definition.steps.2` itself ""), and the
 * rest, above the chain, as they are. Each issue is in one place at most. An issue follows its
 * step through moves made since the save was sent, and is dropped with a step removed since.
 * A step sent without a unique ID is found by identity, so its issues are dropped once it is
 * edited. An issue naming a position the sent definition did not have stays above the chain.
 */
export function issuesByNode(
  save: SaveIssues | undefined,
  steps: readonly RawObject[],
): { trigger: Issue[]; steps: Issue[][]; rest: Issue[] } {
  const trigger: Issue[] = [];
  const byStep: Issue[][] = steps.map(() => []);
  const rest: Issue[] = [];
  const sentSteps = save?.definition.steps ?? [];
  const sentKeys = stepKeys(sentSteps);
  const keys = stepKeys(steps);
  for (const issue of (save?.issues ?? []).filter(isDefinitionIssue)) {
    const sent = issueStepIndex(issue);
    if (sent !== null && sent < sentSteps.length) {
      const key = sentKeys[sent]!;
      const index = key.startsWith("at:") ? steps.indexOf(sentSteps[sent]!) : keys.indexOf(key);
      if (index >= 0) byStep[index]!.push(relativeTo(issue, `definition.steps.${sent}`));
    } else if (isUnder(issue, TRIGGER_PATH)) {
      trigger.push(relativeTo(issue, TRIGGER_PATH));
    } else {
      rest.push(issue);
    }
  }
  return { trigger, steps: byStep, rest };
}

/** Whether `WorkflowFlow` shows this issue; a page shows the others, such as `name`, itself. */
export function isDefinitionIssue(issue: Issue): boolean {
  return issue.path === "definition" || issue.path.startsWith("definition.");
}
