// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { deliveryFigures } from "../src/reports/delivery-figures";
import {
  deliveryReport,
  deliveryReportCounts,
  type DeliveryReportQuery,
} from "../src/reports/delivery-report";
import type { MessageCount } from "../src/reports/message-counts";
import { MAX_REPORT_INTERVALS, reportBuckets } from "../src/reports/period";
import { rate } from "../src/reports/rate";
import { timeZone, type TimeZone } from "../src/reports/time-zone";

const DAY = 86_400_000;
const UTC = timeZone("UTC") as TimeZone;

const row = (over: Partial<MessageCount>): MessageCount => ({
  interval: 0,
  workflowId: null,
  version: null,
  stepId: null,
  state: "accepted",
  reason: null,
  has: {},
  count: 1,
  ...over,
});

describe("delivery figures", () => {
  it("takes each rate's count among sent messages only, and the totals among all", () => {
    const f = deliveryFigures([
      row({ state: "sending", has: { deliveredAt: true } }),
      row({ state: "sending", has: { complainedAt: true } }),
      row({ has: { sentAt: true, deliveredAt: true }, count: 3 }),
    ]);
    expect(f).toMatchObject({ sent: 3, delivered: 4, complained: 1 });
    expect(f.rates.delivery).toEqual(rate(3, 3, "sent"));
    expect(f.rates.complaint).toEqual(rate(0, 3, "sent"));
  });

  it("gives each sent message one outcome: rejected after a send is a problem, a soft bounce is pending", () => {
    const f = deliveryFigures([
      row({ has: { sentAt: true, deliveredAt: true, rejectedAt: true } }),
      row({ has: { sentAt: true, deliveredAt: true } }),
      row({ has: { sentAt: true, softBouncedAt: true } }),
    ]);
    expect(f.deliveryOutcomes).toEqual({ problem: 1, delivered_ok: 1, pending: 1 });
  });

  it("counts opens among the sent messages that went out with the pixel, apart from clicks", () => {
    const f = deliveryFigures([
      row({ has: { sentAt: true, trackedOpens: true, firstOpenAt: true }, count: 2 }),
      row({
        has: { sentAt: true, trackedOpens: true, firstOpenAt: true, firstHumanOpenAt: true },
      }),
      row({ has: { sentAt: true, trackedOpens: true } }),
      // Opened but never sent, or sent without the pixel: not counted.
      row({ has: { trackedOpens: true, firstOpenAt: true } }),
      row({ has: { sentAt: true } }),
    ]);
    expect(f).toMatchObject({ openTracked: 4, opens: 3, humanOpens: 1, clickTracked: 0 });
    expect(f.rates.humanOpen).toEqual(rate(1, 4, "openTracked"));
    expect(f.rates.machineOpenShare).toEqual(rate(2, 3, "opens"));
  });

  it("counts skipped and failed messages by reason", () => {
    const f = deliveryFigures([
      row({ state: "skipped", reason: "unsubscribed", count: 2 }),
      row({ state: "skipped", reason: "suppressed" }),
      row({ state: "failed", reason: "provider_rejected" }),
    ]);
    expect(f.skipped).toEqual({ unsubscribed: 2, suppressed: 1 });
    expect(f.failed).toEqual({ provider_rejected: 1 });
    expect(f.messages).toBe(4);
  });
});

describe("delivery report", () => {
  const query: DeliveryReportQuery = {
    from: 0,
    to: 2 * DAY,
    interval: "day",
    groupBy: "workflow",
    workflowId: null,
    version: null,
    stepId: null,
  };

  it("splits each group's figures by interval from that group's own messages", () => {
    const { buckets } = deliveryReportCounts(query, UTC);
    const report = deliveryReport(query, buckets, [
      row({ workflowId: "a", interval: 0 }),
      row({ workflowId: "b", interval: 1, count: 2 }),
    ]);
    expect(report.groups.map((g) => [g.workflowId, g.intervals.map((i) => i.messages)])).toEqual([
      ["a", [1, 0]],
      ["b", [0, 2]],
    ]);
    expect(report.intervals.map((i) => i.messages)).toEqual([1, 2]);
  });

  it("puts the messages of no known workflow in a group of their own, last", () => {
    const { buckets } = deliveryReportCounts(query, UTC);
    const report = deliveryReport(query, buckets, [
      row({ workflowId: null }),
      row({ workflowId: "a" }),
    ]);
    expect(report.groups.map((g) => g.workflowId)).toEqual(["a", null]);
  });
});

describe("report buckets", () => {
  it("refuses a period longer than a report has, instead of cutting it short", () => {
    expect(() =>
      reportBuckets({ from: 0, to: (MAX_REPORT_INTERVALS + 1) * DAY, zone: UTC, interval: "day" }),
    ).toThrow();
    expect(
      reportBuckets({ from: 0, to: MAX_REPORT_INTERVALS * DAY, zone: UTC, interval: "day" }),
    ).toHaveLength(MAX_REPORT_INTERVALS);
  });
});
