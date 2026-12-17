// SPDX-License-Identifier: AGPL-3.0-only
import { useId } from "react";
import { Link } from "react-router";
import { LAST_THIRTY_DAYS_WORDS, type LastThirtyDaysRead } from "../metrics/last-thirty-days";
import type { MetricsGroup, Sending, WorkflowSummary } from "../project/project-client";
import { sendingHeld } from "../project/paused-workflows";
import type { ProjectRead } from "../project/project-read";
import { formatCount, formatDateTime } from "../ui/format";
import { AuthorId, AuthorText } from "../workflows";
import { editWorkflowPath, workflowPath } from "./workflows/paths";
import { WorkflowStatus } from "./workflows/WorkflowStatus";

/** How many of the most recently updated workflows the Overview shows. */
const RECENT_WORKFLOWS = 4;

/**
 * Recent workflows (DESIGN.md, "Overview"), as Customer.io's home shows its recent automations:
 * the most recently updated workflows, as `workflows.list` orders them, each a card that is one
 * link to its page, with its live and latest versions and its last 30 days. It shares Needs
 * attention's read, so its loading and failure are a quiet line: the alert and Try again are
 * there. The last 30 days are Sending's read; while it loads or after it failed, a card says
 * nothing of them, and Sending says why.
 */
export function RecentWorkflows({
  progress,
  lastThirtyDays,
  projectPause,
}: {
  progress: ProjectRead<{ workflows: WorkflowSummary[] }>;
  lastThirtyDays: ProjectRead<LastThirtyDaysRead>;
  /** All of the project's sending paused, as the Overview read it; null when not, or not known. */
  projectPause: Sending["paused"];
}) {
  switch (progress.status) {
    case "loading":
      return (
        <p className="muted" role="status">
          Loading the workflows…
        </p>
      );
    case "error":
      // The read also lists an admin's keys; a refusal of those fails it too.
      return (
        <p className="muted">
          Could not read the recent workflows. Try again under Needs attention.
        </p>
      );
    case "no-project":
      // Needs attention says where an admin creates the project.
      return <p className="muted">No project yet, so there are no workflows.</p>;
    case "ready":
      break;
  }
  const { workflows } = progress.data;
  if (workflows.length === 0) {
    // MCP first: the one action is to have the assistant write one, with Your assistant's command.
    return (
      <p className="muted">
        No workflows yet. Ask your assistant to write one, for example:{" "}
        <q>When my app sends a signup event for a customer, send them a welcome email.</q> Its
        command is in Your assistant, above.
      </p>
    );
  }
  const draft = workflows.find(
    (workflow) =>
      workflow.pendingApproval === null && workflow.latestVersion !== workflow.liveVersion,
  );
  const sent =
    lastThirtyDays.status === "ready"
      ? new Map(
          lastThirtyDays.data.report.groups.flatMap((group) =>
            group.workflowId === null ? [] : [[group.workflowId, group] as const],
          ),
        )
      : null;
  return (
    <div className="stack-tight">
      {draft ? (
        <p>
          <Link to={editWorkflowPath(draft.id)}>Resume draft: {draft.name}</Link>
        </p>
      ) : null}
      <ul className="continue-cards" aria-label="Recently updated workflows">
        {workflows.slice(0, RECENT_WORKFLOWS).map((workflow) => (
          <li key={workflow.id}>
            <WorkflowCard
              workflow={workflow}
              paused={sendingHeld(workflow, projectPause)}
              lastThirtyDays={sent === null ? undefined : (sent.get(workflow.id) ?? null)}
            />
          </li>
        ))}
      </ul>
      {workflows.length > RECENT_WORKFLOWS ? (
        <p>
          <Link className="continue-all" to="/workflows">
            Show all workflows
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/**
 * One workflow as a card: what it is, its status and whether its sending is paused, its name and
 * ID, its versions, what it sent in the last 30 days, and when it was updated. The whole card is
 * the link, so the amber tag in it is no link of its own: the approval is linked from Needs
 * attention. `lastThirtyDays` is its group, null when it sent nothing, undefined when not known.
 */
function WorkflowCard({
  workflow,
  paused,
  lastThirtyDays,
}: {
  workflow: WorkflowSummary;
  /** Whether its sending is paused, its own or all of the project's. */
  paused: boolean;
  lastThirtyDays: MetricsGroup | null | undefined;
}) {
  const id = useId();
  // Named by the workflow's name, so a list of links tells the cards apart by their first words;
  // the rest describes it, the ID first, as two workflows can share a name.
  return (
    <Link
      className="continue-card"
      to={workflowPath(workflow.id)}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-id ${id}-type ${id}-version${lastThirtyDays === undefined ? "" : ` ${id}-sent`} ${id}-updated`}
    >
      <span className="continue-card-type" id={`${id}-type`}>
        <span className="muted">Workflow</span>{" "}
        <span className="continue-card-state">
          <WorkflowStatus status={workflow.status} />
          {paused ? <span>Sending paused</span> : null}
        </span>
      </span>
      <span className="continue-card-name" id={`${id}-name`}>
        <AuthorText>{workflow.name}</AuthorText>
      </span>
      <span id={`${id}-id`}>
        <AuthorId>{workflow.id}</AuthorId>
      </span>
      <span className="continue-card-version" id={`${id}-version`}>
        <VersionLine workflow={workflow} />
      </span>
      {lastThirtyDays === undefined ? null : (
        <span className="numeric" id={`${id}-sent`}>
          {`${LAST_THIRTY_DAYS_WORDS}: ${
            lastThirtyDays === null || lastThirtyDays.sent === 0
              ? "none sent"
              : `${formatCount(lastThirtyDays.sent)} sent, ${formatCount(lastThirtyDays.rates.delivery.count)} delivered`
          }`}
        </span>
      )}
      <span className="muted numeric" id={`${id}-updated`}>
        Updated {formatDateTime(workflow.updatedAt)}
      </span>
    </Link>
  );
}

/**
 * The card's versions side by side (DESIGN.md): the live one, then the latest when it is not
 * live, as the amber tag while it awaits approval. A stopped workflow has no version live.
 */
function VersionLine({ workflow }: { workflow: WorkflowSummary }) {
  const { latestVersion, liveVersion, pendingApproval, status } = workflow;
  const live = status === "active" ? liveVersion : null;
  const latest =
    pendingApproval !== null ? (
      <span className="waiting">v{pendingApproval.version} awaiting approval</span>
    ) : latestVersion !== liveVersion ? (
      <span className="muted">v{latestVersion} not live</span>
    ) : null;
  if (live === null) {
    // Stopped on its latest version: the status says so, and nothing is live.
    return latest ?? <span className="muted">v{latestVersion}</span>;
  }
  if (latest === null) return <>v{live} live</>;
  return (
    <>
      v{live} live · {latest}
    </>
  );
}
