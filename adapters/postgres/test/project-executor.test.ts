// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import {
  contractCommands,
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractWakeHandler,
  contractWebhookQueue,
  expectNoMixedSends,
} from "@customer-lite/testing-contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EMAIL_PREVIEW_READ, PROJECT_STORE_SCOPE_MISMATCH } from "@customer-lite/core";
import {
  createPostgresProjectExecutor,
  IDLE_IN_TRANSACTION_TIMEOUT_MS,
  LOCK_TIMEOUT_MS,
  migratePostgres,
  PURGE_STATEMENT_TIMEOUT_MS,
  postgresRuntimeMigrations,
  STATEMENT_TIMEOUT_MS,
  type PostgresPool,
} from "../src";
import { APP_ROLE, openPgliteDatabase, singleSessionPool, type PgliteDatabase } from "./pglite";
import { storedText } from "./stored-text";

// What the Postgres executor adds to the ProjectExecutor contract (ADR 0079, decision 10): the
// transaction each command runs in, and the next wake it records for the scheduler.

let database: PgliteDatabase;
let pool: PostgresPool;
beforeAll(async () => {
  database = await openPgliteDatabase();
  await database.asOwner(() =>
    migratePostgres(
      database.db,
      [
        { schema: "runtime", migrations: postgresRuntimeMigrations },
        { schema: "project", migrations: postgresProjectMigrations },
      ],
      1,
      APP_ROLE,
    ),
  );
  pool = singleSessionPool(database);
});
afterAll(() => database.close());
// An executor takes a contract send that mixes projects for a queue failure: fail the test here.
afterEach(expectNoMixedSends);

let projects = 0;
const newScope = () => scopeForTest("wsp_1", `prj_tx_${++projects}`);

/**
 * An executor of the contract's commands whose sessions record every statement into `sent`, its
 * bound values into `values`, and what each session was released with into `released`. `fail`
 * makes a statement fail with its error instead of reaching the database.
 */
function executorRecording(
  sent: string[] = [],
  fail: (text: string) => Error | undefined = () => undefined,
) {
  const clock = new ManualClock(Date.UTC(2026, 0, 1));
  const values: unknown[][] = [];
  const released: Array<Error | undefined> = [];
  const recording: PostgresPool = {
    async connect() {
      const session = await pool.connect();
      return {
        query: (text, params) => {
          sent.push(text.replace(/\s+/g, " ").trim());
          values.push(params ?? []);
          const error = fail(text);
          return error === undefined ? session.query(text, params) : Promise.reject(error);
        },
        release: (error) => {
          released.push(error);
          session.release(error);
        },
      };
    },
  };
  const executor = createPostgresProjectExecutor({
    pool: recording,
    commands: contractCommands,
    clock,
    ids: randomIdGenerator,
    deliveryQueue: contractDeliveryQueue([]),
    operatorAlerts: contractOperatorAlerts([]),
    webhookQueue: contractWebhookQueue([]),
    onWake: contractWakeHandler,
  });
  return { executor, clock, sent, values, released };
}

/**
 * An executor whose sessions record the project named for row-level security and the timeouts in
 * force after each statement `when` picks.
 */
function executorProbingSettings(when: (text: string) => boolean) {
  const seen: unknown[] = [];
  const probing: PostgresPool = {
    async connect() {
      const session = await pool.connect();
      return {
        query: async (text, params) => {
          const result = await session.query(text, params);
          if (when(text.trim())) {
            const { rows } = await session.query(
              `SELECT current_setting('app.project_id', true) AS project,
                      current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement,
                      current_setting('idle_in_transaction_session_timeout') AS idle`,
            );
            seen.push(rows[0]);
          }
          return result;
        },
        release: (error) => session.release(error),
      };
    },
  };
  const executor = createPostgresProjectExecutor({
    pool: probing,
    commands: contractCommands,
    clock: new ManualClock(0),
    ids: randomIdGenerator,
    deliveryQueue: contractDeliveryQueue([]),
    operatorAlerts: contractOperatorAlerts([]),
    webhookQueue: contractWebhookQueue([]),
    onWake: contractWakeHandler,
  });
  return { executor, seen };
}

/** The project's row of runtime.project_wakeups, with `xmin`, which changes when it is written. */
async function wakeRow(projectId: string) {
  const { rows } = await database.db.query<{ next_at: number | null; xmin: string }>(
    "SELECT next_at, xmin::text AS xmin FROM runtime.project_wakeups WHERE project_id = $1",
    [projectId],
  );
  return rows[0];
}

describe("the Postgres project executor's transaction", () => {
  it("names the project, the schema, and the timeouts for the transaction only, takes the project's lock, then reads its tombstone and workspace", async () => {
    const { executor, sent } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "getCustomer", { id: "c1" });
    expect(sent.slice(0, 4)).toEqual([
      "BEGIN ISOLATION LEVEL READ COMMITTED",
      "SELECT set_config('app.project_id', $1, true), set_config('search_path', $2, true), set_config('lock_timeout', $3, true), set_config('statement_timeout', $4, true), set_config('idle_in_transaction_session_timeout', $5, true)",
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      "SELECT EXISTS (SELECT 1 FROM runtime.project_tombstones WHERE project_id = $1) AS purged, (SELECT workspace_id FROM runtime.project_bindings WHERE project_id = $1) AS workspace_id",
    ]);
    expect(sent.at(-1)).toBe("COMMIT");
    expect(sent.filter((s) => /^SET\b/i.test(s))).toEqual([]);
  });

  it("leaves the session with no project, its own search path, and its own timeouts after a command", async () => {
    const { executor } = executorRecording();
    const before = (await database.db.query("SHOW search_path")).rows;
    await executor.execute(newScope(), "upsertCustomer", { id: "c1" });
    const { rows } = await database.db.query(
      `SELECT current_setting('app.project_id', true) AS project, current_setting('lock_timeout') AS lock,
              current_setting('statement_timeout') AS statement,
              current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    expect(rows).toEqual([{ project: "", lock: "0", statement: "0", idle: "0" }]);
    expect((await database.db.query("SHOW search_path")).rows).toEqual(before);
  });

  it("binds the scope's project, the schema, and the timeouts as the settings' values", async () => {
    const { executor, sent, values } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "getCustomer", { id: "c1" });
    const settings = sent.findIndex((text) => text.includes("set_config("));
    expect(values[settings]).toEqual([
      scope.projectId,
      "project",
      `${LOCK_TIMEOUT_MS}ms`,
      `${STATEMENT_TIMEOUT_MS}ms`,
      `${IDLE_IN_TRANSACTION_TIMEOUT_MS}ms`,
    ]);
  });

  it("names the scope's project and sets the timeouts before it takes the project's lock", async () => {
    const { executor, seen } = executorProbingSettings((text) =>
      text.includes("pg_advisory_xact_lock"),
    );
    const scope = newScope();
    await executor.execute(scope, "getCustomer", { id: "c1" });
    expect(seen[0]).toEqual({
      project: scope.projectId,
      lock: `${LOCK_TIMEOUT_MS / 1000}s`,
      statement: `${STATEMENT_TIMEOUT_MS / 1000}s`,
      idle: `${IDLE_IN_TRANSACTION_TIMEOUT_MS / 1000}s`,
    });
  });
});

describe("the Postgres executor's purge", () => {
  it("leaves the project only its tombstone: no row of any project table, and no wake row", async () => {
    const { executor, clock } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "upsertCustomer", { id: "c1" });
    await executor.execute(scope, "ingestEvent", { customerId: "c1", name: "signup" });
    await executor.execute(scope, "contractOutbox", { messageId: "msg_1" });
    await executor.execute(scope, "contractScheduleWake", { at: clock.now() + 60_000 });
    expect(await wakeRow(scope.projectId)).toBeDefined();
    await executor.purge(scope, 1_000);
    expect(JSON.parse(await storedText(pool, scope.projectId))).toEqual([
      {
        table: "runtime.project_tombstones",
        rows: [{ project_id: scope.projectId, purged_at: 1_000 }],
      },
    ]);
  });

  it("deletes under the longer purge statement timeout", async () => {
    const { executor, seen } = executorProbingSettings((text) => text.startsWith("DELETE FROM"));
    const scope = newScope();
    await executor.execute(scope, "upsertCustomer", { id: "c1" });
    await executor.purge(scope, 1_000);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen.map((s) => JSON.stringify(s)))).toEqual(
      new Set([
        JSON.stringify({
          project: scope.projectId,
          lock: `${LOCK_TIMEOUT_MS / 1000}s`,
          statement: `${PURGE_STATEMENT_TIMEOUT_MS / 60_000}min`,
          idle: `${IDLE_IN_TRANSACTION_TIMEOUT_MS / 1000}s`,
        }),
      ]),
    );
  });
});

describe("the next wake the Postgres executor records", () => {
  it("is written when it changes, never otherwise, and is null while the workspace is closed", async () => {
    const { executor, clock } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "upsertCustomer", { id: "c1" });
    expect(await wakeRow(scope.projectId)).toBeUndefined();

    const at = clock.now() + 60_000;
    await executor.execute(scope, "contractScheduleWake", { at });
    const first = await wakeRow(scope.projectId);
    expect(first?.next_at).toBe(at);

    // A later wake does not change the earliest, so the row is not written.
    await executor.execute(scope, "contractScheduleWake", { at: at + 1_000 });
    await executor.execute(scope, "upsertCustomer", { id: "c2" });
    expect(await wakeRow(scope.projectId)).toEqual(first);

    await executor.execute(scope, "contractScheduleWake", { at: at - 1_000 });
    expect((await wakeRow(scope.projectId))?.next_at).toBe(at - 1_000);

    const replica = {
      providerTenant: null,
      providerRegion: null,
      verifiedDomains: [],
    };
    await executor.execute(scope, "replaceSenderReplica", {
      ...replica,
      version: 1,
      workspaceState: "closed",
    });
    expect((await wakeRow(scope.projectId))?.next_at).toBeNull();
    await executor.execute(scope, "replaceSenderReplica", {
      ...replica,
      version: 2,
      workspaceState: "open",
    });
    expect((await wakeRow(scope.projectId))?.next_at).toBe(at - 1_000);
  });

  it("is not written by an email preview", async () => {
    const { executor, sent } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "getEmailPreviewData", { customerId: "absent" });
    expect(sent.filter((s) => s.includes("project_wakeups"))).toEqual([]);
    expect(await wakeRow(scope.projectId)).toBeUndefined();
  });
});

/** The project's workspace binding, as the scheduler reads it. */
async function bindingOf(projectId: string) {
  const { rows } = await database.db.query<{ workspace_id: string }>(
    "SELECT workspace_id FROM runtime.project_bindings WHERE project_id = $1",
    [projectId],
  );
  return rows[0]?.workspace_id;
}

// The Durable Object's binding (adapters/cloudflare's project-do.ts): the first command's scope
// binds the project to its workspace, and a scope pairing it with another workspace is refused.
describe("the Postgres executor's workspace binding", () => {
  it("binds the project to the first command's workspace, and not at an email preview", async () => {
    const { executor } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, EMAIL_PREVIEW_READ, { customerId: "absent" });
    expect(await bindingOf(scope.projectId)).toBeUndefined();
    await executor.execute(scope, "upsertCustomer", { id: "c1" });
    expect(await bindingOf(scope.projectId)).toBe(scope.workspaceId);
  });

  it("refuses a wake, an email preview, and a purge of another workspace's scope, changing nothing", async () => {
    const { executor, clock } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "contractOutbox", { messageId: "msg_1" });
    await executor.execute(scope, "contractScheduleWake", { at: clock.now() });
    const before = await storedText(pool, scope.projectId);
    const elsewhere = { ...scope, workspaceId: "wsp_other" };
    await expect(executor.runDueWakes(elsewhere)).rejects.toMatchObject({
      message: PROJECT_STORE_SCOPE_MISMATCH,
    });
    await expect(
      executor.execute(elsewhere, EMAIL_PREVIEW_READ, { customerId: "absent" }),
    ).rejects.toMatchObject({ message: PROJECT_STORE_SCOPE_MISMATCH });
    await expect(executor.purge(elsewhere, 1_000)).rejects.toMatchObject({
      message: PROJECT_STORE_SCOPE_MISMATCH,
    });
    expect(await storedText(pool, scope.projectId)).toBe(before);
  });

  it("lets a wake of a project no command bound do nothing, as the Durable Object's alarm does", async () => {
    const { executor, sent } = executorRecording();
    await executor.runDueWakes(newScope());
    // The read, and the closing outbox check, which finds nothing: no drain, no handler.
    expect(sent.filter((s) => s.startsWith("BEGIN"))).toHaveLength(2);
  });

  it("is removed by the purge with the rest of the project", async () => {
    const { executor } = executorRecording();
    const scope = newScope();
    await executor.execute(scope, "upsertCustomer", { id: "c1" });
    await executor.purge(scope, 1_000);
    expect(await bindingOf(scope.projectId)).toBeUndefined();
  });
});

describe("the sessions a Postgres wake borrows", () => {
  it("borrows one session at a time, the outbox drain's kinds included", async () => {
    let borrowed = 0;
    let most = 0;
    const counting: PostgresPool = {
      async connect() {
        borrowed += 1;
        most = Math.max(most, borrowed);
        const session = await pool.connect();
        return {
          query: (text, params) => session.query(text, params),
          release: (error) => {
            borrowed -= 1;
            session.release(error);
          },
        };
      },
    };
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const executor = createPostgresProjectExecutor({
      pool: counting,
      commands: contractCommands,
      clock,
      ids: randomIdGenerator,
      deliveryQueue: contractDeliveryQueue([]),
      operatorAlerts: contractOperatorAlerts([]),
      webhookQueue: contractWebhookQueue([]),
      onWake: contractWakeHandler,
    });
    const scope = newScope();
    await executor.execute(scope, "contractScheduleWake", { at: clock.now() });
    most = 0;
    await executor.runDueWakes(scope);
    expect(most).toBe(1);
  });
});

/** A database error with Postgres's SQLSTATE, as `pg` raises it. */
const reported = (code: string, severity = "ERROR") =>
  Object.assign(new Error(`SQLSTATE ${code}`), { code, severity });

// The one discard rule of `withPooledSession` (pooled-session.ts), as the executor's sessions keep it.
describe("the sessions the Postgres executor gives back", () => {
  const failingRead = (error: Error) => (text: string) =>
    text.includes("runtime.project_tombstones") ? error : undefined;

  it.each([
    ["the server ended the session", reported("57P01", "FATAL")],
    ["the client's query timeout, with no SQLSTATE", new Error("Query read timeout")],
  ])(
    "discards one a statement failed on because %s, though its rollback went through",
    async (_, error) => {
      const { executor, sent, released } = executorRecording([], failingRead(error));
      await expect(executor.execute(newScope(), "getCustomer", { id: "c1" })).rejects.toBe(error);
      expect(sent.at(-1)).toBe("ROLLBACK");
      expect(released).toEqual([error]);
    },
  );

  it("keeps one the server refused a statement on, as a unique violation", async () => {
    const violation = reported("23505");
    const { executor, sent, released } = executorRecording([], failingRead(violation));
    await expect(executor.execute(newScope(), "getCustomer", { id: "c1" })).rejects.toBe(violation);
    expect(sent.at(-1)).toBe("ROLLBACK");
    expect(released).toEqual([undefined]);
  });
});
