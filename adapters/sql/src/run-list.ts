// SPDX-License-Identifier: AGPL-3.0-only
import {
  runListOrder,
  type PagePosition,
  type RunListFilter,
  type RunListOrder,
  type RunListQuery,
} from "@customer-lite/core";
import { sql, type RawBuilder, type Selectable } from "kysely";
import { RUNS_BY_START } from "./run-counts";
import { RUN_WAITING, type DB } from "./schema";
import type { StoreDialect } from "./store-dialect";

// The store's reads of runs.list (ADR 0061): newest started first, ties by ID
// descending, through the index of migration 25 for the order of core's
// RUN_LIST_ORDERS the filter selects. Both queries name that index, so SQLite
// cannot read another, whatever the other filters or the store's statistics.
// Every filter outside the order is checked on the rows the index reads, and
// then a page reads at most `scanLimit` of them: a first query finds, from the
// index alone, where that many rows of the order stop, and the page's query
// reads no further, as message-list.ts does.

type RunListFilterName = "customerId" | "workflowId" | "status";

const EQUALITY_COLUMNS = {
  customerId: "customer_id",
  workflowId: "workflow_id",
  status: "status",
} as const satisfies Record<RunListFilterName, string>;

/**
 * Each order's index (migration 25), the filters it serves by an equality on its columns
 * (`bound`), and the terms every read of it carries (`fixed`), with the filter value they stand
 * for (`fixes`). The waiting order's fixed term is the partial index's condition as SQL text (see
 * RUN_WAITING); runListOrder picks that order only for status "waiting". The store checks every
 * other filter on the rows the index reads.
 */
const ORDERS: Record<
  RunListOrder,
  {
    index: string;
    bound: readonly RunListFilterName[];
    fixed: readonly RawBuilder<unknown>[];
    fixes: Partial<RunListFilter>;
  }
> = {
  customer: { index: "runs_customer_started", bound: ["customerId"], fixed: [], fixes: {} },
  workflow_waiting: {
    index: "runs_workflow_waiting",
    bound: ["workflowId"],
    fixed: [sql.raw(RUN_WAITING)],
    fixes: { status: "waiting" },
  },
  workflow: { index: RUNS_BY_START, bound: ["workflowId"], fixed: [], fixes: {} },
};

/**
 * The queries a page of runs reads in project `projectId`. `stop` reads, from the index alone,
 * the last row of the order the page may read and the row after it, if any; it is null when the
 * order serves every filter, so the page reads only the rows it returns. `rows` reads the page's
 * matching rows, up to `stop`'s last row when it is not null.
 */
export function runListQueries(dialect: StoreDialect, projectId: string, query: RunListQuery) {
  const order = ORDERS[runListOrder(query)];
  const index = dialect.indexHint(order.index);
  const ordered = [sql`project_id = ${projectId}`, ...order.fixed];
  const checked: RawBuilder<unknown>[] = [];
  for (const [name, column] of Object.entries(EQUALITY_COLUMNS) as [RunListFilterName, string][]) {
    const value = query[name];
    if (value === null) continue;
    const fixed = order.fixes[name];
    if (fixed !== undefined) {
      if (fixed !== value)
        throw new Error(`run-list: the order's ${name} is ${fixed}, not ${value}`);
      continue;
    }
    (order.bound.includes(name) ? ordered : checked).push(sql`${sql.ref(column)} = ${value}`);
  }
  const { after } = query;
  // After the position in the order below: older, or as old with a lower ID.
  if (after !== null) ordered.push(sql`(created_at, id) < (${after.at}, ${after.id})`);
  const where = (conditions: RawBuilder<unknown>[]) => sql.join(conditions, sql` AND `);
  const newestFirst = sql`ORDER BY created_at DESC, id DESC`;
  return {
    stop:
      checked.length === 0
        ? null
        : sql<{ created_at: number; id: string }>`SELECT created_at, id
            FROM runs ${index} WHERE ${where(ordered)}
            ${newestFirst} LIMIT 2 OFFSET ${query.scanLimit - 1}`,
    rows: (end: PagePosition | null) => {
      const within = end === null ? [] : [sql`(created_at, id) >= (${end.at}, ${end.id})`];
      return sql<
        Selectable<DB["runs"]>
      >`SELECT project_id, id, workflow_id, version, activation_epoch, customer_id, event_id,
          status, reason, current_step_id, wake_at, wake_failures, quarantined_at, created_at, updated_at
        FROM runs ${index} WHERE ${where([...ordered, ...within, ...checked])}
        ${newestFirst} LIMIT ${query.limit}`;
    },
  };
}
