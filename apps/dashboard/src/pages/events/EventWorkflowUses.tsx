// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { LoadMore, usePagedList } from "../../project/paged-list";
import type {
  Page,
  ProjectClient,
  TrackedEvent,
  WorkflowSummary,
} from "../../project/project-client";
import { useProjectClient, useProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { formatDateTime } from "../../ui/format";
import { ErrorState, LoadingState } from "../../ui/states";
import { workflowTriggerPath } from "../workflows/paths";

type VersionUse = { version: number; label: string };
interface WorkflowUse {
  id: string;
  name: string;
  versions: VersionUse[];
  incomplete: boolean;
}

async function versionsUsing(
  client: ProjectClient,
  projectId: string,
  workflow: WorkflowSummary,
  eventName: string,
): Promise<WorkflowUse> {
  const versions: VersionUse[] = [];
  const live =
    workflow.status === "stopped" ? "Stopped" : workflow.paused ? "Sending paused" : "Live";
  const result = { id: workflow.id, name: workflow.name, versions, incomplete: false };
  if (workflow.trigger.type === "event" && workflow.trigger.event === eventName) {
    versions.push({
      version: workflow.latestVersion,
      label: workflow.latestVersion === workflow.liveVersion ? live : "Draft",
    });
  }
  if (workflow.liveVersion !== null && workflow.liveVersion !== workflow.latestVersion) {
    try {
      const { definition } = await client.getWorkflowVersion(
        projectId,
        workflow.id,
        workflow.liveVersion,
      );
      if (definition.trigger.type === "event" && definition.trigger.event === eventName)
        versions.push({ version: workflow.liveVersion, label: live });
    } catch {
      result.incomplete = true;
    }
  }
  return result;
}

async function readUses(
  client: ProjectClient,
  projectId: string,
  eventName: string,
  cursor?: string,
): Promise<Page<WorkflowUse>> {
  const page = await client.listWorkflowPage(projectId, cursor);
  const items: WorkflowUse[] = [];
  // Limit concurrent reads when the latest saved version differs from the published one.
  for (let start = 0; start < page.items.length; start += 5) {
    items.push(
      ...(await Promise.all(
        page.items
          .slice(start, start + 5)
          .map((workflow) => versionsUsing(client, projectId, workflow, eventName)),
      )),
    );
  }
  return { items, nextCursor: page.nextCursor };
}

export function EventWorkflowUses({ event, id }: { event: TrackedEvent; id: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const { state, reload } = useProjectRead("event-uses:" + event.name, (client, projectId) =>
    readUses(client, projectId, event.name),
  );
  return (
    <section className="event-uses" id={id} aria-label="Workflow uses">
      <h2 ref={heading} tabIndex={-1}>
        Workflows using {event.name}
      </h2>
      <p>
        Observed for {event.customerId} on {formatDateTime(event.receivedAt)}.
      </p>
      {state.status === "loading" ? <LoadingState label="Checking workflow triggers" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not read workflow uses" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
      {state.status === "ready" ? (
        <UsesList
          first={state.data}
          projectId={state.projectId}
          eventName={event.name}
          reload={reload}
        />
      ) : null}
    </section>
  );
}

function UsesList({
  first,
  projectId,
  eventName,
  reload,
}: {
  first: Page<WorkflowUse>;
  projectId: string;
  eventName: string;
  reload: () => void;
}) {
  const client = useProjectClient();
  const list = usePagedList(first, (cursor) => readUses(client, projectId, eventName, cursor));
  const matches = list.items.flatMap((item) =>
    item.versions.map((version) => ({ ...version, id: item.id, name: item.name })),
  );
  return (
    <>
      {matches.length > 0 ? (
        <ul>
          {matches.map((match) => (
            <li key={match.id + ":" + match.version}>
              <Link to={workflowTriggerPath(match.id, match.version)}>
                {match.name} · {match.label} v{match.version}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {list.hasMore
            ? "No matching workflows in the pages checked."
            : "No matching workflows found."}
        </p>
      )}
      {list.items.some((item) => item.incomplete) ? (
        <>
          <p>Some published versions could not be read.</p>
          <Button onClick={reload}>Check workflows again</Button>
        </>
      ) : null}
      {list.hasMore || list.added !== null ? (
        <LoadMore list={list} noun={["workflow", "workflows"]} />
      ) : null}
    </>
  );
}
