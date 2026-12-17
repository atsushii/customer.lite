// SPDX-License-Identifier: AGPL-3.0-only
import {
  createProjectTx,
  drainDeliveries,
  drainOutbox,
  DurableObjectSqlDialect,
  migrateSqlite,
  nextWakeAt,
  readDueWakes,
  replaceDueWakes,
  sqliteStoreDialect,
  WAKE_RETRY_MS,
  wakeForPendingOutbox,
  type DB,
  type DueWakes,
} from "@customer-lite/adapter-sql";
import {
  type BoundExecute,
  type Clock,
  type CommandRegistry,
  type DeliveryQueue,
  type IdGenerator,
  EMAIL_PREVIEW_READ,
  logError,
  type OperatorAlerts,
  PROJECT_STORE_PURGED,
  PROJECT_STORE_SCOPE_MISMATCH,
  purgedStoreAnswer,
  type WebhookQueue,
  type ProjectExecutor,
  type ProjectScope,
  type ProjectStorePurger,
  type WakeHandler,
} from "@customer-lite/core";
import { DurableObject } from "cloudflare:workers";
import { Kysely } from "kysely";

// The ProjectExecutor on Cloudflare: one SQLite Durable Object per project
// (ADR 0010). Each command runs inside ctx.storage.transaction(); the alarm is
// armed inside that transaction callback and re-armed after every wake (ADR 0011).
// A purged store (ADR 0064) holds only its tombstone, a `project_tombstone` table checked on
// every entry before the store migrates, runs, or writes anything; the WorkspaceBudget store and
// node-sqlite keep theirs the same way.

export interface ProjectDurableObjectDeps {
  clock: Clock;
  ids: IdGenerator;
  deliveryQueue: DeliveryQueue;
  /** Where committed alert occurrences go; the composition root passes `noOperatorAlerts` by default. */
  operatorAlerts: OperatorAlerts;
  /** Where the wake hands webhook outbox rows, as batches (ADR 0059). */
  webhookQueue: WebhookQueue;
}

export interface ProjectDurableObjectOptions<R extends CommandRegistry, Env> {
  commands: R;
  /** Given the store's project and the Worker's environment, for what the wake reads from it. */
  onWake: WakeHandler<R, { scope: ProjectScope; env: Env }>;
  deps: (env: Env) => ProjectDurableObjectDeps;
  /** Reports failures that must not escape the alarm handler. */
  reportError?: (where: string, error: unknown) => void;
}

/**
 * A command's result crossing the RPC boundary. Failures travel as values and
 * are rethrown by the executor, so a refused or rolled-back command is an
 * ordinary result for the Durable Object, not an exception escaping it.
 */
export type ProjectCommandOutcome = { ok: true; output: unknown } | { ok: false; error: string };

/** The RPC surface of a project's Durable Object. */
export interface ProjectDurableObjectRpc {
  execute(scope: ProjectScope, command: string, input: unknown): Promise<ProjectCommandOutcome>;
  /** Empties the store down to its tombstone (ADR 0064); `ok` once the tombstone is stored. */
  purge(scope: ProjectScope, purgedAt: number): Promise<ProjectCommandOutcome>;
}

const BINDING_KEY = "project-binding";
const TOMBSTONE = "project_tombstone";

/** What a purged store keeps (ADR 0064): its project, and when it was purged. */
interface ProjectTombstone {
  projectId: string;
  purgedAt: number;
}

export type ProjectDurableObjectClass<Env> = new (
  ctx: DurableObjectState,
  env: Env,
) => DurableObject<Env> & ProjectDurableObjectRpc;

export function createProjectDurableObject<R extends CommandRegistry, Env>(
  options: ProjectDurableObjectOptions<R, Env>,
): ProjectDurableObjectClass<Env> {
  const reportError =
    options.reportError ?? ((where, error) => logError(`ProjectDO ${where}`, error));

  return class ProjectDurableObject extends DurableObject<Env> implements ProjectDurableObjectRpc {
    readonly #db: Kysely<DB>;
    readonly #deps: ProjectDurableObjectDeps;
    #scope: ProjectScope | undefined;
    /** Set from the stored tombstone, and from the start of a purge, which this instance finishes. */
    #purged: boolean;
    #migrated = false;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      this.#db = new Kysely<DB>({ dialect: new DurableObjectSqlDialect(ctx.storage.sql) });
      this.#deps = options.deps(env);
      this.#purged = this.#tombstone() !== undefined;
      if (this.#purged) return;
      void ctx.blockConcurrencyWhile(async () => {
        this.#scope = await ctx.storage.get<ProjectScope>(BINDING_KEY);
      });
    }

    /** A preview reads only the original customer/event tables. Migrations belong to other entry points. */
    async #ensureMigrated(): Promise<void> {
      await this.ctx.blockConcurrencyWhile(async () => {
        await this.ctx.storage.transaction(() => migrateSqlite(this.#db, this.#deps.clock.now()));
        this.#migrated = true;
      });
    }

    #tombstone(): ProjectTombstone | undefined {
      const sql = this.ctx.storage.sql;
      const exists = sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", TOMBSTONE)
        .toArray();
      if (exists.length === 0) return undefined;
      return sql
        .exec<{ project_id: string; purged_at: number }>(
          `SELECT project_id, purged_at FROM ${TOMBSTONE}`,
        )
        .toArray()
        .map((row) => ({ projectId: row.project_id, purgedAt: row.purged_at }))[0];
    }

    /** Whether the store is bound to another project or workspace than the scope's. */
    #boundElsewhere(scope: ProjectScope): boolean {
      return (
        this.#scope !== undefined &&
        (this.#scope.projectId !== scope.projectId || this.#scope.workspaceId !== scope.workspaceId)
      );
    }

    /** A project's store serves exactly one project: the first scope binds it, any other is refused. */
    async #bind(scope: ProjectScope): Promise<ProjectScope> {
      if (this.#scope === undefined) {
        const binding = { workspaceId: scope.workspaceId, projectId: scope.projectId };
        await this.ctx.storage.put(BINDING_KEY, binding);
        this.#scope = scope;
      }
      if (this.#boundElsewhere(scope)) throw new Error(PROJECT_STORE_SCOPE_MISMATCH);
      return this.#scope;
    }

    #projectId(): string {
      if (this.#scope === undefined) throw new Error("project store is not bound");
      return this.#scope.projectId;
    }

    /** Sets the alarm to the earliest wake; called inside the transaction callback. */
    async #armAlarm(): Promise<void> {
      const next = await nextWakeAt(this.#db, this.#projectId());
      const current = await this.ctx.storage.getAlarm();
      if (next === null) {
        if (current !== null) await this.ctx.storage.deleteAlarm();
      } else if (current !== next) {
        await this.ctx.storage.setAlarm(next);
      }
    }

    async #runCommand(command: string, input: unknown): Promise<unknown> {
      const run = options.commands[command];
      if (run === undefined) throw new Error(`unknown command ${command}`);
      const scope = this.#scope!;
      return this.ctx.storage.transaction(async () => {
        const { clock, ids } = this.#deps;
        const tx = createProjectTx(this.#db, sqliteStoreDialect, scope.projectId, () =>
          clock.now(),
        );
        const output = await run(tx, input, { scope, clock, ids });
        if (command !== EMAIL_PREVIEW_READ) await this.#armAlarm();
        return output;
      });
    }

    /**
     * Hands committed outbox entries to the queue and the alerts, and the webhook outbox's rows
     * to the webhooks queue: external I/O, so outside any transaction.
     */
    #drainOutbox(): Promise<void> {
      return drainOutbox(
        (work) => work(this.#db),
        this.#scope!,
        this.#deps,
        this.#deps.clock.now(),
      );
    }

    /** Hands committed delivery jobs to the queue; alert occurrences wait for the alarm. */
    #drainDeliveries(): Promise<void> {
      return drainDeliveries((work) => work(this.#db), this.#projectId(), this.#deps);
    }

    async execute(
      scope: ProjectScope,
      command: string,
      input: unknown,
    ): Promise<ProjectCommandOutcome> {
      let output: unknown;
      try {
        if (command !== EMAIL_PREVIEW_READ && !this.#purged && !this.#migrated)
          await this.#ensureMigrated();
        if (this.#purged) {
          const answer = purgedStoreAnswer(command);
          return answer === null
            ? { ok: false, error: PROJECT_STORE_PURGED }
            : { ok: true, ...answer };
        }
        if (command === EMAIL_PREVIEW_READ && this.#scope === undefined)
          return { ok: true, output: null };
        await this.#bind(scope);
        output = await this.#runCommand(command, input);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (command === EMAIL_PREVIEW_READ) return { ok: true, output };
      try {
        // Only delivery jobs: a slow OperatorAlerts must not delay the command.
        await this.#drainDeliveries();
      } catch (error) {
        // The outbox wake retries the drain from the alarm.
        reportError("outbox drain", error);
      }
      return { ok: true, output };
    }

    /**
     * Empties the store down to its tombstone (ADR 0064 as amended): drops every table, deletes
     * every key-value entry, and writes the tombstone in one transaction, so no restart finds the
     * store neither open nor purged; then deletes the alarm. An alarm that fires before that finds
     * the tombstone and does nothing. A repeat answers the first tombstone.
     */
    async purge(scope: ProjectScope, purgedAt: number): Promise<ProjectCommandOutcome> {
      const stored = this.#tombstone();
      if (stored !== undefined) return { ok: true, output: stored };
      if (this.#boundElsewhere(scope)) return { ok: false, error: PROJECT_STORE_SCOPE_MISMATCH };
      try {
        const storage = this.ctx.storage;
        storage.transactionSync(() => {
          const tables = storage.sql
            .exec<{ name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 7) <> 'sqlite_'",
            )
            .toArray();
          for (const { name } of tables) storage.sql.exec(`DROP TABLE "${name}"`);
          // SQLite's own counters of the dropped tables, which cannot be dropped.
          const counters = storage.sql
            .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
            .toArray();
          if (counters.length > 0) storage.sql.exec("DELETE FROM sqlite_sequence");
          const keys = [...storage.kv.list()].map(([key]) => key);
          for (const key of keys) storage.kv.delete(key);
          storage.sql.exec(
            `CREATE TABLE ${TOMBSTONE} (project_id TEXT NOT NULL, purged_at INTEGER NOT NULL)`,
          );
          storage.sql.exec(
            `INSERT INTO ${TOMBSTONE} (project_id, purged_at) VALUES (?, ?)`,
            scope.projectId,
            purgedAt,
          );
        });
        this.#purged = true;
        this.#scope = undefined;
        await storage.deleteAlarm();
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      return { ok: true, output: this.#tombstone() };
    }

    async #replaceDueWakes(due: DueWakes, then: number | null): Promise<void> {
      const projectId = this.#projectId();
      const now = this.#deps.clock.now();
      await this.ctx.storage.transaction(() =>
        replaceDueWakes(this.#db, projectId, due, then, now),
      );
    }

    /**
     * Fires the wake: runs the handler if the earliest wake is due by the
     * injected clock, and clears the wakes it found due only after it succeeds (ADR 0011); a wake
     * registered while it ran survives (ADR 0079, decision 11).
     * A failed handler leaves one retry wake; an interrupted one leaves the due
     * wakes, which the platform's alarm retry fires again. The outbox is drained
     * whether the handler succeeds or throws (ADR 0059). Re-arms in `finally`.
     */
    override async alarm(): Promise<void> {
      if (!this.#migrated && !this.#purged && this.#scope !== undefined)
        await this.#ensureMigrated();
      // A purge can clear the binding while the first wake waits for migrations.
      if (this.#purged || this.#scope === undefined) return;
      const projectId = this.#scope.projectId;
      const { clock } = this.#deps;
      const now = clock.now();
      let progressed = false;
      let due = false;
      try {
        const dueWakes = await readDueWakes(this.#db, projectId, now);
        due = dueWakes !== null;
        let handlerFailure: { error: unknown } | null = null;
        if (dueWakes !== null) {
          const execute = ((command: string, input: unknown) =>
            this.#runCommand(command, input)) as BoundExecute<R>;
          try {
            const { more } = await options.onWake(execute, { scope: this.#scope!, env: this.env });
            await this.#replaceDueWakes(dueWakes, more ? clock.now() : null);
            progressed = true;
          } catch (error) {
            // Keep the wake, but as one retry later, so re-arming elsewhere cannot make it spin.
            await this.#replaceDueWakes(dueWakes, clock.now() + WAKE_RETRY_MS);
            handlerFailure = { error };
          }
        }
        // Alert occurrences and webhook rows are handed over only from a due wake, so an early
        // alarm does not cut their retry delays short; delivery jobs at every alarm. A failed
        // handler does not hold them back.
        try {
          await (due ? this.#drainOutbox() : this.#drainDeliveries());
        } finally {
          if (handlerFailure !== null) reportError("alarm", handlerFailure.error);
        }
      } catch (error) {
        reportError("alarm", error);
      } finally {
        // A purge that ran while this wake waited left nothing to re-arm.
        if (!this.#purged) await this.#rearm(projectId, progressed);
      }
    }

    /** Re-arms the alarm after a wake, inside a transaction. */
    #rearm(projectId: string, progressed: boolean): Promise<void> {
      const { clock } = this.#deps;
      return this.ctx.storage.transaction(async () => {
        await wakeForPendingOutbox(this.#db, projectId, clock.now());
        await this.#armAlarm();
        // The platform fired before the injected clock says any wake is due
        // (tests move that clock by hand): wait instead of firing again at once.
        const alarm = await this.ctx.storage.getAlarm();
        if (!progressed && alarm !== null && alarm <= Date.now()) {
          await this.ctx.storage.setAlarm(Date.now() + WAKE_RETRY_MS);
        }
      });
    }
  };
}

/** Purges the Durable Object named after the scope's project (ADR 0064). */
export function createDurableObjectProjectStorePurger(
  namespace: DurableObjectNamespace,
): ProjectStorePurger {
  return {
    async purge(scope, purgedAt) {
      const stub = namespace.get(
        namespace.idFromName(scope.projectId),
      ) as unknown as ProjectDurableObjectRpc;
      const outcome = await stub.purge(scope, purgedAt);
      if (!outcome.ok) throw new Error(outcome.error);
    },
  };
}

/** Routes each command to the Durable Object named after the scope's project. */
export function createDurableObjectProjectExecutor<R extends CommandRegistry>(
  namespace: DurableObjectNamespace,
): ProjectExecutor<R> {
  return {
    async execute(scope, command, input) {
      const stub = namespace.get(
        namespace.idFromName(scope.projectId),
      ) as unknown as ProjectDurableObjectRpc;
      const outcome = await stub.execute(scope, command, input);
      if (!outcome.ok) throw new Error(outcome.error);
      return outcome.output as never;
    },
  };
}
