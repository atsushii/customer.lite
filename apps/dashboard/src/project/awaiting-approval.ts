// SPDX-License-Identifier: AGPL-3.0-only
import { MAX_PAGE, type WorkflowSummary } from "./project-client";

/**
 * The read workflows with a pending approval, and whether the read has them all: with a full
 * page read, an older workflow may have one too. The Overview's greeting and Needs attention, and
 * the sidebar's count, say the same.
 */
export function awaitingApproval(workflows: WorkflowSummary[]) {
  return {
    waiting: workflows.flatMap((workflow) =>
      workflow.pendingApproval === null ? [] : [{ workflow, approval: workflow.pendingApproval }],
    ),
    readAll: workflows.length < MAX_PAGE,
  };
}
