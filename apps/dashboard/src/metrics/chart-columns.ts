// SPDX-License-Identifier: AGPL-3.0-only
import type { MetricsReport } from "../project/project-client";
import type { ChartColumn, DeliveryOutcome, Engaged } from "./DeliveryChart";
import { formatDay, type DeliveryInterval } from "./period";
import type { EngagementKind } from "../tracking/hints";
import { listWords } from "./share";

/** What a page with figures says instead of the chart when the period sent nothing. */
export const NOTHING_TO_CHART = "No message was sent in this period, so there is no chart.";

/** When a version first ran, as the chart marks it. */
export interface ChartFirstRun {
  version: number;
  at: number;
}

/**
 * The report's intervals as the chart's columns. A preset ends with today, so its last column is
 * never over and reads "so far". A first week that starts before the period says from when it
 * counts (`firstDay`, the period's first day). A column in which a version first ran is marked with it.
 */
export function intervalColumns(
  intervals: MetricsReport["intervals"],
  interval: DeliveryInterval,
  firstDay: string,
  firstRuns: readonly ChartFirstRun[] = [],
): ChartColumn<DeliveryOutcome>[] {
  // By delivery outcome, the keys of DELIVERY_SERIES' segments.
  return columnsOf(intervals, interval, firstDay, firstRuns, (bucket) => bucket.deliveryOutcomes);
}

/**
 * The report's intervals as the columns of an engagement series (OPENS_SERIES, CLICKS_SERIES):
 * each interval's messages sent with open tracking, or with tracked links, split into those a
 * person engaged with and the rest.
 */
export function engagementColumns(
  kind: EngagementKind,
  intervals: MetricsReport["intervals"],
  interval: DeliveryInterval,
  firstDay: string,
  firstRuns: readonly ChartFirstRun[] = [],
): ChartColumn<Engaged>[] {
  return columnsOf(intervals, interval, firstDay, firstRuns, (bucket) => {
    const [engaged, tracked] =
      kind === "opens"
        ? [bucket.humanOpens, bucket.openTracked]
        : [bucket.humanClicks, bucket.clickTracked];
    return { engaged, not_engaged: Math.max(0, tracked - engaged) };
  });
}

function columnsOf<Key extends string>(
  intervals: MetricsReport["intervals"],
  interval: DeliveryInterval,
  firstDay: string,
  firstRuns: readonly ChartFirstRun[],
  countsOf: (bucket: MetricsReport["intervals"][number]) => Readonly<Record<Key, number>>,
): ChartColumn<Key>[] {
  return intervals.map((bucket, index) => {
    const cut = index === 0 && bucket.partial && interval === "week";
    const day = formatDay(bucket.date);
    let label = interval === "day" ? day : `Week of ${day}`;
    if (cut) label += `, from ${formatDay(firstDay)}`;
    if (index === intervals.length - 1) label += ", so far";
    const started = firstRuns
      .filter(({ at }) => at >= bucket.start && at < bucket.end)
      .map(({ version }) => `v${version}`);
    if (started.length > 0) label += ` (${listWords(started)} first ran)`;
    return {
      key: bucket.date,
      label,
      shortLabel: cut ? formatDay(firstDay) : day,
      counts: countsOf(bucket),
      firstRan: started.length === 0 ? undefined : started,
    };
  });
}
