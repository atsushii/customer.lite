// SPDX-License-Identifier: AGPL-3.0-only
import type { CommandEnv, ProjectTx } from "../ports";
import type { MessageRecord } from "../records";
import { alertConditionOf, outboxAlert } from "./alerts";
import { produceMessageEvent } from "./events";
import { MESSAGE_FACTS } from "./facts";
import { settleReservation, settlementOfTransition } from "./reservations";
import {
  canTransition,
  INITIAL_MESSAGE_STATES,
  LATE_SEND_OUTCOME,
  messageOutcome,
  type MessageStatus,
} from "./states";

// The only writers of message rows (enforced by eslint.config.js). A state
// change is checked against MESSAGE_TRANSITIONS and logged, and one that alerts
// writes its occurrence to the outbox; entering a deadline registers a wake. All
// of it happens in the same transaction (ADR 0011, ADR 0038).

/**
 * How long a message may wait (ADR 0011, ADR 0044, ADR 0062): 72 hours after it first entered
 * `waiting`, a message still waiting is skipped with its reason, so old mail is not released days
 * later.
 */
export const WAITING_WINDOW_MS = 72 * 60 * 60 * 1000;

/** The end of a waiting message's 72 hours, counted from when it first waited, which `write` sets. */
export function waitingEndsAt(message: MessageRecord): number {
  if (message.firstWaitingAt === null)
    throw new Error(`message ${message.id} waits with no first waiting time`);
  return message.firstWaitingAt + WAITING_WINDOW_MS;
}

/** Fields a write may change besides the state and reason. */
export type MessageChange = Partial<
  Omit<
    MessageRecord,
    | "id"
    | "runId"
    | "workflowId"
    | "workflowVersion"
    | "stepId"
    | "customerId"
    | "state"
    | "reason"
    // Written here, when the message becomes accepted.
    | "acceptedAt"
    | "createdAt"
    | "updatedAt"
  >
>;

async function appendLog(
  tx: ProjectTx,
  message: MessageRecord,
  outcome: string,
  at: number,
): Promise<void> {
  await tx.stepLogs.append({
    runId: message.runId,
    stepId: message.stepId,
    outcome,
    messageId: message.id,
    at,
  });
}

/**
 * Inserts a new message (one per run and step) and logs its state. Returns
 * false, writing nothing else, if the message already exists.
 */
export async function insertMessage(
  tx: ProjectTx,
  env: CommandEnv,
  message: MessageRecord & { state: (typeof INITIAL_MESSAGE_STATES)[number] },
): Promise<boolean> {
  if (!(INITIAL_MESSAGE_STATES as readonly string[]).includes(message.state)) {
    throw new Error(`Illegal initial message state: ${message.state}`);
  }
  if (!(await tx.messages.insertIfAbsent(message))) return false;
  if (message.deadlineAt !== null) await tx.wakeAt(message.deadlineAt);
  await appendLog(tx, message, messageOutcome(message), env.clock.now());
  return true;
}

async function write(
  tx: ProjectTx,
  env: CommandEnv,
  message: MessageRecord,
  next: MessageRecord,
): Promise<MessageRecord> {
  const now = env.clock.now();
  const written = { ...next, updatedAt: now };
  if (written.state === "accepted" && message.state !== "accepted") written.acceptedAt = now;
  // A fact keeps its first time, whatever a later write carries, and so does the first claim,
  // the time reports place the message at (ADR 0047).
  // `message` is the row as the caller read it in this transaction; a project's
  // transactions run one at a time, so it is the stored row.
  for (const fact of MESSAGE_FACTS) {
    if (message[fact] !== null) written[fact] = message[fact];
  }
  if (message.firstAttemptedAt !== null) written.firstAttemptedAt = message.firstAttemptedAt;
  // A message first waits once: waiting again never restarts its 72 hours (ADR 0044). Entering
  // `waiting` arms their end as its deadline, and starts its count of failed wakes afresh: a
  // failure before it waited never keeps a resume from releasing it. A quarantine stays: a
  // quarantined message is left to the operator, held or not.
  if (message.firstWaitingAt !== null) written.firstWaitingAt = message.firstWaitingAt;
  else if (written.state === "waiting") written.firstWaitingAt = now;
  if (written.state === "waiting" && message.state !== "waiting") {
    written.deadlineAt = waitingEndsAt(written);
    written.wakeFailures = 0;
  }
  await tx.messages.put(written);
  const settlement = settlementOfTransition(message.state, written.state);
  if (settlement !== null && message.attemptId !== null) {
    await settleReservation(
      tx,
      env,
      { messageId: message.id, attemptId: message.attemptId },
      settlement,
      { requeued: written.state === "queued" },
    );
  }
  if (written.state !== message.state || written.reason !== message.reason) {
    await appendLog(tx, written, messageOutcome(written), now);
    const condition = alertConditionOf(written);
    if (condition !== null) await outboxAlert(tx, env, written, condition);
  }
  // A message enters `failed` once: it is final (ADR 0059).
  if (written.state === "failed" && message.state !== "failed") {
    await produceMessageEvent(tx, env, written, {
      type: "message.failed",
      at: now,
      first: true,
      reason: written.reason,
    });
  }
  if (written.deadlineAt !== null && written.deadlineAt !== message.deadlineAt) {
    await tx.wakeAt(written.deadlineAt);
  }
  return written;
}

/**
 * Moves a message to `status`, with any other field changes. Throws, writing
 * nothing, if MESSAGE_TRANSITIONS does not allow the move from the current
 * state; a change that keeps the status is an `updateMessage`.
 */
export async function transitionMessage(
  tx: ProjectTx,
  env: CommandEnv,
  message: MessageRecord,
  status: MessageStatus,
  change: MessageChange = {},
): Promise<MessageRecord> {
  if (!canTransition(message.state, status.state)) {
    throw new Error(`Illegal message transition: ${message.state} -> ${status.state}`);
  }
  const next = { ...message, ...change, ...status };
  // An accepted message has no provider failure to explain, however it was accepted.
  if (next.state === "accepted") next.providerReason = null;
  return write(tx, env, message, next);
}

/** Changes fields of a message, never its state or reason. */
export function updateMessage(
  tx: ProjectTx,
  env: CommandEnv,
  message: MessageRecord,
  change: MessageChange,
): Promise<MessageRecord> {
  // Re-applied after the change so a widened object at runtime cannot move the state.
  const status = { state: message.state, reason: message.reason } as MessageStatus;
  return write(tx, env, message, { ...message, ...change, ...status });
}

/** Records a Send event that arrived after the 72-hour window, without changing the message. */
export function logLateSend(tx: ProjectTx, env: CommandEnv, message: MessageRecord): Promise<void> {
  return appendLog(tx, message, LATE_SEND_OUTCOME, env.clock.now());
}
