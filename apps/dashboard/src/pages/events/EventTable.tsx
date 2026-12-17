// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useState, type ReactNode } from "react";
import { LoadMore, type PagedList } from "../../project/paged-list";
import type { TrackedEvent } from "../../project/project-client";
import { formatDateTime } from "../../ui/format";
import { Table } from "../../ui/Table";
import { AuthorText, RawJson } from "../../workflows";
import { Button } from "../../ui/Button";
import { EventWorkflowUses } from "./EventWorkflowUses";
import { CustomerLink } from "../customers/CustomerLink";

/** The longest properties JSON `events.list` shows (EVENT_PROPERTIES_VIEW_LIMIT in core). */
const PROPERTIES_LIMIT = 2_048;

/** The line under a list of events, some of whose properties `events.list` left out. */
export const PROPERTIES_OMITTED = `Properties longer than ${PROPERTIES_LIMIT.toLocaleString("en-US")} characters are not listed.`;

/**
 * Events, newest first, a page at a time: the name and properties the app sent,
 * the customer (linked), and when it arrived.
 */
export function EventTable({
  caption,
  events,
  empty,
}: {
  caption: string;
  events: PagedList<TrackedEvent>;
  empty: ReactNode;
}) {
  const detailId = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = events.items.find((event) => event.id === selectedId);
  const columns = ["Event", "Customer", "Received", "Properties", "Workflow uses"];
  return (
    <div className="stack-tight">
      <Table
        stackWhenNarrow
        caption={caption}
        columns={columns}
        rowKeys={events.items.map((event) => event.id)}
        rows={events.items.map((event) => [
          <AuthorText among="author-values" mono>
            {event.name}
          </AuthorText>,
          <CustomerLink id={event.customerId} />,
          <span className="numeric">{formatDateTime(event.receivedAt)}</span>,
          <Properties event={event} />,
          <Button
            type="button"
            size="small"
            aria-label={"View workflow uses of " + event.name}
            aria-expanded={selectedId === event.id}
            aria-controls={selectedId === event.id ? detailId : undefined}
            onClick={() => setSelectedId(selectedId === event.id ? null : event.id)}
          >
            View uses
          </Button>,
        ])}
        empty={empty}
      />
      {events.items.some((event) => event.propertiesOmitted) ? (
        <p className="muted">{PROPERTIES_OMITTED}</p>
      ) : null}
      {selected ? <EventWorkflowUses key={selected.id} id={detailId} event={selected} /> : null}
      <LoadMore list={events} noun={["event", "events"]} />
    </div>
  );
}

/** An event's properties, folded, or that they were too large to list. */
function Properties({ event }: { event: TrackedEvent }) {
  if (event.propertiesOmitted || event.properties === null) {
    return <span className="muted">Too large to show</span>;
  }
  const count = Object.keys(event.properties).length;
  if (count === 0) return <span className="muted">None</span>;
  return (
    <RawJson
      summary={count === 1 ? "1 property" : `${count} properties`}
      value={event.properties}
    />
  );
}
