// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectTx,
  drainDeliveries,
  drainOutbox,
  migrateSqlite,
  readDueWakes,
  replaceDueWakes,
  sqliteStoreDialect,
  WAKE_RETRY_MS,
  wakeForPendingOutbox,
  type DB,
  type StoreAccess,
} from "@customer-lite/adapter-sql";
import type {
  BoundExecute,
  Clock,
  CommandRegistry,
  DeliveryQueue,
  IdGenerator,
  OperatorAlerts,
  ProjectExecutor,
  ProjectStorePurger,
  WebhookQueue,
  ProjectScope,
  WakeHandler,
} from "@customer-lite/core";
import {
  EMAIL_PREVIEW_READ,
  logError,
  PROJECT_STORE_PURGED,
  PROJECT_STORE_SCOPE_MISMATCH,
  purgedStoreAnswer,
} from "@customer-lite/core";
import { Kysely, SqliteDialect, sql } from "kysely";
import { DatabaseSync } from "node:sqlite";

// The ProjectExecutor on node:sqlite, for tests and development (ADR 0009).
// One database per project mirrors one Durable Object per project; commands
// for a project are serialized and each runs in a Kysely transaction. A purged
// store (ADR 0064) holds only its tombstone table, checked before the store
// migrates, runs, or writes anything.

const TOMBSTONE_TABLE = "project_tombstone";

export function nodeSqliteDialect(database: DatabaseSync): SqliteDialect {
  return new SqliteDialect({
    database: {
      close: () => database.close(),
      prepare(sql: string) {
        const statement = database.prepare(sql);
        return {
          reader: statement.columns().length > 0,
          all: (parameters: readonly unknown[]) => statement.all(...(parameters as never[])),
          run: (parameters: readonly unknown[]) => {
            const r = statement.run(...(parameters as never[]));
            return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
          },
          iterate: (parameters: readonly unknown[]) =>
            statement.iterate(...(parameters as never[])),
        };
      },
    },
  });
}

interface ProjectStore {
  scope: ProjectScope;
  db: Kysely<DB>;
  migrated: boolean;
  tail: Promise<unknown>;
  purged: boolean;
}

export interface NodeSqliteExecutorOptions<R extends CommandRegistry> {
  commands: R;
  clock: Clock;
  ids: IdGenerator;
  deliveryQueue: DeliveryQueue;
  /** Where committed alert occurrences go. */
  operatorAlerts: OperatorAlerts;
  /** Where the wake hands webhook outbox rows, as batches (ADR 0059); the injected sink of this target. */
  webhookQueue: WebhookQueue;
  onWake: WakeHandler<R>;
  /** Opens the database of one project; in-memory by default. */
  openDatabase?: (projectId: string) => DatabaseSync;
}

export interface NodeSqliteExecutor<R extends CommandRegistry>
  extends ProjectExecutor<R>, ProjectStorePurger {
  /**
   * Fires the project's wake as the Durable Object alarm does: runs the wake
   * handler if the earliest wake is due, then drains the outbox to the
   * delivery queue and, if a wake was due, to the operator alerts and the webhook
   * queue, whether the handler succeeded or threw. The due wakes
   * are cleared after the handler succeeds and replaced by one retry wake if it
   * fails; outbox rows left after the drain leave a retry wake. There is no
   * background timer; a handler or drain failure rejects after the retry wake
   * is registered.
   */
  runDueWakes(scope: ProjectScope): Promise<void>;
}

export function createNodeSqliteExecutor<R extends CommandRegistry>(
  options: NodeSqliteExecutorOptions<R>,
): NodeSqliteExecutor<R> {
  const stores = new Map<string, ProjectStore>();
  const open = options.openDatabase ?? (() => new DatabaseSync(":memory:"));

  const storeFor = (scope: ProjectScope): ProjectStore => {
    let store = stores.get(scope.projectId);
    if (store === undefined) {
      const database = open(scope.projectId);
      // Read synchronously, at open, so that every path, runDueWakes's early return included,
      // sees the tombstone before it touches the store; SQLite only (ADR 0079, decision 12).
      const purged =
        database
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(TOMBSTONE_TABLE) !== undefined;
      const db = new Kysely<DB>({ dialect: nodeSqliteDialect(database) });
      store = {
        scope,
        db,
        tail: Promise.resolve(),
        purged,
        migrated: false,
      };
      stores.set(scope.projectId, store);
    }
    if (store.scope.workspaceId !== scope.workspaceId)
      throw new Error(PROJECT_STORE_SCOPE_MISMATCH);
    return store;
  };

  /** Serializes work on one project's store. */
  const serialized = <T>(
    store: ProjectStore,
    work: () => Promise<T>,
    migrate = true,
  ): Promise<T> => {
    const result = store.tail.then(async () => {
      if (migrate && !store.purged && !store.migrated) {
        await store.db.transaction().execute((trx) => migrateSqlite(trx, options.clock.now()));
        store.migrated = true;
      }
      return work();
    });
    store.tail = result.catch(() => {});
    return result;
  };

  const runCommand = (store: ProjectStore, command: string, input: unknown) =>
    store.db.transaction().execute((trx) => {
      const tx = createProjectTx(trx, sqliteStoreDialect, store.scope.projectId, () =>
        options.clock.now(),
      );
      const run = options.commands[command];
      if (run === undefined) throw new Error(`unknown command ${command}`);
      return run(tx, input, { scope: store.scope, clock: options.clock, ids: options.ids });
    });

  const access =
    (store: ProjectStore): StoreAccess =>
    (work) =>
      serialized(store, () => work(store.db));
  const drain = (store: ProjectStore) =>
    drainOutbox(access(store), store.scope, options, options.clock.now());
  const drainDeliveriesOf = (store: ProjectStore) =>
    drainDeliveries(access(store), store.scope.projectId, options);

  const executor: NodeSqliteExecutor<R> = {
    async execute(scope, command, input) {
      const store = storeFor(scope);
      const output = await serialized(
        store,
        async () => {
          if (
            command === EMAIL_PREVIEW_READ &&
            !store.purged &&
            !(await sqliteStoreDialect.tableExists(store.db, "customers"))
          )
            return null;
          if (!store.purged) return runCommand(store, command, input);
          const answer = purgedStoreAnswer(command);
          if (answer === null) throw new Error(PROJECT_STORE_PURGED);
          return answer.output;
        },
        command !== EMAIL_PREVIEW_READ,
      );
      if (store.purged || command === EMAIL_PREVIEW_READ) return output as never;
      // Only delivery jobs, so a slow OperatorAlerts never delays the command; a
      // failed drain does not fail the committed command, and the next drain sends the rows.
      await drainDeliveriesOf(store).catch(() => {});
      return output as never;
    },

    /** Drops every table and writes the tombstone in one transaction (ADR 0064). */
    async purge(scope, purgedAt) {
      const store = storeFor(scope);
      await serialized(store, async () => {
        if (store.purged) return;
        await store.db.transaction().execute(async (trx) => {
          const { rows } = await sql<{ name: string }>`
            SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`.execute(
            trx,
          );
          for (const { name } of rows) await sql`DROP TABLE ${sql.table(name)}`.execute(trx);
          await sql`CREATE TABLE ${sql.table(TOMBSTONE_TABLE)} (project_id TEXT NOT NULL, purged_at INTEGER NOT NULL)`.execute(
            trx,
          );
          await sql`INSERT INTO ${sql.table(TOMBSTONE_TABLE)} VALUES (${scope.projectId}, ${purgedAt})`.execute(
            trx,
          );
        });
        store.purged = true;
      });
    },

    async runDueWakes(scope) {
      const store = storeFor(scope);
      if (store.purged) return;
      const { clock } = options;
      const inTransaction = (work: (trx: Kysely<DB>) => Promise<void>) =>
        serialized(store, () => store.db.transaction().execute(work));
      const now = clock.now();
      try {
        const dueWakes = await serialized(store, () =>
          readDueWakes(store.db, scope.projectId, now),
        );
        const due = dueWakes !== null;
        let handlerFailure: { error: unknown } | null = null;
        if (dueWakes !== null) {
          const execute = ((command: string, input: unknown) =>
            executor.execute(scope, command, input as never)) as BoundExecute<R>;
          try {
            const { more } = await options.onWake(execute, { scope });
            await inTransaction((trx) =>
              replaceDueWakes(
                trx,
                scope.projectId,
                dueWakes,
                more ? clock.now() : null,
                clock.now(),
              ),
            );
          } catch (error) {
            await inTransaction((trx) =>
              replaceDueWakes(
                trx,
                scope.projectId,
                dueWakes,
                clock.now() + WAKE_RETRY_MS,
                clock.now(),
              ),
            );
            handlerFailure = { error };
          }
        }
        // Alert occurrences and webhook rows only from a due wake, so an early call does not cut
        // their retry delays short; a failed handler does not hold them back (ADR 0059).
        const drained = await (due ? drain(store) : drainDeliveriesOf(store)).then(
          () => null,
          (error: unknown) => ({ error }),
        );
        // The handler's failure first: it is what the caller asked to run. The drain's beside it
        // is logged, as the Durable Object reports both.
        if (handlerFailure !== null && drained !== null) {
          logError("the wake's outbox drain failed too", drained.error);
        }
        const failure = handlerFailure ?? drained;
        if (failure !== null) throw failure.error;
      } finally {
        await inTransaction((trx) => wakeForPendingOutbox(trx, scope.projectId, clock.now()));
      }
    },
  };
  return executor;
}
