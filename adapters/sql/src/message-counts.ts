// SPDX-License-Identifier: AGPL-3.0-only
import {
  UNKNOWN_WORKFLOW,
  type CountedFact,
  type MessageCount,
  type MessageCountQuery,
  type MessageFact,
  type MessageState,
  type CountDimension,
} from "@customer-lite/core";
import { sql, type Kysely, type RawBuilder } from "kysely";
import { RUNS_BY_START } from "./run-counts";
import { MESSAGE_COHORT_AT, type DB } from "./schema";
import type { StoreDialect } from "./store-dialect";

// The store's count of messages for reports (ADR 0047): one GROUP BY over the
// project's message rows in a range of their cohort time, read through the
// cohort indexes of migration 14, which index the same expression; or, for
// metrics.workflow, over the messages of one workflow's runs started in a
// range, read through the runs index of migration 15.

/** The column of each first-time fact. */
export const FACT_COLUMNS = {
  acceptedAt: "accepted_at",
  sentAt: "sent_at",
  deliveredAt: "delivered_at",
  delayedAt: "delayed_at",
  softBouncedAt: "soft_bounced_at",
  bouncedAt: "bounced_at",
  complainedAt: "complained_at",
  rejectedAt: "rejected_at",
  unsubscribedAt: "unsubscribed_at",
  firstClickAt: "first_click_at",
  firstHumanClickAt: "first_human_click_at",
  firstOpenAt: "first_open_at",
  firstHumanOpenAt: "first_human_open_at",
} as const satisfies Record<MessageFact, keyof DB["messages"]>;

/** Whether a message has `fact`, as SQL. */
export function countedFlag(fact: CountedFact): RawBuilder<unknown> {
  if (fact === "trackedClicks") return sql`tracked_clicks = 1`;
  if (fact === "trackedOpens") return sql`tracked_opens = 1`;
  return sql`${sql.ref(FACT_COLUMNS[fact])} IS NOT NULL`;
}

const GROUP_COLUMNS = {
  workflow: ["workflow_id"],
  version: ["workflow_id", "workflow_version"],
  step: ["workflow_id", "step_id"],
  version_step: ["workflow_id", "workflow_version", "step_id"],
} as const satisfies Record<CountDimension, readonly (keyof DB["messages"])[]>;

interface CountRow {
  bucket: number;
  state: string;
  reason: string | null;
  workflow_id?: string;
  workflow_version?: number;
  step_id?: string;
  n: number;
  [fact: `has_${string}`]: number;
}

/** The SQL that counts the messages `query` asks for in project `projectId`. */
export function messageCountsQuery(
  dialect: StoreDialect,
  projectId: string,
  query: MessageCountQuery,
): RawBuilder<CountRow> {
  const cohort = sql.raw(MESSAGE_COHORT_AT);
  // The interval starts are inlined, as numbers checked here, so a long period stays within
  // the store's limit on bound parameters.
  for (const start of query.intervalStarts) {
    if (!Number.isSafeInteger(start)) throw new Error("an interval start must be an integer");
  }
  if (query.period === null && query.intervalStarts.length > 0) {
    throw new Error("intervals need a period");
  }
  const bucket =
    query.intervalStarts.length === 0
      ? sql`0`
      : sql`CASE ${sql.join(
          query.intervalStarts.map(
            (start, i) => sql`WHEN ${cohort} < ${sql.lit(start)} THEN ${sql.lit(i)}`,
          ),
          sql` `,
        )} ELSE ${sql.lit(query.intervalStarts.length)} END`;
  const groups = query.groupBy === null ? [] : GROUP_COLUMNS[query.groupBy];
  const facts = query.facts.map((fact) => ({
    flag: countedFlag(fact),
    // Quoted, so Postgres keeps the fact's capitals in the column name.
    alias: sql.id(`has_${fact}`),
  }));
  const filters = [
    query.workflowId === null ? null : sql`AND workflow_id = ${query.workflowId}`,
    query.version === null ? null : sql`AND workflow_version = ${query.version}`,
    query.stepId === null ? null : sql`AND step_id = ${query.stepId}`,
  ].filter((filter) => filter !== null);
  let where: RawBuilder<unknown>;
  if (query.period === null) {
    where = sql`project_id = ${projectId}`;
  } else if (query.period.by === "cohort") {
    where = sql`project_id = ${projectId} AND ${cohort} >= ${query.period.from} AND ${cohort} < ${query.period.to}`;
  } else {
    // The messages of the workflow's runs started in the period, found through each run's
    // (project_id, run_id) prefix of the messages' unique key. The workflow is chosen through the
    // runs, not with a filter on the messages, which would let SQLite read all of its messages.
    if (query.intervalStarts.length > 0) throw new Error("runs_started takes no intervals");
    where = sql`project_id = ${projectId} AND run_id IN (SELECT id FROM runs ${dialect.indexHint(RUNS_BY_START)}
      WHERE project_id = ${projectId} AND workflow_id = ${query.period.workflowId}
        AND created_at >= ${query.period.from} AND created_at < ${query.period.to})`;
  }
  const keys = [
    sql`bucket`,
    sql`state`,
    sql`reason`,
    ...groups.map((column) => sql.ref(column)),
    ...facts.map((f) => f.alias),
  ];
  return sql<CountRow>`SELECT ${sql.join([
    sql`${bucket} AS bucket`,
    sql`state`,
    sql`reason`,
    ...groups.map((column) => sql.ref(column)),
    ...facts.map((f) => sql`${f.flag} AS ${f.alias}`),
    sql`COUNT(*) AS n`,
  ])}
    FROM messages
    WHERE ${where}
    ${filters.length === 0 ? sql`` : sql.join(filters, sql` `)}
    GROUP BY ${sql.join(keys)}`;
}

export async function countMessages(
  db: Kysely<DB>,
  dialect: StoreDialect,
  projectId: string,
  query: MessageCountQuery,
): Promise<MessageCount[]> {
  const { rows } = await messageCountsQuery(dialect, projectId, query).execute(db);
  return rows.map((row) => {
    // Migration 13 left `''` and version 0 on the messages whose run was already gone: no known workflow.
    const known = row.workflow_id !== UNKNOWN_WORKFLOW;
    return {
      interval: Number(row.bucket),
      workflowId: known ? (row.workflow_id ?? null) : null,
      version: !known || row.workflow_version === undefined ? null : Number(row.workflow_version),
      stepId: row.step_id ?? null,
      state: row.state as MessageState,
      reason: row.reason,
      has: Object.fromEntries(query.facts.map((fact) => [fact, Number(row[`has_${fact}`]) === 1])),
      count: Number(row.n),
    };
  });
}
