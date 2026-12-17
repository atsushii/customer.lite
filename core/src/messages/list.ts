// SPDX-License-Identifier: AGPL-3.0-only
// How messages.list reads the project store (ADR 0047, ADR 0056): newest created
// first, ties by ID descending, after a page position. The store reads one of
// the list's orders, from its index, and checks every filter that order does
// not serve on the rows it reads, at most `scanLimit` of them a page, so a
// filter that matches few messages never reads the whole project.

import type { PagePosition } from "../page";
import type { MessageRecord } from "../records";
import type { CountedFact } from "../reports/message-counts";
import type { MessageReason, MessageState } from "./states";

/** The messages a list selects; a null field does not filter. */
export interface MessageListFilter {
  /** The customer's external ID. */
  customerId: string | null;
  workflowId: string | null;
  version: number | null;
  stepId: string | null;
  state: MessageState | null;
  /** Only messages whose state has one of these reasons. */
  reasons: readonly [MessageReason, ...MessageReason[]] | null;
  /** Only messages with every requested first-time fact. */
  fact: CountedFact | CountedFact[] | null;
  /**
   * Only messages whose cohort time, as metrics.get counts them (their first send attempt, or
   * their creation when never attempted), is at or after `from` and before `to`. The order
   * stays by creation, so this is checked on the rows read, as the filters outside the order.
   */
  period: { from: number; to: number } | null;
}

/** A filter an order of the list serves from its index. */
export type MessageListOrderFilter = "customerId" | "workflowId" | "stepId";

/**
 * The orders of the list (ADR 0056), each the filters its index serves, in the index's column
 * order. A list reads the first order whose filters it fills: one customer's messages, one
 * workflow step's, one workflow's, or all of the project's. Store adapters keep one index for
 * each.
 */
export const MESSAGE_LIST_ORDERS: readonly (readonly MessageListOrderFilter[])[] = [
  ["customerId"],
  ["workflowId", "stepId"],
  ["workflowId"],
  [],
];

/** The order a list with `filter` reads: the first of `MESSAGE_LIST_ORDERS` it fills. */
export function messageListOrder(filter: MessageListFilter): readonly MessageListOrderFilter[] {
  return MESSAGE_LIST_ORDERS.find((order) => order.every((name) => filter[name] !== null))!;
}

export interface MessageListQuery extends MessageListFilter {
  /** The most rows to return. */
  limit: number;
  /** Rows after this position in the order; from the newest when null. */
  after: PagePosition | null;
  /** The most rows of the order to read after `after`, matching the filter or not. */
  scanLimit: number;
}

/**
 * A message as the list reads it: every field but the body, which a list never needs. Omitted
 * from each state of the record, so the state still decides the reason.
 */
export type MessageListItem = MessageRecord extends infer M
  ? M extends unknown
    ? Omit<M, "body">
    : never
  : never;

export interface MessageListRead {
  /** The matching rows among those read, in the order, at most `limit`. */
  rows: MessageListItem[];
  /**
   * Where the read stopped: the position of the last row it read, when it stopped at
   * `scanLimit` with rows of the order after it; null when it read the order to its end.
   */
  stoppedAt: PagePosition | null;
}

/** The most messages a page of messages.list reads for the filters its order does not serve. */
export const MESSAGE_LIST_SCAN_LIMIT = 1_000;
