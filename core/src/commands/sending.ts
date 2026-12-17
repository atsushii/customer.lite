// SPDX-License-Identifier: AGPL-3.0-only
import { recordChange } from "../changes/record";
import type { ProjectCommand, ProjectTx } from "../ports";
import type { CallerPrincipalRef, UserPause } from "../records";
import type { SendConfirmationClaim } from "../send-confirmations/token";
import type { SendPreview } from "../send-confirmations/preview";
import { verifySendConfirmation } from "./send-confirmations";

// The user's pause of all the project's sending (ADR 0044): while it is set, `claimSend` holds every
// workflow's message as `waiting:paused` (`isHeldByPause`), and a resume releases them through the
// wake, except those a workflow's own pause still holds.

/** The project's sending as its store holds it; `sending.get` adds the workspace's settings. */
export interface SendingState {
  /** The user's pause of all the project's sending; null while not paused. */
  paused: UserPause | null;
}

async function sendingState(tx: ProjectTx): Promise<SendingState> {
  return { paused: await tx.sendingPause.get() };
}

/** The project's sending: whether it is paused, since when, and by whom. */
export const getSending: ProjectCommand<Record<string, never>, SendingState> = (tx) =>
  sendingState(tx);

/**
 * Pauses all the project's sending and answers its state. Runs keep running, and each message they
 * reach waits in `claimSend`. A project already paused stays paused as it was, since then, by whom it
 * was, and nothing is recorded; otherwise the pause is recorded as a change with no workflow by `by`
 * (ADR 0057).
 */
export const pauseSending: ProjectCommand<{ by: CallerPrincipalRef }, SendingState> = async (
  tx,
  input,
  env,
) => {
  const current = await tx.sendingPause.get();
  if (current !== null) return { paused: current };
  const now = env.clock.now();
  const paused = { at: now, by: input.by };
  await tx.sendingPause.set(paused);
  await recordChange(tx, env, now, input.by, {
    kind: "paused",
    workflowId: null,
    activationEpoch: null,
  });
  return { paused };
};

/**
 * What a resume's token binds (ADR 0050): the pause, by when it began, and the number of messages the
 * resume releases: those waiting for a pause whose workflow is not paused itself. Null when the
 * project's sending is not paused.
 */
async function resumeBound(tx: ProjectTx): Promise<{ pausedAt: number; held: number } | null> {
  const paused = await tx.sendingPause.get();
  if (paused === null) return null;
  return { pausedAt: paused.at, held: await tx.messages.countPausedToRelease() };
}

/**
 * The preview of `sending.resume` (ADR 0050): how many held messages the resume would release, or
 * null when it releases none: the project's sending is not paused, or its pause holds nothing that a
 * workflow's own pause does not hold too.
 */
export const previewSendingResume: ProjectCommand<
  Record<string, never>,
  SendPreview | null
> = async (tx) => {
  const bound = await resumeBound(tx);
  if (bound === null || bound.held === 0) return null;
  return {
    content: {
      // No recipient counts: what a resume releases is counted exactly in `held`.
      recipients: { exact: true },
      sends: [],
      approvalRequired: false,
      warnings: [],
      held: { messages: bound.held },
    },
    bound,
  };
};

export type ResumeSendingResult =
  /** `confirmation` is not a valid token for this call, this pause, and its held count; nothing changed. */
  | { status: "confirmation_invalid" }
  /** Resumed now, or not paused, which is also the answer to a retry of a confirmed resume. */
  | { status: "done"; sending: SendingState };

/**
 * Resumes all the project's sending. Releasing held messages is committing their sends, so when the
 * resume releases any, it needs `confirmation` to present a token issued for this call, this pause,
 * and the count as recounted here (ADR 0050), used in this transaction. A token presented when
 * nothing is released is checked as well, so a retry of an earlier resume never ends a newer pause.
 * The messages are released after commit, in bounded batches by the wake, each checked again in full
 * by `claimSend` (ADR 0044): this registers that wake. A message whose workflow is paused itself
 * stays held. A resume needs no approval: no live version changes. The resume is recorded as a
 * change with no workflow by `by` (ADR 0057).
 */
export const resumeSending: ProjectCommand<
  { confirmation: SendConfirmationClaim | null; by: CallerPrincipalRef },
  ResumeSendingResult
> = async (tx, input, env) => {
  const bound = await resumeBound(tx);
  if (bound === null) return { status: "done", sending: await sendingState(tx) };
  const now = env.clock.now();
  if (bound.held > 0 || input.confirmation !== null) {
    const confirmation = await verifySendConfirmation(tx, env, input.confirmation, bound);
    if (confirmation === null) return { status: "confirmation_invalid" };
    await confirmation.use();
  }
  if (bound.held > 0) await tx.wakeAt(now);
  await tx.sendingPause.set(null);
  await recordChange(tx, env, now, input.by, {
    kind: "resumed",
    workflowId: null,
    activationEpoch: null,
  });
  return { status: "done", sending: { paused: null } };
};
