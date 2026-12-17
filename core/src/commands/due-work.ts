// SPDX-License-Identifier: AGPL-3.0-only
import { processOccurrence } from "../engine/once";
import {
  advanceRun,
  CLAIM_WINDOW_MS,
  isRunStopped,
  endRun,
  UNKNOWN_OUTCOME_WINDOW_MS,
} from "../engine/run";
import type { CommandEnv, ProjectCommand, ProjectTx } from "../ports";
import type { MessageRecord } from "../records";
import { outboxAlert } from "../messages/alerts";
import { isWorkspaceClosed } from "./sender-replica";
import { transitionMessage, updateMessage, waitingEndsAt } from "../messages/transitions";
import { isHeldByPause } from "./pause";
import { settleReservation } from "../messages/reservations";

/**
 * Work a wake does: a waiting run that is due, a message whose deadline is due, or a waiting
 * message to release: a `waiting:paused` one that no pause holds any longer (ADR 0044), or a
 * `waiting:plan_limit` one the budget's wake released (ADR 0013).
 */
export type DueItem =
  | { kind: "once"; id: string }
  | { kind: "run"; id: string }
  | { kind: "message"; id: string }
  | { kind: "release"; id: string };

const DUE_BATCH = 50;
const QUARANTINE_AFTER_FAILURES = 5;

/**
 * Lists due runs, message deadlines, and messages to release, at most one batch of each kind. A
 * resume's or the budget's backlog is released a batch per round of the wake, so a large one never
 * fills a transaction (ADR 0044, ADR 0013). A closed workspace's store (ADR 0064) lists none and answers `closed`, so
 * a wake already running when the workspace closed keeps its due wakes for the reopen instead of
 * clearing them.
 */
export const listDueWork: ProjectCommand<
  Record<string, never>,
  { items: DueItem[]; closed: boolean }
> = async (tx, _input, env) => {
  if (await isWorkspaceClosed(tx)) return { items: [], closed: true };
  const now = env.clock.now();
  const occurrences = await tx.occurrences.listDue(now, DUE_BATCH);
  const runs = await tx.runs.listDue(now, DUE_BATCH);
  const messages = await tx.messages.listDue(now, DUE_BATCH);
  // While the project's sending is paused, nothing is released: the other half of `isHeldByPause`.
  const unpaused = (await tx.sendingPause.get()) === null;
  const released = unpaused ? await tx.messages.listPausedToRelease(DUE_BATCH) : [];
  // One batch of plan-limited messages per start of their release; the next once a claim gets
  // past the budget (ADR 0013).
  const planLimited =
    unpaused && (await tx.sendBudget.state()).planLimitedRelease === "pending"
      ? await tx.messages.listPlanLimitedToRelease(DUE_BATCH)
      : [];
  return {
    items: [
      ...occurrences.map((id) => ({ kind: "once" as const, id })),
      ...runs.map((r) => ({ kind: "run" as const, id: r.id })),
      ...messages.map((m) => ({ kind: "message" as const, id: m.id })),
      ...[...released, ...planLimited].map((m) => ({ kind: "release" as const, id: m.id })),
    ],
    closed: false,
  };
};

/** Hands the message to the delivery queue after commit; duplicate jobs are no-ops in claimSend. */
function enqueueDelivery(tx: ProjectTx, env: CommandEnv, messageId: string): Promise<void> {
  return tx.outbox({
    v: 1,
    kind: "deliver",
    workspaceId: env.scope.workspaceId,
    projectId: env.scope.projectId,
    messageId,
  });
}

type WaitingMessage = Extract<MessageRecord, { state: "waiting" }>;

/**
 * Skips a waiting message whose 72 hours are over, with the reason it waited for (ADR 0062), so
 * old mail is not released days later. False, writing nothing, while its time is not up.
 */
async function skipIfWaitedTooLong(
  tx: ProjectTx,
  env: CommandEnv,
  message: WaitingMessage,
): Promise<boolean> {
  const now = env.clock.now();
  if (waitingEndsAt(message) > now) return false;
  await transitionMessage(
    tx,
    env,
    message,
    { state: "skipped", reason: message.reason },
    { deadlineAt: null },
  );
  return true;
}

/**
 * Whether a waiting message's hold has lifted: a `waiting:paused` one that no pause holds any
 * longer (ADR 0044), or a `waiting:plan_limit` one while its release goes on, that is, since units
 * came back and before a claim found the budget exhausted again, and while the project's sending
 * is not paused (ADR 0013). Read in the transaction that releases it, so a pause or an exhausted
 * claim since the listing stops the rest of the release and leaves the message as it is.
 */
async function isReleasable(tx: ProjectTx, message: WaitingMessage): Promise<boolean> {
  if (message.reason === "plan_limit") {
    return (
      (await tx.sendBudget.state()).planLimitedRelease !== "idle" &&
      (await tx.sendingPause.get()) === null
    );
  }
  return (
    message.reason === "paused" &&
    !isHeldByPause(await tx.workflows.get(message.workflowId), await tx.sendingPause.get())
  );
}

/**
 * Moves a waiting message on, once it is not skipped: a `waiting:paused` message that no pause
 * holds any longer, or a `waiting:plan_limit` one the budget's wake released (`isReleasable`), goes
 * back to `queued` with a delivery job, so `claimSend` checks it again in full, its budget
 * included, before anything is sent; any other waits for the end of its 72 hours. Either way the
 * wake is done with it, so its count of failed wakes starts again: a later release lists it once
 * more.
 */
async function releaseOrWait(
  tx: ProjectTx,
  env: CommandEnv,
  message: WaitingMessage,
): Promise<void> {
  if (!(await isReleasable(tx, message))) {
    await updateMessage(tx, env, message, { deadlineAt: waitingEndsAt(message), wakeFailures: 0 });
    return;
  }
  await transitionMessage(
    tx,
    env,
    message,
    { state: "queued", reason: null },
    { deadlineAt: env.clock.now() + CLAIM_WINDOW_MS, wakeFailures: 0 },
  );
  await enqueueDelivery(tx, env, message.id);
  if (message.reason === "plan_limit") {
    await tx.sendBudget.updateState({ planLimitedRelease: "released" });
  }
}

/**
 * Applies the transition that is due for one item (ADR 0011). Not-yet-due or changed items are
 * no-ops, and so is every item in a closed workspace's store (ADR 0064), even one listed by a
 * wake that began before the closure.
 */
export const processDueItem: ProjectCommand<{ item: DueItem }, void> = async (
  tx,
  { item },
  env,
) => {
  if (await isWorkspaceClosed(tx)) return;
  const now = env.clock.now();
  if (item.kind === "once") return processOccurrence(tx, env, item.id);
  if (item.kind === "run") {
    const run = await tx.runs.get(item.id);
    if (run === null || run.status !== "waiting" || run.wakeAt === null || run.wakeAt > now) return;
    const workflow = await tx.workflows.get(run.workflowId);
    if (isRunStopped(workflow, run)) {
      await endRun(tx, env, run, "exited", "workflow_stopped", run.currentStepId);
      return;
    }
    const version = await tx.workflows.getVersion(run.workflowId, run.version);
    if (version === null) {
      await endRun(tx, env, run, "failed", "version_missing", run.currentStepId);
      return;
    }
    await advanceRun(tx, env, run, version.definition);
    return;
  }

  if (item.kind === "release") {
    const message = await tx.messages.get(item.id);
    if (message?.state !== "waiting" || !(await isReleasable(tx, message))) return;
    if (await skipIfWaitedTooLong(tx, env, message)) return;
    await releaseOrWait(tx, env, message);
    return;
  }

  const message = await tx.messages.get(item.id);
  if (message === null || message.deadlineAt === null || message.deadlineAt > now) return;
  switch (message.state) {
    case "queued":
      // Not claimed by its deadline: enqueue again. Duplicate jobs are no-ops in claimSend.
      await enqueueDelivery(tx, env, message.id);
      await updateMessage(tx, env, message, { deadlineAt: now + CLAIM_WINDOW_MS });
      return;
    case "sending":
      // An expired lease becomes unknown, never a resend.
      await transitionMessage(
        tx,
        env,
        message,
        { state: "unknown", reason: "lease_expired" },
        { deadlineAt: (message.attemptedAt ?? now) + UNKNOWN_OUTCOME_WINDOW_MS },
      );
      return;
    case "unknown":
      await transitionMessage(
        tx,
        env,
        message,
        { state: "failed", reason: "outcome_unknown" },
        { deadlineAt: null },
      );
      return;
    case "accepted": {
      // Until its Send event clears it, an accepted message has two deadlines in turn: the
      // Send event window, then ADR 0011's budget settlement 72 hours after the attempt.
      const settlementAt = (message.attemptedAt ?? now) + UNKNOWN_OUTCOME_WINDOW_MS;
      if (message.deadlineAt < settlementAt) {
        // The window passed without the Send event, so the provider's events are not arriving.
        await outboxAlert(tx, env, message, "accepted:send_event_missing");
        await updateMessage(tx, env, message, { deadlineAt: settlementAt });
        return;
      }
      // No Send event in 72 hours: the reservation is released and the message is not billed
      // (ADR 0013); the operator was alerted at the end of the Send event window.
      if (message.attemptId !== null) {
        await settleReservation(
          tx,
          env,
          { messageId: message.id, attemptId: message.attemptId },
          "release",
        );
      }
      await updateMessage(tx, env, message, { deadlineAt: null });
      return;
    }
    case "waiting":
      // Due at the end of its 72 hours, or early at the retry time of a release that failed.
      if (await skipIfWaitedTooLong(tx, env, message)) return;
      await releaseOrWait(tx, env, message);
      return;
    case "failed":
    case "skipped":
      // Final states have no due transition: clear the deadline so the item is not due again.
      await updateMessage(tx, env, message, { deadlineAt: null });
      return;
    default: {
      const unhandled: never = message;
      throw new Error(`No due transition for message state ${(unhandled as MessageRecord).state}`);
    }
  }
};

/**
 * Called after processing an item threw: backs the item off and, after
 * repeated failures, quarantines it so one poison item cannot block the rest.
 */
export const deferDueItem: ProjectCommand<{ item: DueItem }, { quarantined: boolean }> = async (
  tx,
  { item },
  env,
) => {
  const now = env.clock.now();
  const backOff = <T extends { wakeFailures: number }>(record: T) => {
    const wakeFailures = record.wakeFailures + 1;
    const quarantined = wakeFailures >= QUARANTINE_AFTER_FAILURES;
    const retryAt = now + 60_000 * 2 ** (wakeFailures - 1);
    return {
      quarantined,
      retryAt,
      change: { wakeFailures, quarantinedAt: quarantined ? now : null, updatedAt: now },
    };
  };
  let result: ReturnType<typeof backOff>;
  if (item.kind === "once") {
    const slot = await tx.occurrences.get(item.id);
    if (!slot || slot.dueAt === null || slot.dueAt > now) return { quarantined: false };
    if (slot.cleanupOnly) {
      // This wake only erases abandoned selection chunks. Keep retrying transient storage faults
      // at a bounded rate; no further delivery or run can be started by this occurrence.
      await tx.occurrences.put({ ...slot, dueAt: now + 3_600_000 });
      return { quarantined: false };
    }
    const retry = backOff(slot);
    await tx.occurrences.put({
      ...slot,
      wakeFailures: retry.change.wakeFailures,
      dueAt: retry.quarantined ? now : retry.retryAt,
      status: retry.quarantined ? "failed" : slot.status,
      cleanupOnly: retry.quarantined,
      remaining: retry.quarantined ? [] : slot.remaining,
    });
    return { quarantined: retry.quarantined };
  }
  if (item.kind === "run") {
    const run = await tx.runs.get(item.id);
    if (run === null) return { quarantined: false };
    result = backOff(run);
    await tx.runs.put({
      ...run,
      ...result.change,
      wakeAt: result.quarantined ? run.wakeAt : result.retryAt,
    });
  } else {
    const message = await tx.messages.get(item.id);
    if (message === null) return { quarantined: false };
    result = backOff(message);
    await updateMessage(tx, env, message, {
      wakeFailures: result.change.wakeFailures,
      quarantinedAt: result.change.quarantinedAt,
      deadlineAt: result.quarantined ? message.deadlineAt : result.retryAt,
    });
  }
  const { quarantined, retryAt } = result;
  // The run path relies on this wake; for a message, updateMessage has already registered the
  // same time, and wakes are idempotent.
  if (!quarantined) await tx.wakeAt(retryAt);
  return { quarantined };
};
