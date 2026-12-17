// SPDX-License-Identifier: AGPL-3.0-only
import { recordChange } from "../changes/record";
import type { ProjectCommand, ProjectTx } from "../ports";
import type { CallerPrincipalRef, UserPause, WorkflowRecord } from "../records";
import type { SendConfirmationClaim } from "../send-confirmations/token";
import type { SendPreview } from "../send-confirmations/preview";
import { verifySendConfirmation } from "./send-confirmations";
import type { WorkflowView } from "./workflows";

// The user's pause of one workflow (ADR 0044): it holds the workflow's sends as `waiting:paused`
// in `claimSend`, and a resume releases them through the wake (`processDueItem`). The pause of all
// the project's sending (./sending) holds them the same way.

/** The workflow with the definition of its latest version, as the actions answer it. */
async function withDefinition(tx: ProjectTx, workflow: WorkflowRecord): Promise<WorkflowView> {
  const latest = await tx.workflows.getVersion(workflow.id, workflow.latestVersion);
  if (latest === null) throw new Error(`workflow ${workflow.id} has no latest version`);
  return { ...workflow, definition: latest.definition };
}

/**
 * Pauses the workflow's sending, whatever its status, and answers it; null when the project has
 * no such workflow. Its runs keep running, and each message they reach waits in `claimSend`. A
 * workflow already paused stays paused as it was, since then, by whom it was, and nothing is
 * recorded; otherwise the pause is recorded as a change by `by` (ADR 0057).
 */
export const pauseWorkflow: ProjectCommand<
  { id: string; by: CallerPrincipalRef },
  WorkflowView | null
> = async (tx, input, env) => {
  const workflow = await tx.workflows.get(input.id);
  if (workflow === null) return null;
  if (workflow.paused !== null) return withDefinition(tx, workflow);
  const now = env.clock.now();
  const paused = { ...workflow, paused: { at: now, by: input.by }, updatedAt: now };
  await tx.workflows.put(paused);
  await recordChange(tx, env, now, input.by, {
    kind: "paused",
    workflowId: workflow.id,
    activationEpoch: workflow.activationEpoch,
  });
  return withDefinition(tx, paused);
};

/**
 * Whether a user's pause holds the workflow's sends (ADR 0044): the workflow's own, or the pause of
 * all the project's sending (`sending`, from `tx.sendingPause`). It is what `claimSend` holds a
 * message for, and what a release checks again. A workflow the project no longer has holds nothing;
 * its message is left to `claimSend`, which skips it. `pausedToReleaseQuery` (adapters/sql) lists
 * releases by the workflow's half of this rule, and `listDueWork` by the project's half: change
 * them together.
 */
export function isHeldByPause(workflow: WorkflowRecord | null, sending: UserPause | null): boolean {
  return workflow !== null && (workflow.paused !== null || sending !== null);
}

/**
 * What a resume's token binds (ADR 0050): the pause, by when it began, and the number of messages
 * the resume releases. While the project's sending is paused, that is none: the messages stay
 * held, and the project's resume counts them. Null when the workflow is not paused.
 */
async function resumeBound(
  tx: ProjectTx,
  workflow: WorkflowRecord,
): Promise<{ workflowId: string; pausedAt: number; held: number } | null> {
  if (workflow.paused === null) return null;
  const held =
    (await tx.sendingPause.get()) === null
      ? await tx.messages.countWaiting(workflow.id, "paused")
      : 0;
  return { workflowId: workflow.id, pausedAt: workflow.paused.at, held };
}

/**
 * The preview of `workflows.resume` (ADR 0050): how many held messages the resume would release,
 * or null when it releases none: the workflow is not paused, holds nothing, or does not exist.
 */
export const previewWorkflowResume: ProjectCommand<{ id: string }, SendPreview | null> = async (
  tx,
  input,
) => {
  const workflow = await tx.workflows.get(input.id);
  if (workflow === null) return null;
  const bound = await resumeBound(tx, workflow);
  if (bound === null || bound.held === 0) return null;
  return {
    content: {
      workflow: {
        id: workflow.id,
        name: workflow.name,
        // Held mail comes from runs, which only a live version starts, so this is the live version.
        version: workflow.liveVersion ?? workflow.latestVersion,
        liveVersion: workflow.liveVersion,
      },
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

export type ResumeWorkflowResult =
  | { status: "not_found" }
  /** `confirmation` is not a valid token for this call, this pause, and its held count; nothing changed. */
  | { status: "confirmation_invalid" }
  /** Resumed now. */
  | { status: "resumed"; workflow: WorkflowView }
  /** It was not paused, so nothing changed: the answer to a retry of a confirmed resume too. */
  | { status: "not_paused"; workflow: WorkflowView };

/**
 * Resumes the workflow's sending. Releasing held messages is committing their sends, so when the
 * pause holds any, it needs `confirmation` to present a token issued for this call, this pause, and
 * the held count as recounted here (ADR 0050), used in this transaction. A token presented when
 * nothing is held is checked as well, so a retry of an earlier resume never ends a newer pause. The
 * messages are released after commit, in bounded batches by the wake, each checked again in full by
 * `claimSend` (ADR 0044): this registers that wake. A resume needs no approval: the live version
 * does not change. The resume is recorded as a change by `by` (ADR 0057).
 */
export const resumeWorkflow: ProjectCommand<
  { id: string; confirmation: SendConfirmationClaim | null; by: CallerPrincipalRef },
  ResumeWorkflowResult
> = async (tx, input, env) => {
  const workflow = await tx.workflows.get(input.id);
  if (workflow === null) return { status: "not_found" };
  const bound = await resumeBound(tx, workflow);
  if (bound === null) return { status: "not_paused", workflow: await withDefinition(tx, workflow) };
  const now = env.clock.now();
  if (bound.held > 0 || input.confirmation !== null) {
    const confirmation = await verifySendConfirmation(tx, env, input.confirmation, bound);
    if (confirmation === null) return { status: "confirmation_invalid" };
    await confirmation.use();
  }
  if (bound.held > 0) await tx.wakeAt(now);
  const resumed = { ...workflow, paused: null, updatedAt: now };
  await tx.workflows.put(resumed);
  await recordChange(tx, env, now, input.by, {
    kind: "resumed",
    workflowId: workflow.id,
    activationEpoch: workflow.activationEpoch,
  });
  return { status: "resumed", workflow: await withDefinition(tx, resumed) };
};
