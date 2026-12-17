// SPDX-License-Identifier: AGPL-3.0-only
import type {
  DeliveryFigures,
  Metrics,
  MetricsQuery,
  MetricsReport,
} from "../src/project/project-client";

/**
 * The figures of the sent messages: `ok` delivered with no problem, `pending` with no delivery
 * result, `bounced`, `complained`, and `deliveredThenComplained`, in both Delivered and Complained;
 * plus the skipped, the failed and those in progress, as metrics.get counts them.
 */
export function figures({
  ok = 0,
  pending = 0,
  bounced = 0,
  complained = 0,
  deliveredThenComplained = 0,
  skipped = {},
  failed = {},
  inProgress = 0,
}: {
  ok?: number;
  pending?: number;
  bounced?: number;
  complained?: number;
  deliveredThenComplained?: number;
  skipped?: Record<string, number>;
  failed?: Record<string, number>;
  inProgress?: number;
}): DeliveryFigures {
  const problem = bounced + complained + deliveredThenComplained;
  const delivered = ok + deliveredThenComplained;
  const complaints = complained + deliveredThenComplained;
  const sent = ok + pending + problem;
  const notSent = [...Object.values(skipped), ...Object.values(failed)].reduce((a, b) => a + b, 0);
  const share = (count: number) => ({
    count,
    outOf: sent,
    of: "sent" as const,
    value: sent === 0 ? null : count / sent,
  });
  return {
    messages: sent + notSent + inProgress,
    sent,
    delivered,
    bounced,
    complained: complaints,
    clickTracked: 0,
    clicks: 0,
    humanClicks: 0,
    openTracked: 0,
    opens: 0,
    humanOpens: 0,
    rates: {
      delivery: share(delivered),
      bounce: share(bounced),
      complaint: share(complaints),
      humanClick: { count: 0, outOf: 0, of: "clickTracked" as const, value: null },
      humanOpen: { count: 0, outOf: 0, of: "openTracked" as const, value: null },
      machineOpenShare: { count: 0, outOf: 0, of: "opens" as const, value: null },
    },
    deliveryOutcomes: { problem, delivered_ok: ok, pending },
    skipped,
    failed,
  };
}

const DAY = 86_400_000;

/** A report by day from `query.from` in UTC, with `days[i]` as the figures of day i. */
export function dailyReport(query: MetricsQuery, days: readonly DeliveryFigures[]): Metrics {
  const from = query.from!;
  const count = Math.round((query.to! - from) / DAY);
  return report(
    query,
    Array.from({ length: count }, (_, i) => ({
      start: from + i * DAY,
      end: from + (i + 1) * DAY,
      date: new Date(from + i * DAY).toISOString().slice(0, 10),
      partial: false,
      ...(days[i] ?? figures({})),
    })),
  );
}

/**
 * A report by week, Monday to Sunday in UTC, from the week of `query.from`: the first and the last
 * week are partial when the period cuts them; `weeks[i]` are the figures of week i.
 */
export function weeklyReport(query: MetricsQuery, weeks: readonly DeliveryFigures[]): Metrics {
  const from = query.from!;
  const to = query.to!;
  const day = Math.floor(from / DAY);
  const monday = (day - ((day + 3) % 7)) * DAY;
  const intervals = [];
  for (let start = monday, i = 0; start < to; start += 7 * DAY, i += 1) {
    const end = start + 7 * DAY;
    intervals.push({
      start,
      end,
      date: new Date(start).toISOString().slice(0, 10),
      partial: start < from || end > to,
      ...(weeks[i] ?? figures({})),
    });
  }
  return report(query, intervals);
}

function report(query: MetricsQuery, intervals: MetricsReport["intervals"]): Metrics {
  const from = query.from!;
  const to = query.to!;
  const report: MetricsReport = {
    from,
    to,
    interval: query.interval ?? "none",
    groupBy: null,
    total: sum(intervals),
    intervals,
    groups: [],
    caveats: [],
  };
  return {
    billableEmails: 0,
    delivered: 0,
    bounced: 0,
    complained: 0,
    timezone: query.timezone ?? "UTC",
    report,
  };
}

/** The figures of every interval together. */
function sum(all: readonly DeliveryFigures[]): DeliveryFigures {
  const add = (pick: (f: DeliveryFigures) => number) => all.reduce((n, f) => n + pick(f), 0);
  const byReason = (pick: (f: DeliveryFigures) => Record<string, number>) => {
    const out: Record<string, number> = {};
    for (const f of all)
      for (const [reason, n] of Object.entries(pick(f))) out[reason] = (out[reason] ?? 0) + n;
    return out;
  };
  const ok = add((f) => f.deliveryOutcomes.delivered_ok);
  const deliveredThenComplained = add((f) => f.delivered) - ok;
  const total = figures({
    ok,
    deliveredThenComplained,
    pending: add((f) => f.deliveryOutcomes.pending),
    bounced: add((f) => f.bounced),
    complained: add((f) => f.complained) - deliveredThenComplained,
    skipped: byReason((f) => f.skipped),
    failed: byReason((f) => f.failed),
  });
  return withEngagement(
    { ...total, messages: add((f) => f.messages) },
    {
      openTracked: add((f) => f.openTracked),
      opens: add((f) => f.opens),
      humanOpens: add((f) => f.humanOpens),
      clickTracked: add((f) => f.clickTracked),
      clicks: add((f) => f.clicks),
      humanClicks: add((f) => f.humanClicks),
    },
  );
}

/** The open and click counts of a set of sent messages, as metrics.get gives them. */
export interface Engagement {
  openTracked: number;
  opens: number;
  humanOpens: number;
  clickTracked: number;
  clicks: number;
  humanClicks: number;
}

/** `base` with these opens and clicks, and their rates. */
export function withEngagement(base: DeliveryFigures, e: Engagement): DeliveryFigures {
  const rate = (count: number, outOf: number) => ({
    count,
    outOf,
    value: outOf === 0 ? null : count / outOf,
  });
  return {
    ...base,
    ...e,
    rates: {
      ...base.rates,
      humanOpen: { ...rate(e.humanOpens, e.openTracked), of: "openTracked" as const },
      humanClick: { ...rate(e.humanClicks, e.clickTracked), of: "clickTracked" as const },
      machineOpenShare: { ...rate(e.opens - e.humanOpens, e.opens), of: "opens" as const },
    },
  };
}

/** A group of metrics.get by workflow: its figures and its workflow, or null for messages of none. */
export type WorkflowGroup = DeliveryFigures & { workflowId: string | null };

/**
 * metrics.get by workflow: each group's figures, and their sum as the total, with the groups'
 * opens and clicks. It assumes each group's `delivered` is `ok` plus `deliveredThenComplained`,
 * as `sum()` above does. Asked by day, `days[i]` are the figures of day i, from `query.from` in UTC.
 */
export function byWorkflow(
  query: MetricsQuery,
  groups: WorkflowGroup[],
  days: readonly DeliveryFigures[] = [],
): Metrics {
  const add = (pick: (g: WorkflowGroup) => number) => groups.reduce((n, g) => n + pick(g), 0);
  const delivery = figures({
    ok: add((g) => g.deliveryOutcomes.delivered_ok),
    pending: add((g) => g.deliveryOutcomes.pending),
    bounced: add((g) => g.bounced),
    complained: add((g) => g.complained - (g.delivered - g.deliveryOutcomes.delivered_ok)),
    deliveredThenComplained: add((g) => g.delivered - g.deliveryOutcomes.delivered_ok),
    inProgress: add((g) => g.messages - g.sent),
  });
  const total = withEngagement(delivery, {
    openTracked: add((g) => g.openTracked),
    opens: add((g) => g.opens),
    humanOpens: add((g) => g.humanOpens),
    clickTracked: add((g) => g.clickTracked),
    clicks: add((g) => g.clicks),
    humanClicks: add((g) => g.humanClicks),
  });
  return {
    billableEmails: 0,
    delivered: 0,
    bounced: 0,
    complained: 0,
    timezone: query.timezone ?? "UTC",
    report:
      query.from === undefined
        ? null
        : {
            from: query.from,
            to: query.to!,
            interval: query.interval ?? "none",
            groupBy: "workflow",
            total,
            intervals:
              query.interval === "day" ? (dailyReport(query, days).report?.intervals ?? []) : [],
            groups: groups.map((g) => ({ ...g, version: null, stepId: null, intervals: [] })),
            // As the server always says (core/src/reports/delivery-report.ts).
            caveats: ["opens_unreliable"],
          },
  };
}

/**
 * Whether a metrics.get query is a workflow Delivery section's: it always asks by interval. The
 * summary's last 30 days, also on the workflow page, ask for none.
 */
export function isDeliverySectionQuery(query: MetricsQuery): boolean {
  return query.interval !== undefined;
}
