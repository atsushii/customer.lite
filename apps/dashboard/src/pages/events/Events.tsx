// SPDX-License-Identifier: AGPL-3.0-only
import { usePagedList } from "../../project/paged-list";
import { NoProject } from "../../project/NoProject";
import type { Page, ProjectClient, TrackedEvent } from "../../project/project-client";
import { type ProjectAnswer, useProjectClient, useProjectRead } from "../../project/project-read";
import { Refresh } from "../../project/Refresh";
import { readRefusal } from "../../project/refusals";
import { PageHeader } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { EventTable } from "./EventTable";

const listEvents = (client: ProjectClient, projectId: string) => client.listEvents(projectId, {});

/** The events the app tracked in this workspace's project, newest first. */
export function Events() {
  const { state, reload, refresh } = useProjectRead("events", listEvents);
  return (
    <>
      <PageHeader title="Events" />
      {state.status === "loading" ? <LoadingState label="Loading the events" /> : null}
      {state.status === "error" ? (
        <ErrorState title="Could not load the events" onRetry={reload}>
          {readRefusal(state.code)}
        </ErrorState>
      ) : null}
      {state.status === "no-project" ? <NoProject /> : null}
      {state.status === "ready" ? <EventList answer={state} onRefresh={refresh} /> : null}
    </>
  );
}

function EventList({
  answer,
  onRefresh,
}: {
  answer: ProjectAnswer<Page<TrackedEvent>>;
  onRefresh: () => void;
}) {
  const client = useProjectClient();
  const events = usePagedList(answer.data, (cursor) =>
    client.listEvents(answer.projectId, { cursor }),
  );
  return (
    <div className="stack-tight">
      <Refresh answer={answer} onRefresh={onRefresh} what="events" />
      <EventTable
        caption="Events"
        events={events}
        empty={
          <EmptyState title="No events yet">
            Your app records events with <code>events.track</code>, after it adds the customer.
          </EmptyState>
        }
      />
    </div>
  );
}
