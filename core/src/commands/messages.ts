// SPDX-License-Identifier: AGPL-3.0-only
import {
  MESSAGE_LIST_SCAN_LIMIT,
  type MessageListFilter,
  type MessageListItem,
} from "../messages/list";
import { readPage, type Page, type PagePosition } from "../page";
import type { ProjectCommand } from "../ports";
import type { MessageRecord, StepLogEntry } from "../records";
import { deliveryFigures, TOTAL_FIGURE_FACTS } from "../reports/delivery-figures";
import {
  deliveryReport,
  deliveryReportCounts,
  type DeliveryReport,
  type DeliveryReportQuery,
} from "../reports/delivery-report";
import { allTimeCount } from "../reports/message-counts";
import { timeZone } from "../reports/time-zone";

export const getMessage: ProjectCommand<{ id: string }, MessageRecord | null> = (tx, input) =>
  tx.messages.get(input.id);

/**
 * A page of the project's messages, the newest created first, that match the filter; a filter
 * left out does not filter. With a filter the list's order does not serve, a page reads at most
 * `scanLimit` messages, so it can hold fewer than `limit`, or none, and still have a next page.
 */
export const listMessages: ProjectCommand<
  Partial<MessageListFilter> & {
    limit: number;
    after?: PagePosition | null;
    /** Tests lower it to walk small windows; actions leave it at `MESSAGE_LIST_SCAN_LIMIT`. */
    scanLimit?: number;
  },
  Page<MessageListItem>
> = (tx, input) =>
  readPage(
    input.limit,
    (limit) =>
      tx.messages.list({
        customerId: input.customerId ?? null,
        workflowId: input.workflowId ?? null,
        version: input.version ?? null,
        stepId: input.stepId ?? null,
        state: input.state ?? null,
        reasons: input.reasons ?? null,
        fact: input.fact ?? null,
        period: input.period ?? null,
        limit,
        after: input.after ?? null,
        scanLimit: input.scanLimit ?? MESSAGE_LIST_SCAN_LIMIT,
      }),
    (row) => ({ at: row.createdAt, id: row.id }),
  );

export const listStepLogs: ProjectCommand<{ runId: string }, StepLogEntry[]> = (tx, input) =>
  tx.stepLogs.listByRun(input.runId);

export interface DeliveryMetrics {
  /** Messages billable under ADR 0012: SES Send events, minus reversals. The ledger's total. */
  billableEmails: number;
  /** Every retained message with the fact (ADR 0047), sent or not. */
  delivered: number;
  bounced: number;
  complained: number;
  /** The time zone the report's days and weeks are counted in. */
  timezone: string;
  /** The figures of the requested period; null when none was asked for. */
  report: DeliveryReport | null;
}

export interface MetricsQuery {
  timezone: string;
  report: DeliveryReportQuery | null;
}

/**
 * Metrics come from the ledger and the messages' first-time facts, each written once, so
 * duplicate and out-of-order provider events cannot inflate them.
 */
export const getMetrics: ProjectCommand<MetricsQuery, DeliveryMetrics> = async (tx, input) => {
  const billableEmails = await tx.ledger.billableCount();
  const all = deliveryFigures(await tx.messages.count(allTimeCount(TOTAL_FIGURE_FACTS)));
  let report: DeliveryReport | null = null;
  if (input.report !== null) {
    const zone = timeZone(input.timezone);
    if (zone === null) throw new Error("getMetrics: unknown time zone");
    const { buckets, counts } = deliveryReportCounts(input.report, zone);
    report = deliveryReport(input.report, buckets, await tx.messages.count(counts));
  }
  return {
    billableEmails,
    delivered: all.delivered,
    bounced: all.bounced,
    complained: all.complained,
    timezone: input.timezone,
    report,
  };
};
