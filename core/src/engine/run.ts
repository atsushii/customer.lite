// SPDX-License-Identifier: AGPL-3.0-only
import { deriveId } from "../hash";
import type { CommandEnv, ProjectTx } from "../ports";
import { NO_MESSAGE_FACTS } from "../messages/facts";
import type { IneligibilityReason, MessageStatus } from "../messages/states";
import { insertMessage } from "../messages/transitions";
import type { CustomerRecord, MessageRecord, RunRecord, WorkflowRecord } from "../records";
import type { AttributePredicate, WorkflowDefinition, WorkflowStep } from "./definition";

export const CLAIM_WINDOW_MS = 10 * 60 * 1000;
export const SEND_LEASE_MS = 5 * 60 * 1000;
export const UNKNOWN_OUTCOME_WINDOW_MS = 72 * 60 * 60 * 1000;

/** A run's `state` or `state:reason` (docs/architecture.md glossary); messages use `messageOutcome`. */
function outcome(state: string, reason: string | null): string {
  return reason === null ? state : `${state}:${reason}`;
}

/**
 * Why a customer may not be emailed now, or null if they may. Checked when the
 * send step runs and again in `claimSend`, immediately before sending (ADR 0007).
 */
export async function ineligibilityReason(
  tx: ProjectTx,
  customer: CustomerRecord | null,
): Promise<IneligibilityReason | null> {
  if (customer === null) return "customer_missing";
  if (customer.email === null) return "no_address";
  if (customer.unsubscribedAt !== null) return "unsubscribed";
  if (await tx.suppressions.has(customer.email)) return "suppressed";
  return null;
}

/** A run of a stopped workflow, or of an earlier activation epoch, is treated as stopped (ADR 0017). */
export function isRunStopped(workflow: WorkflowRecord | null, run: RunRecord): boolean {
  return (
    workflow === null ||
    workflow.status !== "active" ||
    workflow.activationEpoch !== run.activationEpoch
  );
}

async function log(
  tx: ProjectTx,
  env: CommandEnv,
  run: RunRecord,
  stepId: string,
  result: string,
): Promise<void> {
  await tx.stepLogs.append({
    runId: run.id,
    stepId,
    outcome: result,
    messageId: null,
    at: env.clock.now(),
  });
}

/**
 * Ends a run at `stepId`, which it stores as the step the run ended at (ADR 0061) and logs the
 * outcome at. A run ended before any step (`stepId` null) keeps its step, and logs at the
 * `trigger` pseudo-step.
 */
export async function endRun(
  tx: ProjectTx,
  env: CommandEnv,
  run: RunRecord,
  status: "completed" | "exited" | "failed",
  reason: string | null,
  stepId: string | null,
): Promise<void> {
  const now = env.clock.now();
  const currentStepId = stepId ?? run.currentStepId;
  await tx.runs.put({ ...run, status, reason, currentStepId, wakeAt: null, updatedAt: now });
  await tx.entries.leave(run.id);
  await log(tx, env, run, stepId ?? "trigger", outcome(status, reason));
}

function customerAttribute(customer: CustomerRecord, attribute: string) {
  return Object.hasOwn(customer.attributes, attribute) ? customer.attributes[attribute] : undefined;
}

function conditionHolds(
  step: Pick<AttributePredicate, "operator" | "value">,
  value: unknown,
): boolean {
  switch (step.operator) {
    case "exists":
      return value !== undefined && value !== null;
    case "not_exists":
      return value === undefined || value === null;
    case "equals":
      return value === step.value;
    case "not_equals":
      return value !== step.value;
  }
}

async function createMessage(
  tx: ProjectTx,
  env: CommandEnv,
  run: RunRecord,
  step: Extract<WorkflowStep, { type: "send_email" }>,
): Promise<void> {
  const now = env.clock.now();
  const id = deriveId("msg", env.scope.projectId, run.id, step.id);
  const customer = await tx.customers.get(run.customerId);
  const blocked = await ineligibilityReason(tx, customer);
  const status: Extract<MessageStatus, { state: "queued" | "skipped" }> =
    blocked === null ? { state: "queued", reason: null } : { state: "skipped", reason: blocked };
  const message = {
    ...status,
    id,
    runId: run.id,
    workflowId: run.workflowId,
    workflowVersion: run.version,
    stepId: step.id,
    customerId: run.customerId,
    toAddress: customer?.email ?? null,
    fromAddress: step.from,
    subject: step.subject,
    body: step.body,
    attemptId: null,
    attemptCount: 0,
    unavailableAttemptCount: 0,
    trackedClicks: false,
    trackedOpens: false,
    firstAttemptedAt: null,
    attemptedAt: null,
    deadlineAt: blocked === null ? now + CLAIM_WINDOW_MS : null,
    notBefore: null,
    firstWaitingAt: null,
    provider: null,
    providerMessageId: null,
    providerReason: null,
    unsubscribeTokenHash: null,
    deliveryStatus: null,
    ...NO_MESSAGE_FACTS,
    wakeFailures: 0,
    quarantinedAt: null,
    createdAt: now,
    updatedAt: now,
  } satisfies MessageRecord;

  // One message per (run, step): replaying the step cannot queue a second send.
  if (!(await insertMessage(tx, env, message))) return;
  if (blocked === null) {
    await tx.outbox({
      v: 1,
      kind: "deliver",
      workspaceId: env.scope.workspaceId,
      projectId: env.scope.projectId,
      messageId: id,
    });
  }
}

/**
 * Advances a run from its current step until it waits or ends. Steps read the
 * current customer state through the transaction and perform no external I/O;
 * sends go through the outbox (ADR 0011).
 */
export async function advanceRun(
  tx: ProjectTx,
  env: CommandEnv,
  initial: RunRecord,
  { steps, graph }: WorkflowDefinition,
): Promise<void> {
  let run = initial;
  const now = env.clock.now();
  const byId = new Map(steps.map((step, index) => [step.id, index]));
  const transitions = new Map(Object.entries(graph?.transitions ?? {}));
  let nextId = run.currentStepId ?? (graph === undefined ? steps[0]?.id : graph.entryStepId);
  const visited = new Set<string>();

  while (nextId !== undefined) {
    const index = byId.get(nextId);
    // A run must never send twice by traversing a corrupted stored graph.
    if (index === undefined || visited.has(nextId)) {
      await endRun(tx, env, run, "failed", "step_missing", nextId);
      return;
    }
    const step = steps[index]!;
    visited.add(step.id);
    const transition = transitions.get(step.id);
    if (
      graph !== undefined &&
      step.type !== "exit" &&
      (transition === undefined || (step.type === "if_else") !== "yes" in transition)
    ) {
      await endRun(tx, env, run, "failed", "step_missing", step.id);
      return;
    }
    nextId =
      graph === undefined
        ? steps[index + 1]?.id
        : transition !== undefined && "next" in transition
          ? (transition.next ?? undefined)
          : undefined;

    switch (step.type) {
      case "delay": {
        const resuming = run.status === "waiting" && run.currentStepId === step.id;
        if (!resuming) {
          const wakeAt = now + step.seconds * 1000;
          run = { ...run, status: "waiting", currentStepId: step.id, wakeAt, updatedAt: now };
          await tx.runs.put(run);
          await tx.wakeAt(wakeAt);
          await log(tx, env, run, step.id, "waiting:delay");
          return;
        }
        if (run.wakeAt !== null && run.wakeAt > now) return;
        await log(tx, env, run, step.id, "completed");
        break;
      }
      case "condition": {
        const customer = await tx.customers.get(run.customerId);
        if (
          customer === null ||
          !conditionHolds(step, customerAttribute(customer, step.attribute))
        ) {
          await endRun(tx, env, run, "exited", "condition_not_met", step.id);
          return;
        }
        await log(tx, env, run, step.id, "completed:condition_met");
        break;
      }
      case "if_else": {
        if (transition === undefined || !("yes" in transition)) {
          await endRun(tx, env, run, "failed", "step_missing", step.id);
          return;
        }
        const customer = await tx.customers.get(run.customerId);
        const check = (predicate: AttributePredicate) => {
          if (customer === null) return false;
          const value = customerAttribute(customer, predicate.attribute);
          if ((value === undefined || value === null) && predicate.operator === "not_equals") {
            return false;
          }
          return conditionHolds(predicate, value);
        };
        const matches =
          step.match === "all" ? step.conditions.every(check) : step.conditions.some(check);
        nextId = (matches ? transition.yes : transition.no) ?? undefined;
        await log(tx, env, run, step.id, matches ? "completed:branch_yes" : "completed:branch_no");
        break;
      }
      case "send_email":
        await createMessage(tx, env, run, step);
        break;
      case "exit":
        await endRun(tx, env, run, "exited", "exit_step", step.id);
        return;
    }
    run = {
      ...run,
      status: "active",
      wakeAt: null,
      currentStepId: nextId ?? step.id,
      updatedAt: now,
    };
  }
  await endRun(tx, env, run, "completed", null, run.currentStepId);
}
