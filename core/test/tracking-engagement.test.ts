// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  classifyRecordedEngagement,
  engagementDedupeKey,
  newClickJob,
  newOpenJob,
  parseTrackingJob,
  type ClickJob,
  type EngagementWindows,
  type OpenJob,
} from "../src/tracking/engagement";

const job: ClickJob = {
  v: 1,
  kind: "click",
  eventId: "evt_1",
  projectId: "prj_1",
  messageId: "msg_1",
  linkIndex: 2,
  at: 100_000,
  class: "direct",
  reason: null,
  classifierVersion: "2026-11-22.1",
};

const open: OpenJob = {
  v: 1,
  kind: "open",
  eventId: "evt_9",
  projectId: "prj_1",
  messageId: "msg_1",
  at: 100_000,
  class: "machine",
  reason: "apple_mpp",
  classifierVersion: "2026-11-24.1",
};

const windows: EngagementWindows = { prefetchMs: 60_000, burstMs: 2_000 };
const accepted = { acceptedAt: 0, bounced: false };

describe("a tracking queue body", () => {
  it("reads a version-1 click job", () => {
    expect(parseTrackingJob(structuredClone(job))).toEqual(job);
  });

  it("reads a version-1 open job", () => {
    expect(parseTrackingJob(structuredClone(open))).toEqual(open);
  });

  it.each([
    ["another version", { ...job, v: 2 }],
    ["another kind", { ...job, kind: "view" }],
    ["a click without its link", { ...job, linkIndex: undefined }],
    ["an open with a link", { ...open, linkIndex: 0 }],
    ["an open as a click", { ...open, kind: "click" }],
    ["an extra field", { ...job, ip: "192.0.2.1" }],
    ["a missing field", { ...job, reason: undefined }],
    ["an ID with a slash", { ...job, messageId: "msg/1" }],
    ["a negative link", { ...job, linkIndex: -1 }],
    ["a fractional time", { ...job, at: 1.5 }],
    ["an unknown class", { ...job, class: "human" }],
    ["a long reason", { ...job, reason: "x".repeat(65) }],
    ["a direct click with a reason", { ...job, reason: "scanner" }],
    ["a machine click without a reason", { ...job, class: "machine", reason: null }],
    ["a proxied click without a reason", { ...job, class: "proxied", reason: null }],
    ["no classifier version", { ...job, classifierVersion: "" }],
    ["a list", [job]],
    ["nothing", null],
  ])("refuses %s", (_case, body) => {
    expect(parseTrackingJob(body)).toBeNull();
  });
});

describe("a new click job", () => {
  it("carries the click's IDs, time, and class, and nothing about the request", () => {
    expect(
      newClickJob({
        eventId: "evt_1",
        link: { projectId: "prj_1", messageId: "msg_1", linkIndex: 2 },
        at: 100_000,
        classification: { class: "direct", reason: null },
        classifierVersion: "2026-11-22.1",
      }),
    ).toEqual(job);
  });

  it("is a job the consumer reads", () => {
    const machine = newClickJob({
      eventId: "evt_2",
      link: { projectId: "prj_1", messageId: "msg_1", linkIndex: 0 },
      at: 1,
      classification: { class: "machine", reason: "scanner" },
      classifierVersion: "v",
    });
    expect(parseTrackingJob(structuredClone(machine))).toEqual(machine);
  });
});

describe("a new open job", () => {
  it("carries the open's IDs, time, and class, and nothing about the request", () => {
    const made = newOpenJob({
      eventId: "evt_9",
      message: { projectId: "prj_1", messageId: "msg_1" },
      at: 100_000,
      classification: { class: "machine", reason: "apple_mpp" },
      classifierVersion: "2026-11-24.1",
    });
    expect(made).toEqual(open);
    expect(parseTrackingJob(structuredClone(made))).toEqual(made);
  });
});

describe("the edge dedupe key", () => {
  it("names the message, the link, and the class, so two links of one message are both recorded", () => {
    expect(engagementDedupeKey(job)).toBe("prj_1/msg_1/click/2/direct");
    expect(engagementDedupeKey({ ...job, linkIndex: 3 })).not.toBe(engagementDedupeKey(job));
    expect(engagementDedupeKey({ ...job, class: "proxied" })).not.toBe(engagementDedupeKey(job));
  });

  it("names the message and the class of an open, apart from its clicks", () => {
    expect(engagementDedupeKey(open)).toBe("prj_1/msg_1/open/machine");
    expect(engagementDedupeKey({ ...open, class: "direct", reason: null })).toBe(
      "prj_1/msg_1/open/direct",
    );
  });
});

describe("the store's rules for a click (ADR 0046)", () => {
  it("keeps the tracker's class when no rule applies", () => {
    expect(classifyRecordedEngagement(job, accepted, [], windows)).toEqual({
      class: "direct",
      reason: null,
    });
    const proxied = { ...job, class: "proxied" as const, reason: "gmail_proxy" };
    expect(classifyRecordedEngagement(proxied, accepted, [], windows)).toEqual({
      class: "proxied",
      reason: "gmail_proxy",
    });
  });

  it("keeps the tracker's machine reason before its own", () => {
    const scanner = { ...job, class: "machine" as const, reason: "scanner" };
    expect(
      classifyRecordedEngagement(scanner, { acceptedAt: null, bounced: true }, [], windows),
    ).toEqual({ class: "machine", reason: "scanner" });
  });

  it("takes a click on a bounced message for a machine", () => {
    expect(classifyRecordedEngagement(job, { acceptedAt: 0, bounced: true }, [], windows)).toEqual({
      class: "machine",
      reason: "bounced",
    });
  });

  it("takes a click before the message was accepted, or within the prefetch window, for a prefetch", () => {
    const prefetch = { class: "machine", reason: "prefetch" };
    expect(
      classifyRecordedEngagement(job, { acceptedAt: null, bounced: false }, [], windows),
    ).toEqual(prefetch);
    const justAccepted = { acceptedAt: job.at - 59_999, bounced: false };
    expect(classifyRecordedEngagement(job, justAccepted, [], windows)).toEqual(prefetch);
    const afterWindow = { acceptedAt: job.at - 60_000, bounced: false };
    expect(classifyRecordedEngagement(job, afterWindow, [], windows).class).toBe("direct");
  });

  it("takes a click on another link within the burst window after a recorded click for a burst", () => {
    const burst = { class: "machine", reason: "burst" };
    expect(
      classifyRecordedEngagement(job, accepted, [{ linkIndex: 1, at: job.at - 2_000 }], windows),
    ).toEqual(burst);
    expect(
      classifyRecordedEngagement(job, accepted, [{ linkIndex: 1, at: job.at }], windows),
    ).toEqual(burst);
  });

  it("takes a click for a burst when a click on another link recorded before it happened just after", () => {
    // Queues do not keep order, so a later click can be applied first.
    expect(
      classifyRecordedEngagement(job, accepted, [{ linkIndex: 1, at: job.at + 2_000 }], windows),
    ).toEqual({ class: "machine", reason: "burst" });
  });

  it("does not count the same link or a click outside the window as a burst", () => {
    for (const nearby of [
      { linkIndex: job.linkIndex, at: job.at - 500 },
      { linkIndex: 1, at: job.at - 2_001 },
      { linkIndex: 1, at: job.at + 2_001 },
    ]) {
      expect(classifyRecordedEngagement(job, accepted, [nearby], windows).class).toBe("direct");
    }
  });
});

describe("the store's rules for an open (ADR 0046)", () => {
  const direct: OpenJob = { ...open, class: "direct", reason: null };

  it("keeps the tracker's class, Apple's mail proxy included", () => {
    expect(classifyRecordedEngagement(open, accepted, [], windows)).toEqual({
      class: "machine",
      reason: "apple_mpp",
    });
    expect(classifyRecordedEngagement(direct, accepted, [], windows)).toEqual({
      class: "direct",
      reason: null,
    });
  });

  it("takes an open of a bounced message, or one within the prefetch window, for a machine", () => {
    expect(
      classifyRecordedEngagement(direct, { acceptedAt: 0, bounced: true }, [], windows),
    ).toEqual({ class: "machine", reason: "bounced" });
    const justAccepted = { acceptedAt: direct.at - 59_999, bounced: false };
    expect(classifyRecordedEngagement(direct, justAccepted, [], windows)).toEqual({
      class: "machine",
      reason: "prefetch",
    });
  });

  it("never takes an open for a burst, which is a rule about clicks on several links", () => {
    expect(
      classifyRecordedEngagement(direct, accepted, [{ linkIndex: 1, at: direct.at }], windows),
    ).toEqual({ class: "direct", reason: null });
  });
});
