// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectTx,
  customerByEmailQuery,
  DurableObjectSqlDialect,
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
import { env, runInDurableObject } from "cloudflare:test";
import { CompiledQuery, Kysely, type RawBuilder } from "kysely";

const now = () => Date.UTC(2026, 0, 1);

// The Durable Object migrates its store in its constructor, so a store at an
// earlier schema version is opened on a bare SQLite Durable Object instead,
// with the same dialect and migrations.
describeStoreMigrations("Durable Object", () => ({
  async open(projectId, version) {
    const stub = env.SQL_STORES.get(env.SQL_STORES.idFromName(projectId));
    const inStore = <T>(work: (db: Kysely<DB>, storage: DurableObjectStorage) => Promise<T>) =>
      runInDurableObject(stub, (_instance, state) =>
        work(
          new Kysely<DB>({ dialect: new DurableObjectSqlDialect(state.storage.sql) }),
          state.storage,
        ),
      );
    await inStore((db, storage) => storage.transaction(() => migrateSqlite(db, now(), version)));
    const explain = async (db: Kysely<DB>, compiled: CompiledQuery<unknown>) => {
      const plan = await db.executeQuery<{ detail: string }>(
        CompiledQuery.raw(`EXPLAIN QUERY PLAN ${compiled.sql}`, [...compiled.parameters]),
      );
      return plan.rows.map((row) => row.detail);
    };
    const planOf = (query: RawBuilder<unknown>) => inStore((db) => explain(db, query.compile(db)));
    return {
      exec: (statement, ...parameters) =>
        inStore(async (db) => {
          await db.executeQuery(CompiledQuery.raw(statement, parameters));
        }),
      migrate: () =>
        inStore(async (db, storage) => {
          await storage.transaction(() => migrateSqlite(db, now()));
        }),
      read: (query) =>
        inStore((db, storage) =>
          storage.transaction(() => query(createProjectTx(db, sqliteStoreDialect, projectId, now))),
        ),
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
      planOfMessageList: (query) =>
        inStore(async (db) => {
          const reads = messageListQueries(sqliteStoreDialect, projectId, query);
          return {
            stop: reads.stop === null ? null : await explain(db, reads.stop.compile(db)),
            rows: await explain(db, reads.rows({ at: 0, id: "" }).compile(db)),
          };
        }),
      planOfRunList: (query) =>
        inStore(async (db) => {
          const reads = runListQueries(sqliteStoreDialect, projectId, query);
          return {
            stop: reads.stop === null ? null : await explain(db, reads.stop.compile(db)),
            rows: await explain(db, reads.rows({ at: 0, id: "" }).compile(db)),
          };
        }),
    };
  },
}));
