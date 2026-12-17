// SPDX-License-Identifier: AGPL-3.0-only
import { readPage, type Page, type PagePosition } from "../page";
import type { ProjectCommand } from "../ports";
import type { RunRecord } from "../records";
import { RUN_LIST_SCAN_LIMIT, type RunListFilter, type RunListStatus } from "../runs/list";

/** The runs `listRuns` selects: a customer's, a workflow's, or both; a filter left out does not filter. */
export type ListRunsSelection =
  { customerId: string; workflowId?: string } | { customerId?: undefined; workflowId: string };

/** The store's filter for a selection: a field left out is null. */
function runListFilter(selection: ListRunsSelection, status: RunListStatus | null): RunListFilter {
  return selection.customerId !== undefined
    ? { customerId: selection.customerId, workflowId: selection.workflowId ?? null, status }
    : { customerId: null, workflowId: selection.workflowId, status };
}

/**
 * A page of one customer's or one workflow's runs, the newest started first, that match the
 * filter. With a filter the list's order does not serve, a page reads at most `scanLimit` runs,
 * so it can hold fewer than `limit`, or none, and still have a next page.
 */
export const listRuns: ProjectCommand<
  ListRunsSelection & {
    status?: RunListStatus;
    limit: number;
    after?: PagePosition | null;
    /** Tests lower it to walk small windows; actions leave it at `RUN_LIST_SCAN_LIMIT`. */
    scanLimit?: number;
  },
  Page<RunRecord>
> = (tx, input) =>
  readPage(
    input.limit,
    (limit) =>
      tx.runs.list({
        ...runListFilter(input, input.status ?? null),
        limit,
        after: input.after ?? null,
        scanLimit: input.scanLimit ?? RUN_LIST_SCAN_LIMIT,
      }),
    (row) => ({ at: row.createdAt, id: row.id }),
  );
