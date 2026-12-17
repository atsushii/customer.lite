// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { LoadMore, usePagedList, type PagedList } from "../../project/paged-list";
import type { Message, Page, TrackedEvent } from "../../project/project-client";
import { Button } from "../../ui/Button";
import { formatDateTime } from "../../ui/format";
import { EmptyState } from "../../ui/states";
import { AuthorText, RawJson } from "../../workflows";
import { PROPERTIES_OMITTED } from "../events/EventTable";
import { strongestEngagement } from "../messages/message-codes";
import { messagesPath } from "../messages/message-list-link";
import { EngagementNote, EngagementWords } from "../messages/message-status";
import { listedMessageVerdict, VerdictWords } from "../messages/message-verdict";
import { workflowVersionPath } from "../workflows/paths";
import {
  sourcesToRead,
  placedActivity,
  type ActivityEntry,
  type ActivitySources,
} from "./activity";

/** The first page of the customer's messages and of their events. */
export interface ActivityFirstPages {
  messages: Page<Message>;
  events: Page<TrackedEvent>;
}

/** How each list's next page is read, from the cursor of the page before. */
export interface ActivityReads {
  messages: (cursor: string) => Promise<Page<Message>>;
  events: (cursor: string) => Promise<Page<TrackedEvent>>;
}

/** The activity as a paged list, with what it has read that is not placed yet. */
export interface ActivityList extends PagedList<ActivityEntry> {
  /** How many of the customer's messages have been read, placed or not. */
  messagesRead: number;
  messages: PagedList<Message>;
  /** How many rows read wait for newer ones not read yet before they can be placed. */
  waiting: number;
}

/**
 * The customer's activity as one list read a page at a time: each of the two lists is read as
 * `usePagedList` reads one, which keeps each page that arrives, drops an answer for first pages
 * since replaced and reads a refusal's cause again; the rows are those `placedActivity` can
 * place. Load more reads the lists `sourcesToRead` names: a list whose read failed keeps its
 * oldest row, so it is named again. `added` counts the rows the last Load more placed, and is
 * null while it reads or after it failed.
 */
export function useActivity(first: ActivityFirstPages, reads: ActivityReads): ActivityList {
  const messages = usePagedList(first.messages, reads.messages);
  const events = usePagedList(first.events, reads.events);
  // Each paged list is its rows read so far and whether it has more.
  const sources: ActivitySources = { messages, events };
  const placed = placedActivity(sources);
  const both = [messages, events];
  const status = both.some((list) => list.status === "loading")
    ? "loading"
    : both.some((list) => list.status === "error")
      ? "error"
      : "idle";

  // How many rows were placed when Load more was last pressed, for these first pages.
  const [pressed, setPressed] = useState<{ first: ActivityFirstPages; placed: number | null }>({
    first,
    placed: null,
  });
  let before = pressed.placed;
  if (pressed.first !== first) {
    before = null;
    setPressed({ first, placed: null });
  }

  function loadMore() {
    if (status === "loading") return;
    const toRead = sourcesToRead(sources);
    if (toRead.length === 0) return;
    setPressed({ first, placed: placed.length });
    for (const list of toRead) (list === "messages" ? messages : events).loadMore();
  }

  return {
    items: placed,
    hasMore: messages.hasMore || events.hasMore,
    added: status === "idle" && before !== null ? placed.length - before : null,
    status,
    code: both.find((list) => list.status === "error")?.code ?? null,
    loadMore,
    messagesRead: messages.items.length,
    messages,
    waiting: messages.items.length + events.items.length - placed.length,
  };
}

/**
 * The customer's messages and events in one list, newest first, a sentence each with its time
 * at the row's end; Load more under it, and the way to the customer's messages on Messages.
 */
export function CustomerActivity({
  customerId,
  activity,
  trace,
}: {
  trace: (eventId: string) => ReactNode;
  customerId: string;
  activity: ActivityList;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  // With none left to read every row read is placed, so the customer has none.
  if (activity.items.length === 0 && !activity.hasMore) {
    return (
      <EmptyState title="No activity yet" action={<Link to="/workflows">All workflows</Link>}>
        A message appears here when a live workflow sends to this customer, or skips them, and an
        event when your app records one with <code>events.track</code>.
      </EmptyState>
    );
  }
  return (
    <div className="stack-tight">
      {activity.messagesRead > 0 ? (
        <p className="muted activity-messages">
          <Link to={messagesPath({ customerId })}>List this customer&apos;s messages</Link> to
          filter them by state, workflow or period.
        </p>
      ) : null}
      {activity.items.length > 0 ? (
        <ul className="ruled-list activity-list" aria-label="Activity">
          {activity.items.map((entry) => (
            <ActivityRow
              key={entry.kind === "message" ? `m:${entry.message.id}` : `e:${entry.event.id}`}
              entry={entry}
              trace={
                entry.kind === "event" ? (
                  <>
                    <Button
                      size="small"
                      aria-label={`${selected === entry.event.id ? "Hide trace" : "Trace runs"} for event ${entry.event.id}`}
                      aria-expanded={selected === entry.event.id}
                      onClick={() =>
                        setSelected(selected === entry.event.id ? null : entry.event.id)
                      }
                    >
                      {selected === entry.event.id ? "Hide trace" : "Trace runs"}
                    </Button>
                    {selected === entry.event.id ? (
                      <section aria-label="Event trace">{trace(entry.event.id)}</section>
                    ) : null}
                  </>
                ) : null
              }
            />
          ))}
        </ul>
      ) : null}
      <EngagementNote
        messages={activity.items.flatMap((entry) =>
          entry.kind === "message" ? [entry.message] : [],
        )}
      />
      {activity.items.some((entry) => entry.kind === "event" && entry.event.propertiesOmitted) ? (
        <p className="muted">{PROPERTIES_OMITTED}</p>
      ) : null}
      {activity.waiting > 0 ? (
        <p className="muted">
          {`${activity.waiting} older ${activity.waiting === 1 ? "entry is" : "entries are"} read but not shown yet: newer ones not read yet may come before ${activity.waiting === 1 ? "it" : "them"}. Load more reads ${activity.waiting === 1 ? "it" : "them"}.`}
        </p>
      ) : null}
      <div id="customer-activity-pages" tabIndex={-1}>
        <LoadMore
          list={activity}
          noun={["entry", "entries"]}
          afterEmptyPage={() =>
            "No new entry could be placed yet: the next ones share their time with entries not read yet."
          }
        />
      </div>
    </div>
  );
}

function ActivityRow({ entry, trace }: { entry: ActivityEntry; trace: ReactNode }) {
  return (
    <li className="activity-row">
      <div className="activity-what">
        {entry.kind === "message" ? (
          <MessageSentence message={entry.message} />
        ) : (
          <EventSentence event={entry.event} />
        )}
      </div>
      <time className="activity-when muted" dateTime={new Date(entry.at).toISOString()}>
        {formatDateTime(entry.at)}
      </time>
      {trace ? <div className="event-trace">{trace}</div> : null}
    </li>
  );
}

/**
 * "Message from send-welcome in welcome v3 · Delivered": the message linked to its page, its
 * step to that step of the version its run pinned, the workflow to that version, and the
 * verdict of its page. No punctuation follows a tinted ID.
 */
function MessageSentence({ message }: { message: Message }) {
  const { workflowId, version, stepId } = message;
  const step = <AuthorText mono>{stepId}</AuthorText>;
  return (
    <p>
      <Link to={`/messages/${encodeURIComponent(message.id)}`}>
        {/* Every row's link says "Message": its name adds the time and the step, as the Messages
            table's does, so two messages of the same minute from different steps differ. */}
        <span className="activity-kind" aria-hidden="true">
          Message
        </span>
        <span className="visually-hidden">{`Message of ${formatDateTime(message.createdAt)}, step ${stepId}`}</span>
      </Link>{" "}
      from{" "}
      {workflowId === null || version === null ? (
        <>{step} of a workflow not recorded</>
      ) : (
        <>
          <Link to={workflowVersionPath(workflowId, version, stepId)}>{step}</Link> in{" "}
          <Link to={workflowVersionPath(workflowId, version)}>
            <AuthorText mono>{workflowId}</AuthorText>{" "}
            <span className="mono numeric">{`v${version}`}</span>
          </Link>
        </>
      )}{" "}
      · <VerdictWords verdict={listedMessageVerdict(message)} />
      {strongestEngagement(message.facts) === null ? null : (
        <>
          {" "}
          <span aria-hidden="true">·</span>{" "}
          <EngagementWords facts={message.facts} className="activity-engagement" />
        </>
      )}
    </p>
  );
}

/** "Event signup.completed received", with its properties folded under the sentence. */
function EventSentence({ event }: { event: TrackedEvent }) {
  const name = (
    <>
      <span className="activity-kind">Event</span> <AuthorText mono>{event.name}</AuthorText>
    </>
  );
  if (event.propertiesOmitted || event.properties === null) {
    return <p>{name} received; its properties are too large to show</p>;
  }
  const count = Object.keys(event.properties).length;
  if (count === 0) return <p>{name} received with no properties</p>;
  return (
    <>
      <p>{name} received</p>
      <RawJson
        summary={count === 1 ? "1 property" : `${count} properties`}
        value={event.properties}
      />
    </>
  );
}
