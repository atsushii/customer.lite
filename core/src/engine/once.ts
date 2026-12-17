// SPDX-License-Identifier: AGPL-3.0-only
import { selectAudiencePage } from "../audiences/selection";
import { deriveId } from "../hash";
import type { CommandEnv, ProjectTx } from "../ports";
import type { OnceOccurrence, RunRecord, WorkflowRecord, WorkflowVersionRecord } from "../records";
import { transitionMessage } from "../messages/transitions";
import { advanceRun, endRun } from "./run";
import { onceInstant } from "./once-time";

const SCAN_SIZE = 100;
const SEND_BATCH = 10;
const CLEANUP_CHUNKS = 8;
const CATCH_UP_MS = 6 * 60 * 60_000;

export function occurrenceId(projectId: string, workflowId: string, at: string) {
  return deriveId("occ", projectId, workflowId, at);
}

/** Start or replace the slot atomically with activation, including human approval. */
export async function scheduleLiveVersion(
  tx: ProjectTx,
  env: CommandEnv,
  workflow: WorkflowRecord,
  version: WorkflowVersionRecord,
) {
  const trigger = version.definition.trigger;
  const id =
    trigger.type === "once" ? occurrenceId(env.scope.projectId, workflow.id, trigger.at) : null;
  await tx.occurrences.cancelPending(workflow.id, id, env.clock.now());
  if (trigger.type !== "once" || id === null) return;
  const fireAt = onceInstant(trigger.at, trigger.timezone);
  if (fireAt === null || trigger.pinned === undefined)
    throw new Error("invalid saved one-time trigger");
  const existing = await tx.occurrences.get(id);
  // A published edit can replace a future slot. Once selection has started, the original
  // version and membership own this occurrence until it finishes or is cancelled.
  if (existing && existing.status !== "scheduled" && existing.status !== "superseded") return;
  await tx.occurrences.put({
    id,
    workflowId: workflow.id,
    version: version.version,
    activationEpoch: workflow.activationEpoch,
    fireAt,
    dueAt: fireAt,
    status: "scheduled",
    cursor: null,
    remaining: [],
    cleanupOnly: false,
    selected: 0,
    wakeFailures: 0,
  });
}

async function finish(
  tx: ProjectTx,
  slot: OnceOccurrence,
  status: OnceOccurrence["status"],
  now: number,
) {
  const cleanupOnly =
    (status === "cancelled" || status === "failed") &&
    (await tx.occurrences.discardChunks(slot.id, CLEANUP_CHUNKS));
  return tx.occurrences.put({
    ...slot,
    status,
    cleanupOnly,
    dueAt: cleanupOnly ? now : null,
    remaining: [],
    cursor: null,
    wakeFailures: 0,
  });
}

/** Drain one page of the stopped epoch. Its claimed mail keeps following the provider state machine. */
export async function drainStoppedActivation(tx: ProjectTx, env: CommandEnv, slot: OnceOccurrence) {
  const runs = await tx.runs.listActivation(
    slot.workflowId,
    slot.activationEpoch,
    slot.cursor,
    SEND_BATCH,
  );
  if (!runs.length) return finish(tx, slot, "cancelled", env.clock.now());
  const messages = await tx.messages.listUnclaimed(
    runs.map((run) => run.id),
    SEND_BATCH,
  );
  for (const run of runs) {
    if (run.status === "active" || run.status === "waiting")
      await endRun(tx, env, run, "exited", "workflow_stopped", run.currentStepId);
  }
  for (const message of messages)
    await transitionMessage(
      tx,
      env,
      message,
      { state: "skipped", reason: "workflow_stopped" },
      { deadlineAt: null },
    );
  const last = runs[runs.length - 1]!;
  // A run can queue several messages. Revisit this page until every unclaimed message has drained.
  const revisit = messages.length === SEND_BATCH;
  if (!revisit && runs.length < SEND_BATCH) return finish(tx, slot, "cancelled", env.clock.now());
  await tx.occurrences.put({
    ...slot,
    cursor: revisit ? slot.cursor : { at: last.createdAt, id: last.id },
    dueAt: env.clock.now(),
    wakeFailures: 0,
  });
}

/** A project-store wake processes at most one cohort page or one batch of runs in a transaction. */
export async function processOccurrence(tx: ProjectTx, env: CommandEnv, id: string) {
  const slot = await tx.occurrences.get(id);
  const now = env.clock.now();
  if (!slot || slot.dueAt === null || slot.dueAt > now) return;
  if (slot.cleanupOnly) return finish(tx, slot, slot.status, now);
  if (slot.status === "cancelled") return drainStoppedActivation(tx, env, slot);
  const workflow = await tx.workflows.get(slot.workflowId);
  if (
    !workflow ||
    workflow.status !== "active" ||
    workflow.activationEpoch !== slot.activationEpoch
  ) {
    await finish(tx, slot, "cancelled", now);
    return;
  }
  const version = await tx.workflows.getVersion(slot.workflowId, slot.version);
  const trigger = version?.definition.trigger;
  if (!version || trigger?.type !== "once" || trigger.pinned === undefined)
    throw new Error("scheduled definition missing");
  if (slot.status === "scheduled" && now - slot.fireAt > CATCH_UP_MS) {
    await finish(tx, slot, "missed_window", now);
    return;
  }
  if (slot.status === "scheduled" || slot.status === "selecting") {
    const page = await selectAudiencePage(
      tx,
      trigger.pinned,
      now,
      slot.fireAt,
      slot.cursor,
      SCAN_SIZE,
    );
    const selected = slot.selected + page.eligible.length;
    if (page.eligible.length) await tx.occurrences.addChunk(slot.id, slot.selected, page.eligible);
    await tx.occurrences.put({
      ...slot,
      status: page.next === null ? "sending" : "selecting",
      cursor: page.next,
      selected,
      dueAt: now,
      wakeFailures: 0,
    });
    return;
  }
  if (slot.status !== "sending") return;
  // Existing stores may already hold an inline selection. Dispatch those recipients first.
  const current = slot.remaining.length ? slot.remaining : await tx.occurrences.takeChunk(id);
  for (const customerId of current.slice(0, SEND_BATCH)) {
    const runId = deriveId(
      "run",
      env.scope.projectId,
      workflow.id,
      "trigger",
      customerId,
      trigger.at,
    );
    if (await tx.runs.get(runId)) continue;
    const entered = await tx.entries.tryEnter({
      runId,
      workflowId: workflow.id,
      customerId,
      activationEpoch: slot.activationEpoch,
    });
    if (!entered) continue;
    const run: RunRecord = {
      id: runId,
      workflowId: workflow.id,
      version: slot.version,
      activationEpoch: slot.activationEpoch,
      customerId,
      eventId: null,
      status: "active",
      reason: null,
      currentStepId: null,
      wakeAt: null,
      wakeFailures: 0,
      quarantinedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    if (!(await tx.runs.insertIfAbsent(run))) throw new Error("one-time run already recorded");
    await tx.stepLogs.append({
      runId,
      stepId: "trigger",
      outcome: "started",
      messageId: null,
      at: now,
    });
    await advanceRun(tx, env, run, version.definition);
  }
  const tail = current.slice(SEND_BATCH);
  const remaining = tail.length ? tail : await tx.occurrences.takeChunk(id);
  if (remaining.length === 0) await finish(tx, slot, "completed", now);
  else await tx.occurrences.put({ ...slot, remaining, dueAt: now, wakeFailures: 0 });
}
