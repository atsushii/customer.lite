// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  placedActivity,
  sourcesToRead,
  type ActivitySources,
} from "../src/pages/customers/activity";
import type { Message, TrackedEvent } from "../src/project/project-client";
import { DELIVERED, SIGNUP } from "./customer-fixtures";

function message(id: string, at: number): Message {
  return { ...DELIVERED, id, createdAt: at, updatedAt: at };
}

function event(id: string, at: number): TrackedEvent {
  return { ...SIGNUP, id, receivedAt: at };
}

function lists(
  messages: Message[],
  events: TrackedEvent[],
  more: { messages?: boolean; events?: boolean } = {},
): ActivitySources {
  return {
    messages: { items: messages, hasMore: more.messages === true },
    events: { items: events, hasMore: more.events === true },
  };
}

const ids = (read: ActivitySources) =>
  placedActivity(read).map((entry) =>
    entry.kind === "message" ? entry.message.id : entry.event.id,
  );

describe("The customer's activity", () => {
  it("merges the messages and the events, newest first, each by its own time", () => {
    const read = lists(
      [message("m3", 30), message("m1", 10)],
      [event("e4", 40), event("e2", 20), event("e0", 0)],
    );
    expect(ids(read)).toEqual(["e4", "m3", "e2", "m1", "e0"]);
    expect(placedActivity(read).map((entry) => entry.at)).toEqual([40, 30, 20, 10, 0]);
  });

  it("keeps each list's own order, and puts a message before an event of the same instant", () => {
    // A message is created after the event that started its run, so at the same millisecond the
    // message is taken as the newer; each list's order between its own rows is the API's.
    const read = lists([message("mb", 10), message("ma", 10)], [event("e", 10)]);
    expect(ids(read)).toEqual(["mb", "ma", "e"]);
  });

  // A row shown above another must be newer than every row not read yet.
  it("shows no row older than the oldest read of a list that has more", () => {
    const read = lists(
      [message("m50", 50), message("m20", 20)],
      [event("e40", 40), event("e30", 30), event("e10", 10)],
      { messages: true },
    );
    // Messages after m20 can be as new as 20: e10 cannot be placed yet, and m20 is the
    // messages' own oldest, so it is placed.
    expect(ids(read)).toEqual(["m50", "e40", "e30", "m20"]);
  });

  it("holds a row of the same instant as the other list's oldest read, which may have more of it", () => {
    const read = lists([message("m20", 20)], [event("e30", 30), event("e20", 20)], {
      messages: true,
    });
    expect(ids(read)).toEqual(["e30", "m20"]);
    const both = lists([message("m20", 20)], [event("e20", 20)], {
      messages: true,
      events: true,
    });
    expect(ids(both)).toEqual([]);
  });

  it("places nothing from a list while the other has more and none of its rows read", () => {
    expect(ids(lists([message("m", 10)], [], { events: true }))).toEqual([]);
  });

  it("places every row once neither list has more", () => {
    expect(ids(lists([message("m", 1)], [event("e", 2)]))).toEqual(["e", "m"]);
    expect(ids(lists([], []))).toEqual([]);
  });

  describe("which list Load more reads", () => {
    it("reads the list whose oldest row read is the newest, as it holds back the others", () => {
      const read = lists([message("m", 50)], [event("e", 10)], { messages: true, events: true });
      expect(sourcesToRead(read)).toEqual(["messages"]);
      const events = lists([message("m", 5)], [event("e", 10)], {
        messages: true,
        events: true,
      });
      expect(sourcesToRead(events)).toEqual(["events"]);
    });

    it("reads both when their oldest rows read are of the same instant", () => {
      const read = lists([message("m", 10)], [event("e", 10)], { messages: true, events: true });
      expect(sourcesToRead(read)).toEqual(["messages", "events"]);
    });

    it("reads only a list that has more", () => {
      expect(sourcesToRead(lists([message("m", 1)], [event("e", 50)], { messages: true }))).toEqual(
        ["messages"],
      );
      expect(sourcesToRead(lists([], []))).toEqual([]);
    });

    it("reads a list that has more and no row read first", () => {
      expect(
        sourcesToRead(lists([message("m", 10)], [], { messages: true, events: true })),
      ).toEqual(["events"]);
    });
  });
});
