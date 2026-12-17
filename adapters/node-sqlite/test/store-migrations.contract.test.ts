// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectTx,
  customerByEmailQuery,
  firstRunQuery,
  messageCountsQuery,
  messageListQueries,
  migrateSqlite,
  pausedToReleaseCountQuery,
  pausedToReleaseQuery,
  planLimitedToReleaseQuery,
  leasesToReportQuery,
  runCountsQuery,
  runListQueries,
  sqliteStoreDialect,
  stepEndQuery,
  stepReachQuery,
  waitingCountQuery,
  type DB,
} from "@customer-lite/adapter-sql";
import { workflowMessageCounts } from "@customer-lite/core";
import { describeStoreMigrations } from "@customer-lite/testing-contracts";
import { CompiledQuery, Kysely } from "kysely";
import { DatabaseSync } from "node:sqlite";
import { nodeSqliteDialect } from "../src/index";

const now = () => Date.UTC(2026, 0, 1);

describeStoreMigrations("node-sqlite", () => ({
  async open(projectId, version) {
    const db = new Kysely<DB>({ dialect: nodeSqliteDialect(new DatabaseSync(":memory:")) });
    const planOf = async (query: { compile(db: Kysely<DB>): CompiledQuery<unknown> }) => {
      const compiled = query.compile(db);
      const plan = await db.executeQuery<{ detail: string }>(
        CompiledQuery.raw(`EXPLAIN QUERY PLAN ${compiled.sql}`, [...compiled.parameters]),
      );
      return plan.rows.map((row) => row.detail);
    };
    await db.transaction().execute((trx) => migrateSqlite(trx, now(), version));
    return {
      exec: async (statement, ...parameters) => {
        await db.executeQuery(CompiledQuery.raw(statement, parameters));
      },
      migrate: async () => {
        await db.transaction().execute((trx) => migrateSqlite(trx, now()));
      },
      read: (query) =>
        db
          .transaction()
          .execute((trx) => query(createProjectTx(trx, sqliteStoreDialect, projectId, now))),
      planOfMessageCount: (query) =>
        planOf(messageCountsQuery(sqliteStoreDialect, projectId, query)),
      planOfWorkflowReport: async (query, version) => ({
        started: await planOf(runCountsQuery(sqliteStoreDialect, projectId, query)),
        reached: await planOf(stepReachQuery(sqliteStoreDialect, projectId, query)),
        ended: await planOf(stepEndQuery(sqliteStoreDialect, projectId, query)),
        firstRun: await planOf(firstRunQuery(projectId, query.workflowId, version)),
        messages: await planOf(
          messageCountsQuery(sqliteStoreDialect, projectId, workflowMessageCounts(query)),
        ),
      }),
      planOfCustomerByEmail: (email) => planOf(customerByEmailQuery(projectId, email)),
      planOfWaitingMessages: async () => ({
        count: await planOf(waitingCountQuery(projectId, "welcome", "paused")),
        release: await planOf(pausedToReleaseQuery(projectId, 50)),
        releaseCount: await planOf(pausedToReleaseCountQuery(sqliteStoreDialect, projectId)),
        planLimitedRelease: await planOf(planLimitedToReleaseQuery(projectId, 50)),
        leasesToReport: await planOf(leasesToReportQuery(projectId, Date.UTC(2026, 10, 1), 21)),
      }),
      planOfMessageList: async (query) => {
        const reads = messageListQueries(sqliteStoreDialect, projectId, query);
        return {
          stop: reads.stop === null ? null : await planOf(reads.stop),
          rows: await planOf(reads.rows({ at: 0, id: "" })),
        };
      },
      planOfRunList: async (query) => {
        const reads = runListQueries(sqliteStoreDialect, projectId, query);
        return {
          stop: reads.stop === null ? null : await planOf(reads.stop),
          rows: await planOf(reads.rows({ at: 0, id: "" })),
        };
      },
    };
  },
}));
