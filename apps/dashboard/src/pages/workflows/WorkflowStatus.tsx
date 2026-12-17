// SPDX-License-Identifier: AGPL-3.0-only
import type { Workflow } from "../../project/project-client";

/** Each status in the dashboard's words: an active workflow is "Live", as its live version is. */
export const STATUS_WORDS: Record<Workflow["status"], string> = {
  draft: "Draft",
  active: "Live",
  stopped: "Stopped",
};

/** A workflow's status as a dot and its word, so it never rests on colour alone. */
export function WorkflowStatus({ status }: { status: Workflow["status"] }) {
  return (
    <span className="status" data-status={status}>
      <span className="status-dot" aria-hidden="true" />
      <span>{STATUS_WORDS[status]}</span>
    </span>
  );
}
