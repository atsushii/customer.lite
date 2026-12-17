// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { mcpOAuthOn } from "../mcp-oauth";
import { NoProject } from "../project/NoProject";
import { MAX_PAGE, type Sending, type WorkflowSummary } from "../project/project-client";
import { awaitingApproval } from "../project/awaiting-approval";
import { pausedWorkflows, type PausedWorkflow } from "../project/paused-workflows";
import type { ProjectRead, ProjectReadHandle } from "../project/project-read";
import { readRefusal } from "../project/refusals";
import { Button } from "../ui/Button";
import { formatDateTime } from "../ui/format";
import { ErrorState, LoadingState } from "../ui/states";
import { AuthorId, AuthorText } from "../workflows";
import { useCurrentWorkspace } from "../workspaces/current-workspace";
import { workflowPath } from "./workflows/paths";
import { PendingApprovalTag } from "./workflows/PendingApprovalTag";

type ProjectPause = Sending["paused"];

/**
 * Needs attention (DESIGN.md, "Overview"): what waits on a person, first on the home. All of the
 * project's sending paused (`sending.get`), each workflow whose own sending is paused, and each
 * version awaiting approval, from the Overview's read of the workflows: it reads as the Workflows
 * page does, so it never shows another workspace's. The two reads stand apart: the workflows'
 * loading and failure are this section's, with the page's one alert, and a pause of all sending
 * that was read stays above them; `sending.get` loads and fails quietly, with its own Try again,
 * and what the workflows say stays. Nothing here pauses, resumes or approves.
 */
export function NeedsAttention({
  progress,
  reload,
  sending,
  projectPause,
}: {
  progress: ProjectRead<{ workflows: WorkflowSummary[] }>;
  reload: () => void;
  sending: ProjectReadHandle<Sending>;
  /** All of the project's sending paused, as the Overview read it; null when not, or not known. */
  projectPause: ProjectPause;
}) {
  // Once `sending.get` has answered or failed, a read again (its Try again) keeps what is shown:
  // the line that nothing waits, and the Try again that has the focus.
  const [sendingSettled, setSendingSettled] = useState(false);
  if (!sendingSettled && sending.state.status !== "loading") setSendingSettled(true);
  if (progress.status === "no-project") return <NoProject />;
  let shown: ReactNode;
  if (progress.status === "ready") {
    const { workflows } = progress.data;
    const { waiting, readAll } = awaitingApproval(workflows);
    const paused = pausedWorkflows(workflows);
    if (projectPause === null && paused.length === 0 && waiting.length === 0) {
      // Until `sending.get` answered or failed, no line says that nothing waits: it may be paused.
      if (!sendingSettled) return <LoadingState label="Loading what needs attention" />;
      shown = (
        <p className="muted">
          {readAll
            ? "No version is waiting for approval."
            : `None of the ${MAX_PAGE} most recently updated workflows has a version waiting for approval or its sending paused. Older workflows are not read here.`}{" "}
          When a version that sends email is made live while send approval is on, its workflow
          appears here until an approver decides from the link they are sent.
        </p>
      );
    } else {
      shown = (
        <AttentionPanel
          projectPause={projectPause}
          paused={paused}
          waiting={waiting}
          readAll={readAll}
        />
      );
    }
  } else {
    // A pause of all sending already read stays above the workflows' loading or failure.
    shown = (
      <>
        {projectPause === null ? null : (
          <AttentionPanel projectPause={projectPause} paused={[]} waiting={[]} readAll />
        )}
        {progress.status === "loading" ? (
          <LoadingState label="Loading what needs attention" />
        ) : (
          <ErrorState title="Could not load what needs attention" onRetry={reload}>
            {readRefusal(progress.code)}
          </ErrorState>
        )}
      </>
    );
  }
  return (
    <div className="stack-tight">
      {shown}
      <SendingLine sending={sending} again={sendingSettled && sending.state.status === "loading"} />
    </div>
  );
}

/**
 * What is not known of the pause of all sending: still read, or not read, with Try again, which
 * stays in place while it reads again. Nothing once it is read. A muted status, not an alert: the
 * rows above it stand without it.
 */
function SendingLine({
  sending,
  again,
}: {
  sending: ProjectReadHandle<Sending>;
  /** Whether it reads again after it failed. */
  again: boolean;
}) {
  const { state } = sending;
  // No project for `sending.get` (one created or gone between the reads): the workflows' read says
  // what there is, and no project has a pause.
  if (state.status === "no-project") return null;
  if (state.status === "ready" || (state.status === "loading" && !again)) {
    return state.status === "loading" ? (
      <p className="muted" role="status">
        Reading whether all of the project&apos;s sending is paused…
      </p>
    ) : null;
  }
  return (
    <div className="stack-tight">
      <p className="muted" role="status">
        {state.status === "error"
          ? `Could not read whether all of the project's sending is paused. ${readRefusal(state.code)}`
          : "Reading again whether all of the project's sending is paused…"}
      </p>
      <div>
        <Button onClick={sending.reload}>Try again</Button>
      </div>
    </div>
  );
}

/** What waits on a person, boxed as the page's one panel: the pauses, then the approvals. */
function AttentionPanel({
  projectPause,
  paused,
  waiting,
  readAll,
}: {
  projectPause: ProjectPause;
  paused: PausedWorkflow[];
  waiting: ReturnType<typeof awaitingApproval>["waiting"];
  readAll: boolean;
}) {
  return (
    <div className="attention-panel">
      {projectPause !== null || paused.length > 0 ? (
        <PausedSending projectPause={projectPause} workflows={paused} />
      ) : null}
      {waiting.length === 0 ? null : (
        <ul className="ruled-list review-list" aria-label="Workflows awaiting approval">
          {waiting.map(({ workflow, approval }) => (
            <li key={workflow.id} className="review-row">
              <WorkflowName workflow={workflow}>
                {workflow.latestVersion === workflow.liveVersion ? null : (
                  <span className="muted">v{workflow.latestVersion} is not live</span>
                )}
              </WorkflowName>
              <PendingApprovalTag workflowId={workflow.id} approval={approval} />
            </li>
          ))}
        </ul>
      )}
      {readAll ? null : (
        <p className="muted">
          {`Only the ${MAX_PAGE} most recently updated workflows are read. A pending approval or a pause on an older workflow is not shown here.`}
        </p>
      )}
    </div>
  );
}

/** A workflow as the rows name it: its name, linking to it, and its ID, as two may share a name. */
function WorkflowName({ workflow, children }: { workflow: WorkflowSummary; children?: ReactNode }) {
  return (
    <span className="review-workflow">
      <Link className="workflow-name" to={workflowPath(workflow.id)}>
        <AuthorText>{workflow.name}</AuthorText>
      </Link>
      <AuthorId>{workflow.id}</AuthorId>
      {children}
    </span>
  );
}

/**
 * The pauses: all of the project's sending first, then each workflow's own. Since when, not by
 * whom: Recent changes says who. Who may resume follows how the assistant connects: a project API
 * key may do everything (`apiKeys.create`), while a sign-in (ADR 0051) acts with its user's role
 * and the scopes they allowed, and `sending.resume` and `workflows.resume` need an admin's.
 */
function PausedSending({
  projectPause,
  workflows,
}: {
  projectPause: ProjectPause;
  workflows: PausedWorkflow[];
}) {
  const admin = useCurrentWorkspace().role === "admin";
  const signIn = mcpOAuthOn();
  const actions = (
    <>
      (<span className="mono">sending.resume</span>, <span className="mono">workflows.resume</span>)
    </>
  );
  return (
    <>
      <ul className="ruled-list pause-list" aria-label="Paused sending">
        {projectPause === null ? null : (
          <li className="pause-row">
            <span>
              <span className="pause-what">All sending is paused</span>{" "}
              <span className="muted numeric">since {formatDateTime(projectPause.at)}</span>
            </span>
          </li>
        )}
        {workflows.map(({ workflow, pause }) => (
          <li key={workflow.id} className="pause-row">
            <WorkflowName workflow={workflow} />{" "}
            <span>
              <span className="pause-what">Sending paused</span>{" "}
              <span className="muted numeric">since {formatDateTime(pause.at)}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="muted">
        Paused messages wait, and any still waiting 72 hours after they first waited are skipped.{" "}
        {signIn && !admin ? (
          <>An admin resumes sending when it is safe {actions}.</>
        ) : (
          <>
            Ask your assistant to resume sending when it is safe {actions}
            {signIn ? "; it needs the admin access you can allow when you connect it." : "."}
          </>
        )}
      </p>
    </>
  );
}
