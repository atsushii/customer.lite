// SPDX-License-Identifier: AGPL-3.0-only
// metrics.get's report over a period (ADR 0047): the sending figures of the
// messages whose cohort time is in the period, in total, per interval of the
// report's time zone, and per group of the requested dimension.

import { DELIVERY_FIGURE_FACTS, deliveryFigures, type DeliveryFigures } from "./delivery-figures";
import type { MessageCount, MessageCountQuery, ReportDimension } from "./message-counts";
import { reportBuckets, type ReportBucket, type ReportInterval } from "./period";
import type { TimeZone } from "./time-zone";
import type { ReportCaveat } from "./caveats";

export interface DeliveryReportQuery {
  from: number;
  to: number;
  interval: ReportInterval;
  groupBy: ReportDimension | null;
  workflowId: string | null;
  version: number | null;
  stepId: string | null;
}

export type IntervalFigures = ReportBucket & DeliveryFigures;

export interface GroupFigures extends DeliveryFigures {
  /** Null for the messages of no known workflow: those whose run was gone when workflows were first recorded. */
  workflowId: string | null;
  /** Set when grouped by version. */
  version: number | null;
  /** Set when grouped by step. */
  stepId: string | null;
  intervals: IntervalFigures[];
}

export interface DeliveryReport {
  from: number;
  to: number;
  interval: ReportInterval;
  groupBy: ReportDimension | null;
  total: DeliveryFigures;
  /** The period's days or weeks, each with its figures; none for interval `none`. */
  intervals: IntervalFigures[];
  /** One per group that has messages in the period, ordered by its keys; none without groupBy. */
  groups: GroupFigures[];
  caveats: ReportCaveat[];
}

/** The intervals of a report and the counts it needs from the store. */
export function deliveryReportCounts(
  query: DeliveryReportQuery,
  zone: TimeZone,
): { buckets: ReportBucket[]; counts: MessageCountQuery } {
  const buckets = reportBuckets({ ...query, zone });
  return {
    buckets,
    counts: {
      period: { by: "cohort", from: query.from, to: query.to },
      intervalStarts: buckets.slice(1).map((b) => b.start),
      groupBy: query.groupBy,
      workflowId: query.workflowId,
      version: query.version,
      stepId: query.stepId,
      facts: DELIVERY_FIGURE_FACTS,
    },
  };
}

export function deliveryReport(
  query: DeliveryReportQuery,
  buckets: readonly ReportBucket[],
  counts: readonly MessageCount[],
): DeliveryReport {
  const perInterval = (rows: readonly MessageCount[]) =>
    buckets.map((bucket, i) => ({
      ...bucket,
      ...deliveryFigures(rows.filter((r) => r.interval === i)),
    }));
  const groups = new Map<string, MessageCount[]>();
  if (query.groupBy !== null) {
    for (const row of counts) {
      const key = JSON.stringify([row.workflowId, row.version, row.stepId]);
      const rows = groups.get(key);
      if (rows === undefined) groups.set(key, [row]);
      else rows.push(row);
    }
  }
  return {
    from: query.from,
    to: query.to,
    interval: query.interval,
    groupBy: query.groupBy,
    total: deliveryFigures(counts),
    intervals: perInterval(counts),
    groups: [...groups.values()]
      .map((rows) => ({
        workflowId: rows[0]!.workflowId,
        version: rows[0]!.version,
        stepId: rows[0]!.stepId,
        ...deliveryFigures(rows),
        intervals: perInterval(rows),
      }))
      .sort(byGroupKeys),
    caveats:
      query.groupBy === "version"
        ? ["versions_not_concurrent", "opens_unreliable"]
        : ["opens_unreliable"],
  };
}

function byGroupKeys(a: GroupFigures, b: GroupFigures): number {
  return (
    compareNullLast(a.workflowId, b.workflowId) ||
    (a.version ?? 0) - (b.version ?? 0) ||
    compare(a.stepId ?? "", b.stepId ?? "")
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNullLast(a: string | null, b: string | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return compare(a, b);
}
