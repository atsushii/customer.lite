// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectTx,
  drainDeliveries,
  drainOutbox,
  nextWakeAt,
  postgresStoreDialect,
  readDueWakes,
  replaceDueWakes,
  WAKE_RETRY_MS,
  wakeForPendingOutbox,
  type DB,
  type DueWakes,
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
  ProjectScope,
  ProjectStorePurger,
  WakeHandler,
  WebhookQueue,
} from "@customer-lite/core";
import {
  EMAIL_PREVIEW_READ,
  logError,
  PROJECT_STORE_PURGED,
  PROJECT_STORE_SCOPE_MISMATCH,
  purgedStoreAnswer,
} from "@customer-lite/core";
import { Kysely, sql } from "kysely";
import { inTransaction as inSessionTransaction, withPooledSession } from "./pooled-session";
import type { PostgresPool } from "./session";
import { PostgresSessionDialect } from "./session-dialect";
import { PURGE_STATEMENT_TIMEOUT_MS, STATEMENT_TIMEOUT_MS, transactionTimeouts } from "./timeouts";

// The ProjectExecutor on Postgres (ADR 0079, decisions 10 and 12). Every project's rows live in the
// shared `project` schema. Each command, and each step of a drain or a wake, is one READ COMMITTED
// transaction that takes the project's lock, names the project for row-level security, and reads
// the project's tombstone and workspace binding before it runs anything; at its end it records the
// project's next wake in `runtime.project_wakeups` for the scheduler. Nothing reads `project`
// outside such a transaction.

export interface PostgresProjectExecutorOptions<R extends CommandRegistry> {
  /** Where each transaction borrows its session: a `pg.Pool` of the app role. */
  pool: PostgresPool;
  commands: R;
  clock: Clock;
  ids: IdGenerator;
  deliveryQueue: DeliveryQueue;
  /** Where committed alert occurrences go. */
  operatorAlerts: OperatorAlerts;
  /** Where the wake hands webhook outbox rows, as batches (ADR 0059). */
  webhookQueue: WebhookQueue;
  onWake: WakeHandler<R>;
}

export interface PostgresProjectExecutor<R extends CommandRegistry>
  extends ProjectExecutor<R>, ProjectStorePurger {
  /**
   * Fires the project's wake, as the scheduler does when `runtime.project_wakeups` says it is due:
   * runs the wake handler if a wake is due by the injected clock, settles the wakes it found due
   * (ADR 0079, decision 11), then drains the outbox, as node-sqlite's `runDueWakes` does. Each
   * step is its own transaction, and the wake borrows one session at a time, so a scheduler that
   * runs fewer wakes at once than its pool has sessions never waits for one. Rejects with the
   * handler's or the drain's failure after the retry wake is registered. Does nothing for a project
   * purged before it starts; one purged while it runs makes the drain reject with
   * `PROJECT_STORE_PURGED`, and leaves nothing behind. Rejects a scope whose workspace is not the
   * project's, as every entry does.
   */
  runDueWakes(scope: ProjectScope): Promise<void>;
}

/**
 * The work of one transaction: the project's store, or null when the project is purged; and
 * whether a command has bound the project to its workspace (it has, once this one binds it).
 */
type TransactionWork<T> = (db: Kysely<DB> | null, bound: boolean) => Promise<T>;

interface TransactionSettings {
  /** Whether the transaction ends by recording the project's next wake; a read-only one does not. */
  recordWake: boolean;
  /** Whether an unbound project is bound to the scope's workspace: only a writing command binds. */
  bind: boolean;
  statementTimeoutMs: number;
}

const COMMAND: TransactionSettings = {
  recordWake: true,
  bind: true,
  statementTimeoutMs: STATEMENT_TIMEOUT_MS,
};
/** A step of a drain or a wake: it writes, but only to a project a command bound. */
const STEP: TransactionSettings = { ...COMMAND, bind: false };
/** An email preview reads only: it neither binds the project nor records its wake. */
const PREVIEW: TransactionSettings = { ...COMMAND, recordWake: false, bind: false };
/** A purge: one `DELETE` per table may sweep a large project's rows. */
const PURGE: TransactionSettings = {
  recordWake: false,
  bind: false,
  statementTimeoutMs: PURGE_STATEMENT_TIMEOUT_MS,
};

export function createPostgresProjectExecutor<R extends CommandRegistry>(
  options: PostgresProjectExecutorOptions<R>,
): PostgresProjectExecutor<R> {
  const { clock } = options;

  /**
   * Runs `work` in one transaction of the scope's project (decision 10): READ COMMITTED; the
   * project named for row-level security, the `project` schema first on the search path, and the
   * timeouts, all by `set_config(…, true)` with bound values, so they end with the transaction; the
   * project's advisory lock; then its tombstone and the workspace it is bound to. A scope of
   * another workspace is refused, as the Durable Object refuses it; with `bind`, an unbound
   * project is bound to the scope's. With `recordWake`, it then writes the project's next wake to
   * `runtime.project_wakeups` if that changed. One `ProjectTx` at most per transaction, created by
   * `work`.
   */
  function inTransaction<T>(
    scope: ProjectScope,
    work: TransactionWork<T>,
    { recordWake, bind, statementTimeoutMs }: TransactionSettings = COMMAND,
  ): Promise<T> {
    const { projectId } = scope;
    const settings = {
      "app.project_id": projectId,
      search_path: "project",
      ...transactionTimeouts(statementTimeoutMs),
    };
    return withPooledSession(options.pool, (pooled) =>
      inSessionTransaction(pooled, "read committed", settings, async (session) => {
        // The one-key space: the migration runner's session lock uses the two-key space.
        await session.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [projectId]);
        const { rows } = await session.query(
          `SELECT EXISTS (SELECT 1 FROM runtime.project_tombstones WHERE project_id = $1) AS purged,
                  (SELECT workspace_id FROM runtime.project_bindings WHERE project_id = $1) AS workspace_id`,
          [projectId],
        );
        const state = rows[0] as { purged: boolean; workspace_id: string | null };
        if (!state.purged && state.workspace_id === null && bind) {
          await session.query(
            "INSERT INTO runtime.project_bindings (project_id, workspace_id) VALUES ($1, $2)",
            [projectId, scope.workspaceId],
          );
        } else if (
          !state.purged &&
          state.workspace_id !== null &&
          state.workspace_id !== scope.workspaceId
        ) {
          throw new Error(PROJECT_STORE_SCOPE_MISMATCH);
        }
        const db = state.purged
          ? null
          : new Kysely<DB>({ dialect: new PostgresSessionDialect(session) });
        const result = await work(db, state.workspace_id !== null || bind);
        if (db !== null && recordWake) await recordNextWake(db, projectId);
        return result;
      }),
    );
  }

  /**
   * Writes the project's next wake (`nextWakeAt`: null while its workspace is closed) to
   * `runtime.project_wakeups`, only when it differs from the row's, as the Durable Object compares
   * before it arms its alarm. Never touches the scheduler's lease.
   */
  async function recordNextWake(db: Kysely<DB>, projectId: string): Promise<void> {
    const next = await nextWakeAt(db, projectId);
    if (next === null) {
      await sql`UPDATE runtime.project_wakeups SET next_at = NULL
        WHERE project_id = ${projectId} AND next_at IS NOT NULL`.execute(db);
    } else {
      await sql`INSERT INTO runtime.project_wakeups AS w (project_id, next_at)
        VALUES (${projectId}, ${next})
        ON CONFLICT (project_id) DO UPDATE SET next_at = EXCLUDED.next_at
        WHERE w.next_at IS DISTINCT FROM EXCLUDED.next_at`.execute(db);
    }
  }

  /**
   * One drain's access: each piece in its own transaction, one after another, so a drain whose kinds
   * run side by side still borrows one session at a time; a purged project has nothing to drain.
   */
  const access = (scope: ProjectScope): StoreAccess => {
    let tail: Promise<unknown> = Promise.resolve();
    return (work) => {
      const piece = tail.then(() =>
        inTransaction(
          scope,
          (db) => {
            if (db === null) throw new Error(PROJECT_STORE_PURGED);
            return work(db);
          },
          STEP,
        ),
      );
      tail = piece.catch(() => undefined);
      return piece;
    };
  };

  const runCommand = (scope: ProjectScope, command: string, input: unknown) => {
    const run = options.commands[command];
    if (run === undefined) throw new Error(`unknown command ${command}`);
    // The email preview reads only, so it records no wake; and it reads a project that never ran a
    // command as an empty one, since every project's tables exist: no store-existence gate.
    return inTransaction(
      scope,
      async (db) => {
        if (db === null) {
          const answer = purgedStoreAnswer(command);
          if (answer === null) throw new Error(PROJECT_STORE_PURGED);
          return { output: answer.output, purged: true };
        }
        const tx = createProjectTx(db, postgresStoreDialect, scope.projectId, () => clock.now());
        const output = await run(tx, input, { scope, clock, ids: options.ids });
        return { output, purged: false };
      },
      command === EMAIL_PREVIEW_READ ? PREVIEW : COMMAND,
    );
  };

  const drainDeliveriesOf = (scope: ProjectScope) =>
    drainDeliveries(access(scope), scope.projectId, options);

  const executor: PostgresProjectExecutor<R> = {
    async execute(scope, command, input) {
      const { output, purged } = await runCommand(scope, command, input);
      if (purged || command === EMAIL_PREVIEW_READ) return output as never;
      // After commit, as the Durable Object does: only delivery jobs, so a slow OperatorAlerts
      // never delays the command. A failed drain does not fail the committed command: the wake
      // every outbox write registers drains the rows.
      await drainDeliveriesOf(scope).catch((error: unknown) =>
        logError("the outbox drain after a command failed", error),
      );
      return output as never;
    },

    /**
     * Purges the project (ADR 0064, ADR 0079 decision 12) in one transaction under its lock:
     * deletes its rows from every table of the `project` schema, listed from the catalog (never
     * TRUNCATE, which row-level security does not filter), deletes its wake row and its workspace
     * binding, and writes its tombstone. A purged project changes nothing; a scope of another
     * workspace is refused.
     */
    async purge(scope, purgedAt) {
      const { projectId } = scope;
      await inTransaction(
        scope,
        async (db) => {
          if (db === null) return;
          const { rows } = await sql<{ name: string }>`
            SELECT c.relname AS name FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'project' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
             ORDER BY c.relname`.execute(db);
          for (const { name } of rows) {
            await sql`DELETE FROM ${sql.id("project", name)} WHERE project_id = ${projectId}`.execute(
              db,
            );
          }
          await sql`DELETE FROM runtime.project_wakeups WHERE project_id = ${projectId}`.execute(
            db,
          );
          await sql`DELETE FROM runtime.project_bindings WHERE project_id = ${projectId}`.execute(
            db,
          );
          await sql`INSERT INTO runtime.project_tombstones (project_id, purged_at)
            VALUES (${projectId}, ${purgedAt})`.execute(db);
        },
        PURGE,
      );
    },

    async runDueWakes(scope) {
      const { projectId } = scope;
      const now = clock.now();
      const settle = (due: DueWakes, then: number | null) =>
        inTransaction(
          scope,
          async (db) => {
            if (db !== null) await replaceDueWakes(db, projectId, due, then, clock.now());
          },
          STEP,
        );
      try {
        const read = await inTransaction(
          scope,
          // A project no command bound has nothing to wake, as the Durable Object's alarm finds.
          async (db, bound) =>
            db === null || !bound
              ? { skip: true as const }
              : { skip: false as const, due: await readDueWakes(db, projectId, now) },
          STEP,
        );
        if (read.skip) return;
        const dueWakes = read.due;
        let handlerFailure: { error: unknown } | null = null;
        if (dueWakes !== null) {
          const execute = ((command: string, input: unknown) =>
            executor.execute(scope, command, input as never)) as BoundExecute<R>;
          try {
            const { more } = await options.onWake(execute, { scope });
            await settle(dueWakes, more ? clock.now() : null);
          } catch (error) {
            await settle(dueWakes, clock.now() + WAKE_RETRY_MS);
            handlerFailure = { error };
          }
        }
        // Alert occurrences and webhook rows only from a due wake, so an early call does not cut
        // their retry delays short; a failed handler does not hold them back (ADR 0059).
        const drained = await (
          dueWakes !== null
            ? drainOutbox(access(scope), scope, options, clock.now())
            : drainDeliveriesOf(scope)
        ).then(
          () => null,
          (error: unknown) => ({ error }),
        );
        if (handlerFailure !== null && drained !== null) {
          logError("the wake's outbox drain failed too", drained.error);
        }
        const failure = handlerFailure ?? drained;
        if (failure !== null) throw failure.error;
      } finally {
        await inTransaction(
          scope,
          async (db) => {
            if (db !== null) await wakeForPendingOutbox(db, projectId, clock.now());
          },
          STEP,
        );
      }
    },
  };
  return executor;
}
