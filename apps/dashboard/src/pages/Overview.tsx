// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState } from "react";
import { useLastThirtyDays } from "../metrics/last-thirty-days";
import type { Page, ScheduleFailure, WorkflowSummary } from "../project/project-client";
import { awaitingApproval } from "../project/awaiting-approval";
import { useProjectRead, type ProjectRead, type ProjectReadHandle } from "../project/project-read";
import { PageHeader, Section } from "../ui/layout";
import { useCurrentWorkspace, useWorkspacesClient } from "../workspaces/current-workspace";
import { rereadAfter } from "../workspaces/reread";
import { isActiveKey } from "../workspaces/workspaces-client";
import { keyLabel } from "./api-keys/key-label";
import { ScheduleFailures } from "./ScheduleFailures";
import { NeedsAttention } from "./NeedsAttention";
import { OverviewSending, type WorkflowNames } from "./OverviewSending";
import { OverviewFirstEmail } from "./OverviewFirstEmail";
import { RecentChanges } from "./RecentChanges";
import { RecentWorkflows } from "./RecentWorkflows";
import { YourAssistant } from "./YourAssistant";

/** What the Overview reads of the project of the workspace on screen. */
interface ProjectProgress {
  workflows: WorkflowSummary[];
  failures: Page<ScheduleFailure>;
  /**
   * Whether the project has an API key that authenticates; null for a member, since only
   * an admin may list keys (`apiKeys.list`) and a member's page lists none, and when they could
   * not be listed.
   */
  hasActiveKey: boolean | null;
  /** Each key's label by ID, for Recent changes; null for a member, as `hasActiveKey`. */
  keyLabels: ReadonlyMap<string, string> | null;
}

/**
 * The project's workflows and, for an admin, whether it has an active key and each key's label: one
 * read, so one failure is one alert and one Try again. A change of role reads again. The keys only
 * add to the page, so a failure to list them leaves the workflows standing, with nothing said of
 * the keys; a refusal still fails the read, so the workspaces are read again and the role with them.
 */
function useProjectProgress(): ProjectReadHandle<ProjectProgress> {
  const { role } = useCurrentWorkspace();
  const workspaces = useWorkspacesClient();
  return useProjectRead(`progress:${role}`, async (client, projectId) => {
    const [workflows, failures, keys] = await Promise.all([
      client.listWorkflows(projectId),
      client.listScheduleFailures(projectId),
      role === "admin"
        ? workspaces.listApiKeys(projectId).catch((error: unknown) => {
            if (rereadAfter(error) !== null) throw error;
            return null;
          })
        : null,
    ]);
    return keys === null
      ? { workflows, failures, hasActiveKey: null, keyLabels: null }
      : {
          workflows,
          failures,
          hasActiveKey: keys.some(isActiveKey),
          keyLabels: new Map(keys.map((key) => [key.id, keyLabel(key)])),
        };
  });
}

export function Overview() {
  const progress = useProjectProgress();
  const sending = useProjectRead("sending", (client, projectId) => client.getSending(projectId));
  // One read of the last 30 days, by workflow and by day: the cards' figures and Sending's.
  const lastThirtyDays = useLastThirtyDays({ groupBy: "workflow", interval: "day" });
  const names = useWorkflowNames(progress.state);
  const projectPause = sending.state.status === "ready" ? sending.state.data.paused : null;
  // While the project has nothing yet, connecting the assistant is the next thing to do, so Your
  // assistant leads the main column, as Customer.io and Loops put the first step in place of
  // the list on an empty home; then it moves beside the list, one press away.
  const nothingYet =
    progress.state.status === "no-project" ||
    (progress.state.status === "ready" && progress.state.data.workflows.length === 0);
  const firstEmail =
    progress.state.status === "ready" ? (
      <OverviewFirstEmail
        projectId={progress.state.projectId}
        projectSending={sending.state.status === "ready" && projectPause === null}
        workflows={progress.state.data.workflows}
      />
    ) : null;
  const firstBeforeAttention = nothingYet && projectPause === null;
  const assistant = (
    <Section title="Your assistant">
      <YourAssistant progress={progress.state} open={nothingYet} />
    </Section>
  );
  return (
    <>
      <PageHeader
        title="Overview"
        description={<Greeting progress={progress.state} allPaused={projectPause !== null} />}
      />
      {/* Beside each other where the page is wide (components.css), one under the other where not. */}
      <div className="overview-columns">
        <div className="overview-main">
          {firstBeforeAttention ? firstEmail : null}
          {firstBeforeAttention ? assistant : null}
          <Section title="Needs attention">
            {progress.state.status === "ready" && progress.state.data.failures.items.length > 0 && (
              <ScheduleFailures
                projectId={progress.state.projectId}
                first={progress.state.data.failures}
              />
            )}
            <NeedsAttention
              progress={progress.state}
              reload={progress.reload}
              sending={sending}
              projectPause={projectPause}
            />
          </Section>
          {firstBeforeAttention ? null : firstEmail}
          {nothingYet && !firstBeforeAttention ? assistant : null}
          <Section title="Recent workflows">
            <RecentWorkflows
              progress={progress.state}
              lastThirtyDays={lastThirtyDays.state}
              projectPause={projectPause}
            />
          </Section>
        </div>
        <div className="overview-side">
          {nothingYet ? null : assistant}
          <Section title="Recent changes">
            <RecentChanges
              names={names}
              // Unlike the names, the keys are not kept while progress reads again: a new role reads
              // again, and an admin's key labels must not stay on a member's page.
              keyLabels={
                progress.state.status === "loading"
                  ? "loading"
                  : progress.state.status === "ready"
                    ? progress.state.data.keyLabels
                    : null
              }
            />
          </Section>
        </div>
      </div>
      <Section title="Sending">
        <OverviewSending names={names} lastThirtyDays={lastThirtyDays} />
      </Section>
    </>
  );
}

/** "Good morning." from 5 to 12 in the browser's zone, "Good afternoon." to 18, else "Good evening.". */
function greetingAt(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning.";
  if (hour >= 12 && hour < 18) return "Good afternoon.";
  return "Good evening.";
}

/**
 * The line under the page's title: a greeting, then that all sending is paused, when `sending.get`
 * says so, and, once the workflows are read, how many versions wait for approval: what waits on a
 * person. Nothing more when none waits, or while it is not known.
 */
function Greeting({
  progress,
  allPaused,
}: {
  progress: ProjectRead<ProjectProgress>;
  allPaused: boolean;
}) {
  const said = [greetingAt(new Date().getHours())];
  if (allPaused) said.push("All sending is paused.");
  if (progress.status === "ready") {
    const { waiting, readAll } = awaitingApproval(progress.data.workflows);
    if (waiting.length > 0) {
      const count = `${readAll ? "" : "At least "}${waiting.length}`;
      said.push(
        `${count} ${waiting.length === 1 ? "version is" : "versions are"} waiting for approval.`,
      );
    }
  }
  return said.join(" ");
}

/** The workflows' names for Recent changes and Sending, from the read Needs attention shows. */
function useWorkflowNames(state: ProjectRead<ProjectProgress>): WorkflowNames {
  const workflows = state.status === "ready" ? state.data.workflows : null;
  const names = useMemo(
    () => (workflows === null ? null : new Map(workflows.map(({ id, name }) => [id, name]))),
    [workflows],
  );
  // While Needs attention reads again, the names on screen stay, so the table does not go back to
  // loading; they are "loading" only until the first answer.
  const [shown, setShown] = useState<WorkflowNames>("loading");
  if (state.status !== "loading" && shown !== names) setShown(names);
  return shown;
}
