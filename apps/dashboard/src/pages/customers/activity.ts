// SPDX-License-Identifier: AGPL-3.0-only
import type { Message, TrackedEvent } from "../../project/project-client";

// A customer's activity (DESIGN.md, "Customer"): their messages and their events in one list,
// newest first. No action lists them together, so the page reads both lists a page at a time
// and merges them. A row is placed only when every row newer than it has been read: a message
// is listed by its creation and an event by its arrival, each newest first, so a list with more
// to read can still hold rows as new as its oldest row read so far, and no row of the other list
// older than that may be placed above them.

/** One row: a message at its creation, or an event at its arrival. */
export type ActivityEntry =
  | { kind: "message"; at: number; message: Message }
  | { kind: "event"; at: number; event: TrackedEvent };

/** The rows of a list read so far, in the API's order, and whether it has more to read. */
export interface ReadSoFar<T> {
  items: readonly T[];
  hasMore: boolean;
}

/** The customer's two lists, each as read so far, by the source it lists. */
export interface ActivitySources {
  messages: ReadSoFar<Message>;
  events: ReadSoFar<TrackedEvent>;
}

export type ActivitySource = keyof ActivitySources;

const SOURCES: readonly ActivitySource[] = ["messages", "events"];

/** Each list's rows as entries, at their own time. */
function entries(sources: ActivitySources): Record<ActivitySource, ActivityEntry[]> {
  return {
    messages: sources.messages.items.map((message) => ({
      kind: "message",
      at: message.createdAt,
      message,
    })),
    events: sources.events.items.map((event) => ({ kind: "event", at: event.receivedAt, event })),
  };
}

/**
 * The newest a row not read yet of `source` can be: its oldest row read so far while it has
 * more (anything, when none is read), and nothing once it is read to its end.
 */
function frontier(
  sources: ActivitySources,
  read: Record<ActivitySource, ActivityEntry[]>,
  source: ActivitySource,
): number {
  if (!sources[source].hasMore) return -Infinity;
  return read[source].at(-1)?.at ?? Infinity;
}

/**
 * The rows whose place is known, newest first: each list in its own order, merged by time, a
 * message before an event of the same instant (it is created after the event that started its
 * run). A row is placed only while it is newer than the newest row the other list may still
 * hold; one of the same instant waits, as that list may hold more of it.
 */
export function placedActivity(sources: ActivitySources): ActivityEntry[] {
  const read = entries(sources);
  const placed: ActivityEntry[] = [];
  const next: Record<ActivitySource, number> = { messages: 0, events: 0 };
  for (;;) {
    const message = read.messages[next.messages];
    const event = read.events[next.events];
    if (message === undefined && event === undefined) return placed;
    const source: ActivitySource =
      event === undefined || (message !== undefined && message.at >= event.at)
        ? "messages"
        : "events";
    const entry = read[source][next[source]]!;
    const other: ActivitySource = source === "messages" ? "events" : "messages";
    if (!(entry.at > frontier(sources, read, other))) return placed;
    placed.push(entry);
    next[source] += 1;
  }
}

/**
 * The lists Load more reads next: of those with more, the one whose oldest row read is the
 * newest, since it holds back the rows of the other; both when the two are of the same instant.
 */
export function sourcesToRead(sources: ActivitySources): ActivitySource[] {
  const read = entries(sources);
  const open = SOURCES.filter((source) => sources[source].hasMore);
  const newest = Math.max(...open.map((source) => frontier(sources, read, source)));
  return open.filter((source) => frontier(sources, read, source) === newest);
}
