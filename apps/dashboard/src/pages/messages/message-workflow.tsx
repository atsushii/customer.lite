// SPDX-License-Identifier: AGPL-3.0-only
import type { Message } from "../../project/project-client";
import { AuthorId } from "../../workflows";
import { VersionStepLink, WorkflowVersionLink } from "../workflows/version-links";

// Where a message came from: the workflow, at the version its run pinned, and the step. A
// message whose run had ended before workflows were recorded has neither (messages.list).

type Origin = Pick<Message, "workflowId" | "version">;

/** The message's workflow and the version its run pinned, or null when they were not recorded. */
function recordedWorkflow(message: Origin): { workflowId: string; version: number } | null {
  const { workflowId, version } = message;
  return workflowId === null || version === null ? null : { workflowId, version };
}

/** The line a page shows under its messages when any of them has no recorded workflow. */
export function UnrecordedWorkflowNote({ messages }: { messages: readonly Origin[] }) {
  if (messages.every((message) => recordedWorkflow(message) !== null)) return null;
  return (
    <p className="muted">
      A message whose run had ended before workflows were recorded names its step, but not its
      workflow.
    </p>
  );
}

/**
 * The message's workflow and version, linked to that version on the workflow's page, on one
 * line; "Not recorded" without them, with `UnrecordedWorkflowNote` under the messages.
 */
export function MessageWorkflow({ message }: { message: Origin }) {
  const recorded = recordedWorkflow(message);
  if (recorded === null) return <span className="muted">Not recorded</span>;
  return <WorkflowVersionLink {...recorded} />;
}

/**
 * The version the message's run pinned, as a Version column shows it beside one workflow's
 * messages; "Not recorded" without it, as `MessageWorkflow` says.
 */
export function MessageVersion({ message }: { message: Origin }) {
  const recorded = recordedWorkflow(message);
  if (recorded === null) return <span className="muted">Not recorded</span>;
  return <span className="numeric">{`v${recorded.version}`}</span>;
}

/** The message's step, linked to it in the version its run pinned when the workflow is known. */
export function MessageStep({ message }: { message: Origin & Pick<Message, "stepId"> }) {
  const recorded = recordedWorkflow(message);
  if (recorded === null) return <AuthorId>{message.stepId}</AuthorId>;
  return <VersionStepLink {...recorded} stepId={message.stepId} />;
}
