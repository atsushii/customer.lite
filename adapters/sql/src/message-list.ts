// SPDX-License-Identifier: AGPL-3.0-only
import {
  messageListOrder,
  MESSAGE_LIST_ORDERS,
  type MessageListOrderFilter,
  type MessageListQuery,
  type PagePosition,
} from "@customer-lite/core";
import { sql, type RawBuilder, type Selectable } from "kysely";
import { countedFlag } from "./message-counts";
import { MESSAGE_COHORT_AT, type DB } from "./schema";
import type { StoreDialect } from "./store-dialect";

// The store's reads of messages.list (ADR 0056): newest created first, ties by ID
// descending, through the index of migration 17 for the order of core's
// MESSAGE_LIST_ORDERS the filter fills. Both queries name that index, so SQLite
// cannot read another, whatever the other filters or the store's statistics.
// Every filter outside the order is checked on the rows the index reads, and
// then a page reads at most `scanLimit` of them: a first query finds, from the
// index alone, where that many rows of the order stop, and the page's query
// reads no further.

/** Migration 17's index of each order, by the order's filters. */
const ORDER_INDEXES: Record<string, string> = {
  customerId: "messages_customer_created",
  "workflowId,stepId": "messages_step_created",
  workflowId: "messages_workflow_created",
  "": "messages_created",
};

for (const order of MESSAGE_LIST_ORDERS) {
  if (ORDER_INDEXES[order.join(",")] === undefined) {
    throw new Error(`message-list: no index for the order of ${order.join(", ") || "the project"}`);
  }
}

const EQUALITY_COLUMNS = {
  customerId: "customer_id",
  workflowId: "workflow_id",
  stepId: "step_id",
  version: "workflow_version",
  state: "state",
} as const satisfies Record<MessageListOrderFilter | "version" | "state", string>;

/** A message row as the list reads it: every column but the body, which a list never needs. */
export type MessageListRow = Omit<Selectable<DB["messages"]>, "body" | "project_id">;

const LIST_COLUMNS = [
  "id",
  "run_id",
  "workflow_id",
  "workflow_version",
  "step_id",
  "customer_id",
  "to_address",
  "from_address",
  "subject",
  "state",
  "reason",
  "attempt_id",
  "attempt_count",
  "unavailable_attempt_count",
  "first_attempted_at",
  "attempted_at",
  "deadline_at",
  "not_before",
  "first_waiting_at",
  "provider",
  "provider_message_id",
  "provider_reason",
  "unsubscribe_token_hash",
  "delivery_status",
  "accepted_at",
  "sent_at",
  "delivered_at",
  "delayed_at",
  "soft_bounced_at",
  "bounced_at",
  "complained_at",
  "rejected_at",
  "unsubscribed_at",
  "wake_failures",
  "quarantined_at",
  "tracked_clicks",
  "first_click_at",
  "first_human_click_at",
  "tracked_opens",
  "first_open_at",
  "first_human_open_at",
  "created_at",
  "updated_at",
] as const satisfies readonly (keyof MessageListRow)[];

// Every column of a list row is read: this fails to compile when one is left out.
const everyColumnRead: Exclude<keyof MessageListRow, (typeof LIST_COLUMNS)[number]> extends never
  ? true
  : never = true;
void everyColumnRead;

/**
 * The queries a page of messages reads in project `projectId`. `stop` reads, from the index
 * alone, the last row of the order the page may read and the row after it, if any; it is null
 * when the order serves every filter, so the page reads only the rows it returns. `rows` reads
 * the page's matching rows, up to `stop`'s last row when it is not null.
 */
export function messageListQueries(
  dialect: StoreDialect,
  projectId: string,
  query: MessageListQuery,
) {
  const order = messageListOrder(query);
  const index = dialect.indexHint(ORDER_INDEXES[order.join(",")]!);
  const served = new Set<string>(order);
  const ordered = [sql`project_id = ${projectId}`];
  const checked: RawBuilder<unknown>[] = [];
  for (const [name, column] of Object.entries(EQUALITY_COLUMNS)) {
    const value = query[name as keyof typeof EQUALITY_COLUMNS];
    if (value === null) continue;
    (served.has(name) ? ordered : checked).push(sql`${sql.ref(column)} = ${value}`);
  }
  if (query.reasons !== null) {
    checked.push(sql`reason IN (${sql.join(query.reasons)})`);
  }
  if (query.fact !== null) {
    for (const fact of Array.isArray(query.fact) ? query.fact : [query.fact]) {
      checked.push(countedFlag(fact));
    }
  }
  if (query.period !== null) {
    const cohort = sql.raw(MESSAGE_COHORT_AT);
    checked.push(sql`${cohort} >= ${query.period.from} AND ${cohort} < ${query.period.to}`);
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
            FROM messages ${index} WHERE ${where(ordered)}
            ${newestFirst} LIMIT 2 OFFSET ${query.scanLimit - 1}`,
    rows: (end: PagePosition | null) => {
      const within = end === null ? [] : [sql`(created_at, id) >= (${end.at}, ${end.id})`];
      return sql<MessageListRow>`SELECT ${sql.join(LIST_COLUMNS.map((c) => sql.ref(c)))}
        FROM messages ${index} WHERE ${where([...ordered, ...within, ...checked])}
        ${newestFirst} LIMIT ${query.limit}`;
    },
  };
}
