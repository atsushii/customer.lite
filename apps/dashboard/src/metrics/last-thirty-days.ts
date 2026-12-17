// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo } from "react";
import type { MetricsReport } from "../project/project-client";
import { useProjectRead } from "../project/project-read";
import {
  browserTimeZone,
  deliveryPeriod,
  PERIOD_PRESETS,
  writeDeliveryLink,
  type DeliveryPeriod,
} from "./period";

// The last 30 days (DESIGN.md, "Figures and the chart"): figures for a period the reader does
// not choose, worked out from now on each read and counted by day in the browser's zone as a
// workflow's Delivery section counts its period, and linking to that section on the same days.

const PRESET = "30d";

/** The words for the days counted: "Last 30 days". */
export const LAST_THIRTY_DAYS_WORDS = PERIOD_PRESETS[PRESET].words;

export interface LastThirtyDaysRead {
  period: DeliveryPeriod;
  /** The zone the answer counted its days in. */
  timeZone: string;
  report: MetricsReport;
}

/**
 * What the last 30 days are read for: the project's figures by workflow, also by day for the
 * Overview's chart, or one workflow's.
 */
export type LastThirtyDaysScope =
  { groupBy: "workflow"; interval?: "day" } | { workflowId: string };

/**
 * metrics.get for the last 30 days in the browser's zone, as of when it is read, for `scope`:
 * `useProjectRead`'s answer, its state with `reload` and `refresh`.
 */
export function useLastThirtyDays(scope: LastThirtyDaysScope) {
  const zone = useMemo(browserTimeZone, []);
  // Taken by name, so the query asks only what the scope says; the key is that query, so it
  // covers every field the scope can have.
  const asked =
    "groupBy" in scope
      ? {
          groupBy: scope.groupBy,
          ...(scope.interval === undefined ? {} : { interval: scope.interval }),
        }
      : { workflowId: scope.workflowId };
  return useProjectRead(
    `metrics:${PRESET}:${zone}:${JSON.stringify(asked)}`,
    async (client, projectId): Promise<LastThirtyDaysRead> => {
      const period = deliveryPeriod(PRESET, zone, Date.now());
      const metrics = await client.getMetrics(projectId, {
        ...asked,
        from: period.from,
        to: period.to,
        timezone: zone,
      });
      if (metrics.report === null) throw new Error("metrics.get answered a period with no report");
      return { period, timeZone: metrics.timezone, report: metrics.report };
    },
  );
}

/** The search parameters of a Delivery section showing the same 30 days, by day in `timeZone`. */
export function lastThirtyDaysDeliveryLink(timeZone: string): URLSearchParams {
  return writeDeliveryLink({ preset: PRESET, interval: "day", timeZone });
}
