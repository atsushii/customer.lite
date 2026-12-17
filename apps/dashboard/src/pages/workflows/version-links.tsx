// SPDX-License-Identifier: AGPL-3.0-only
import { Link, useLocation } from "react-router";
import { AuthorId } from "../../workflows";
import { TAB_PARAM, withVersionLink, workflowPath, workflowVersionPath } from "./paths";

// Links to one version of a workflow, as a list of messages or runs shows where each came from:
// the version its run pinned, and a step of that version.

/** The workflow's ID and the version, as "welcome v3" on one line, linked to that version. */
export function WorkflowVersionLink({
  workflowId,
  version,
}: {
  workflowId: string;
  version: number;
}) {
  return (
    <Link className="workflow-version" to={workflowVersionPath(workflowId, version)}>
      <AuthorId>{workflowId}</AuthorId> <span className="mono numeric">{`v${version}`}</span>
    </Link>
  );
}

/**
 * The step's ID, linked to the version with the step's panel open. A screen reader hears it as
 * "send-welcome, in welcome v3": two links to one step ID may go to different versions. On the
 * workflow's own page the link keeps what the page's link holds, such as the Delivery period and
 * the Runs filter, and the page opens the step on Steps.
 */
export function VersionStepLink({
  workflowId,
  version,
  stepId,
}: {
  workflowId: string;
  version: number;
  stepId: string;
}) {
  const location = useLocation();
  let to = workflowVersionPath(workflowId, version, stepId);
  if (location.pathname === workflowPath(workflowId)) {
    const search = withVersionLink(new URLSearchParams(location.search), version, stepId);
    // A version's link opens Steps, so the tab the page is on is dropped (paths.ts, readWorkflowTab).
    search.delete(TAB_PARAM);
    to = `${location.pathname}?${search.toString()}`;
  }
  return (
    <Link to={to} preventScrollReset>
      <AuthorId>{stepId}</AuthorId>
      <span className="visually-hidden">{`, in ${workflowId} v${version}`}</span>
    </Link>
  );
}
