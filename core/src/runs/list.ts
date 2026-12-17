// SPDX-License-Identifier: AGPL-3.0-only
// How runs.list reads the project store (ADR 0061, ADR 0056): one customer's or
// one workflow's runs, newest started first, ties by ID descending, after a page
// position. The store reads one of the list's orders, from its index, and checks
// every filter that order does not serve on the rows it reads, at most
// `scanLimit` of them a page.

import type { PagePosition, PageRead } from "../page";
import type { RunRecord, RunStatus } from "../records";

/** The statuses a list filters by: every status a stored run has, so not `active` (ADR 0061). */
export const RUN_LIST_STATUSES = [
  "waiting",
  "completed",
  "exited",
  "failed",
] as const satisfies readonly RunStatus[];
export type RunListStatus = (typeof RUN_LIST_STATUSES)[number];

/**
 * The runs a list selects: one customer's, one workflow's, or one customer's of one workflow; a
 * null field does not filter.
 */
export type RunListFilter =
  | { customerId: string; workflowId: string | null; status: RunListStatus | null }
  | { customerId: null; workflowId: string; status: RunListStatus | null };

/**
 * The orders of the list, each served by one index: one customer's runs, whenever a customer is
 * given; one workflow's waiting runs; and all of one workflow's runs. Store adapters keep one
 * index for each.
 */
export const RUN_LIST_ORDERS = ["customer", "workflow_waiting", "workflow"] as const;
export type RunListOrder = (typeof RUN_LIST_ORDERS)[number];

/** The order a list with `filter` reads. */
export function runListOrder(filter: RunListFilter): RunListOrder {
  if (filter.customerId !== null) return "customer";
  return filter.status === "waiting" ? "workflow_waiting" : "workflow";
}

export type RunListQuery = RunListFilter & {
  /** The most rows to return. */
  limit: number;
  /** Rows after this position in the order; from the newest when null. */
  after: PagePosition | null;
  /** The most rows of the order to read after `after`, matching the filter or not. */
  scanLimit: number;
};

/** The matching runs among those read, in the order, and where the read stopped (see `PageRead`). */
export type RunListRead = PageRead<RunRecord>;

/** The most runs a page of runs.list reads for the filters its order does not serve. */
export const RUN_LIST_SCAN_LIMIT = 1_000;
