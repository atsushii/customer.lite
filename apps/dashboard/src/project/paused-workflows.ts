// SPDX-License-Identifier: AGPL-3.0-only
import type { Sending, WorkflowSummary } from "./project-client";

export interface PausedWorkflow {
  workflow: WorkflowSummary;
  pause: NonNullable<WorkflowSummary["paused"]>;
}

/**
 * The read workflows whose own sending is paused (`workflows.pause`), with their pause. It holds
 * until `workflows.resume`, whatever the workflow's status, so a stopped workflow keeps it.
 */
export function pausedWorkflows(workflows: WorkflowSummary[]): PausedWorkflow[] {
  return workflows.flatMap((workflow) =>
    workflow.paused === null ? [] : [{ workflow, pause: workflow.paused }],
  );
}

/**
 * Whether what `workflow` sends is held: by all of the project's sending paused (`projectPause`,
 * from `sending.get`), which holds an active workflow, as a draft or stopped one sends nothing;
 * or by its own pause, whatever its status, until it is resumed.
 */
export function sendingHeld(workflow: WorkflowSummary, projectPause: Sending["paused"]): boolean {
  return (projectPause !== null && workflow.status === "active") || workflow.paused !== null;
}
