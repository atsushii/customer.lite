// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useEffectEvent, useId, useState } from "react";
import { Link } from "react-router";
import type {
  ProjectClient,
  TrackingSettings,
  Workflow,
  WorkflowTracking,
} from "../../project/project-client";
import { useProjectClient, useProjectRead, type ProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { Section } from "../../ui/layout";
import { useCurrentWorkspace } from "../../workspaces/current-workspace";
import { useRereadAfterRefusal } from "../../workspaces/reread";
import { workspacesErrorCode } from "../../workspaces/workspaces-client";
import { SETTINGS_ID } from "./paths";
import { trackingChangeRefusal } from "./refusals";

/**
 * A workflow's settings that are not part of a version: they apply at once, with no version and
 * no approval (ADR 0046, amendment of 2026-11-23). For now its tracking; pausing and resuming
 * will join it, each as its own block under the section's line.
 */
export function WorkflowSettings({
  projectId,
  workflow,
}: {
  projectId: string;
  workflow: Workflow;
}) {
  return (
    <Section title="Settings" id={SETTINGS_ID}>
      <p>
        Not part of a version: a change applies at once, makes no new version and needs no approval.
      </p>
      <WorkflowTrackingSettings projectId={projectId} workflow={workflow} />
    </Section>
  );
}

interface Kind {
  key: keyof WorkflowTracking;
  label: string;
  /** The kind as a sentence starts it. */
  name: string;
}

const KINDS: readonly Kind[] = [
  { key: "opens", label: "Track opens", name: "Open" },
  { key: "clicks", label: "Track clicks", name: "Click" },
];

/**
 * What applies to the workflow's messages for one kind, first: the switch is on while the
 * workflow follows the project, which may itself have the kind off. Before the project's
 * settings are read, only the workflow's part.
 */
function applies(
  kind: Kind,
  workflow: WorkflowTracking,
  project: ProjectRead<TrackingSettings>,
): string {
  if (!workflow[kind.key]) return "Off for this workflow.";
  if (project.status !== "ready") return "Follows the project.";
  return project.data[kind.key]
    ? "On: follows the project."
    : `Off: the project turns ${kind.name.toLowerCase()} tracking off.`;
}

/** What a kind is now for this workflow, as a clause the caller ends. */
function changedClause(kind: Kind, on: boolean): string {
  return on
    ? `${kind.name} tracking follows the project for this workflow`
    : `${kind.name} tracking is off for this workflow`;
}

/** The workflow's open and click tracking: two switches that can only turn the project's off. */
function WorkflowTrackingSettings({
  projectId,
  workflow,
}: {
  projectId: string;
  workflow: Workflow;
}) {
  const isAdmin = useCurrentWorkspace().role === "admin";
  const client = useProjectClient();
  const reread = useRereadAfterRefusal();
  const headingId = useId();
  const adminsOnlyId = useId();
  const switchId = useId();
  const hintId = useId();
  // The project's tracking, which any member may read: what a switch that follows it means.
  const project = useProjectRead("tracking", readProjectTracking);
  // What the last change answered, or the read after one. Once there is one, it is shown over
  // the page's read of the workflow, which may have started before the change.
  const [saved, setSaved] = useState<WorkflowTracking | null>(null);
  // The page read the workflow again since this section last changed or read its tracking: the
  // section reads it once more, after the change, rather than trust either.
  const [seen, setSeen] = useState(workflow);
  const [stale, setStale] = useState(false);
  if (seen !== workflow) {
    setSeen(workflow);
    if (saved !== null) setStale(true);
  }
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [rereadFailed, setRereadFailed] = useState(false);
  const shown = saved ?? workflow.tracking;
  // The switches are held while a change is saved or the tracking is read again, so no answer
  // can arrive out of order with a change.
  const held = saving || reading;
  const readAfterPage = useEffectEvent(() => {
    setStale(false);
    void readAgain();
  });
  useEffect(() => {
    if (stale && !held) readAfterPage();
  }, [stale, held]);

  /** Reads the workflow's tracking again, after a change that may or may not have been made. */
  async function readAgain() {
    setReading(true);
    setRereadFailed(false);
    try {
      setSaved((await client.getWorkflow(projectId, workflow.id)).tracking);
    } catch (caught) {
      setRereadFailed(true);
      reread(caught);
    } finally {
      setReading(false);
    }
  }

  async function change(kind: Kind, on: boolean) {
    setSaving(true);
    setNotice("");
    setRefusal(null);
    setRereadFailed(false);
    // The other setting comes from the server, not the page, so a change made since the
    // page read it (by anyone) is kept. Two changes at the same moment can still cross.
    let current: WorkflowTracking;
    try {
      current = (await client.getWorkflow(projectId, workflow.id)).tracking;
    } catch (caught) {
      setRefusal(
        `Nothing was changed: the workflow's tracking could not be read first. ${readRefusal(workspacesErrorCode(caught))}`,
      );
      reread(caught);
      setSaving(false);
      return;
    }
    try {
      const answer = await client.setWorkflowTracking(projectId, workflow.id, {
        opens: current.opens,
        clicks: current.clicks,
        [kind.key]: on,
      });
      setSaved(answer);
      const other = KINDS.find((k) => k.key !== kind.key);
      const moved =
        other !== undefined && answer[other.key] !== shown[other.key]
          ? ` ${changedClause(other, answer[other.key])}: it was changed since this page read it.`
          : "";
      setNotice(`${changedClause(kind, answer[kind.key])}.${moved}`);
    } catch (caught) {
      const { message, unknown } = trackingChangeRefusal(caught);
      setRefusal(message);
      reread(caught, setRefusal);
      // Only a change that may have been made needs the tracking read again.
      if (unknown) await readAgain();
    } finally {
      setSaving(false);
    }
  }

  return (
    // Its own block, as Delivery's sub-sections: more space above the heading than below.
    <section className="stack-tight" aria-labelledby={headingId}>
      <h3 id={headingId}>Tracking</h3>
      <p>A change applies to messages sent from then on, including those already queued.</p>
      {isAdmin ? null : (
        <p className="muted" id={adminsOnlyId}>
          Only admins can change tracking.
        </p>
      )}
      <div aria-busy={held}>
        {KINDS.map((kind) => {
          const id = `${switchId}-${kind.key}`;
          return (
            <div className="setting" key={kind.key}>
              <div className="setting-text">
                <label htmlFor={id}>
                  <strong>{kind.label}</strong>
                </label>
                <p className="muted" id={`${hintId}-${kind.key}`}>
                  {applies(kind, shown, project.state)}
                </p>
              </div>
              <input
                id={id}
                type="checkbox"
                role="switch"
                checked={shown[kind.key]}
                disabled={!isAdmin || held}
                aria-describedby={[`${hintId}-${kind.key}`, isAdmin ? "" : adminsOnlyId]
                  .filter(Boolean)
                  .join(" ")}
                onChange={(event) => void change(kind, event.target.checked)}
              />
            </div>
          );
        })}
      </div>
      <p className="muted">
        A workflow can only turn off what its project tracks:{" "}
        <Link to="/settings/tracking">Project tracking settings</Link>. A send step can also turn
        either off for its own messages, under Tracking in the step.
      </p>
      <p className="notice" role="status">
        {notice}
      </p>
      {refusal === null ? null : (
        <p className="form-error" role="alert">
          {refusal}
        </p>
      )}
      {rereadFailed ? (
        <div className="form-error" role="alert">
          <p>
            Could not read the workflow&apos;s tracking again, so the switches may not show what the
            server has.
          </p>
          <Button size="small" onClick={() => void readAgain()}>
            Try again
          </Button>
        </div>
      ) : null}
      {project.state.status === "error" ? (
        <div className="form-error" role="alert">
          <p>
            {`Could not read the project's tracking settings, so what applies is not shown. ${readRefusal(project.state.code)}`}
          </p>
          <Button size="small" onClick={project.reload}>
            Try again
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function readProjectTracking(client: ProjectClient, projectId: string) {
  return client.getTracking(projectId);
}
