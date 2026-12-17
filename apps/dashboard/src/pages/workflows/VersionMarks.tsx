// SPDX-License-Identifier: AGPL-3.0-only
import type { Workflow } from "../../project/project-client";

/** Whether a version is the live one, the latest one, both, or neither. */
export function versionMarks(workflow: Workflow, version: number): ("Live" | "Latest")[] {
  return [
    ...(version === workflow.liveVersion ? (["Live"] as const) : []),
    ...(version === workflow.latestVersion ? (["Latest"] as const) : []),
  ];
}

/** A version's marks as the workflow's page shows them beside it, with its pending approval. */
export function VersionMarks({ workflow, version }: { workflow: Workflow; version: number }) {
  const marks = versionMarks(workflow, version);
  const pending = workflow.pendingApproval?.version === version;
  // Nothing at all for a version with no mark, so a stacked table shows no empty State.
  if (marks.length === 0 && !pending) return null;
  return (
    <span className="version-cell">
      {marks.map((mark) => (
        <span key={mark} className={mark === "Live" ? "version-mark-live" : "muted"}>
          {mark}
        </span>
      ))}
      {pending ? <span className="waiting">awaiting approval</span> : null}
    </span>
  );
}
