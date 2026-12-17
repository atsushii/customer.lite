// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import type {
  CommandRegistry,
  DeliveryJob,
  DeliveryQueue,
  ProjectCommand,
  ProjectScope,
  WakeHandler,
} from "@customer-lite/core";
import { PROJECT_STORE_SCOPE_MISMATCH } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import {
  contractCommands,
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractWakeHandler,
  contractWebhookQueue,
  expectNoMixedSends,
} from "@customer-lite/testing-contracts";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  connectPostgres,
  createPostgresProjectExecutor,
  migratePostgres,
  postgresClientConfig,
  postgresRuntimeMigrations,
  type PostgresPool,
} from "../src/index";
import { TestServer, waitUntil, type TestRole } from "./real-postgres";
import { storedText } from "./stored-text";

// ADR 0079, decisions 7, 10, 11, and 12 on a real Postgres: every project in one database, used by
// the app role, which row-level security binds. Two executors on two pools stand for two processes
// (an `api` and a `scheduler`). Each concurrency case steps transactions on two connections with
// explicit barriers, and was shown to fail without its guard (the lock, row-level security, the
// wake's sequences, the recorded wake, the session's error listener) before it was kept.

let server: TestServer;
let appRole: TestRole;
let database: string;
/** The administrative role on the database: a superuser, so it sees every project's rows. */
let admin: pg.Client;
const pools: pg.Pool[] = [];
/** Settles once each session the pools opened has ended. */
const sessionsEnded: Promise<void>[] = [];
/** Every table of the `project` schema. */
let projectTables: string[] = [];

beforeAll(async () => {
  server = await TestServer.open();
  const ownerRole = await server.createRole();
  appRole = await server.createRole();
  database = await server.createDatabase(ownerRole.name);
  const owner = await connectPostgres(
    "MIGRATION_DATABASE_URL",
    ownerRole.urlFor(database),
    "read committed",
  );
  try {
    await migratePostgres(
      owner,
      [
        { schema: "runtime", migrations: postgresRuntimeMigrations },
        { schema: "project", migrations: postgresProjectMigrations },
      ],
      1,
      appRole.name,
    );
  } finally {
    await owner.end();
  }
  admin = await server.adminOn(database);
  projectTables = (
    await admin.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'project' AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    )
  ).rows.map((row) => row.name);
});

afterAll(async () => {
  // `pool.end` answers once it has asked each session to end, not once each has: the forced drop
  // of the database would otherwise end one first, an error no listener is left to take.
  await Promise.all(pools.map((pool) => pool.end()));
  await Promise.all(sessionsEnded);
  await server.close();
});

// An executor takes a contract send that mixes projects for a queue failure: fail the test here.
afterEach(expectNoMixedSends);

/** A pool of the app role's sessions, as `apps/node` opens one per process. */
function appPool(max = 4): pg.Pool {
  const pool = new pg.Pool({
    ...postgresClientConfig("DATABASE_URL", appRole.urlFor(database), "read committed"),
    max,
  });
  pool.on("connect", (client) => {
    sessionsEnded.push(new Promise((resolve) => client.once("end", () => resolve())));
  });
  pools.push(pool);
  return pool;
}

let projects = 0;
const newScope = (): ProjectScope => scopeForTest("wsp_pg", `prj_pg_${++projects}`);

/** A gate a command or a wake waits at, and a signal that it has reached it. */
function barrier() {
  let open!: () => void;
  let reached!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  return { open, reached, opened, arrived };
}

/** The contract's commands, and two that wait at `gate` inside their transaction. */
function heldCommands(gate: ReturnType<typeof barrier>) {
  return {
    ...contractCommands,
    /** Reads the counter, waits at the gate, then writes it plus one: a lost update without the lock. */
    contractHeldIncrement: (async (tx, _input, env) => {
      const current = await tx.customers.get("counter");
      gate.reached();
      await gate.opened;
      await tx.customers.put({
        id: "counter",
        email: null,
        attributes: { n: Number(current?.attributes.n ?? 0) + 1 },
        unsubscribedAt: null,
        createdAt: current?.createdAt ?? env.clock.now(),
        updatedAt: env.clock.now(),
      });
    }) satisfies ProjectCommand<Record<string, never>, void>,
    /** Registers a wake at `at`, then waits at the gate before it commits. */
    contractHeldWake: (async (tx, input) => {
      await tx.wakeAt(input.at);
      gate.reached();
      await gate.opened;
    }) satisfies ProjectCommand<{ at: number }, void>,
  } satisfies CommandRegistry;
}

type HeldCommands = ReturnType<typeof heldCommands>;

interface ExecutorSetup {
  pool: PostgresPool;
  clock: ManualClock;
  commands?: HeldCommands;
  onWake?: WakeHandler<HeldCommands>;
  deliveryQueue?: DeliveryQueue;
  delivered?: DeliveryJob[];
}

function executorOn(setup: ExecutorSetup) {
  const delivered = setup.delivered ?? [];
  return createPostgresProjectExecutor<HeldCommands>({
    pool: setup.pool,
    commands: setup.commands ?? heldCommands(barrier()),
    clock: setup.clock,
    ids: randomIdGenerator,
    deliveryQueue: setup.deliveryQueue ?? contractDeliveryQueue(delivered),
    operatorAlerts: contractOperatorAlerts([]),
    webhookQueue: contractWebhookQueue([]),
    onWake: setup.onWake ?? (contractWakeHandler as WakeHandler<HeldCommands>),
  });
}

/** The project's counter `id`, read as the administrator. */
async function counter(projectId: string, id: string): Promise<number> {
  const { rows } = await admin.query<{ attributes: string }>(
    "SELECT attributes FROM project.customers WHERE project_id = $1 AND id = $2",
    [projectId, id],
  );
  return rows[0] === undefined ? 0 : Number((JSON.parse(rows[0].attributes) as { n: number }).n);
}

/** Sessions of the app role that wait for an advisory lock. */
async function advisoryWaiters(): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND NOT l.granted AND a.usename = $1`,
    [appRole.name],
  );
  return rows[0]!.n;
}

/** The project's `runtime.project_wakeups.next_at`, as the scheduler reads it. */
async function nextAt(projectId: string): Promise<number | null | undefined> {
  const { rows } = await admin.query<{ next_at: number | null }>(
    "SELECT next_at FROM runtime.project_wakeups WHERE project_id = $1",
    [projectId],
  );
  return rows[0]?.next_at;
}

/** A project with rows in several tables: a customer, an event, an outbox row, and a wake. */
async function populate(
  executor: ReturnType<typeof executorOn>,
  scope: ProjectScope,
  clock: ManualClock,
) {
  await executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
  await executor.execute(scope, "ingestEvent", { customerId: "c1", name: "signup" });
  await executor.execute(scope, "contractOutbox", { messageId: `msg_${scope.projectId}` });
  await executor.execute(scope, "contractScheduleWake", { at: clock.now() + 60_000 });
}

describe("row-level security on a real Postgres (decision 7)", () => {
  it("keeps two projects apart with no repository filter: reads, writes, and deletes", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const executor = executorOn({ pool: appPool(), clock });
    const [a, b] = [newScope(), newScope()];
    await populate(executor, a, clock);
    await populate(executor, b, clock);

    const session = new pg.Client(
      postgresClientConfig("DATABASE_URL", appRole.urlFor(database), "read committed"),
    );
    await session.connect();
    try {
      await session.query("BEGIN");
      // No project named: nothing is visible.
      for (const table of projectTables) {
        const { rows } = await session.query(`SELECT 1 FROM project.${table} LIMIT 1`);
        expect(rows, table).toEqual([]);
      }
      await session.query("SELECT set_config('app.project_id', $1, true)", [a.projectId]);
      const seen = new Set<string>();
      for (const table of projectTables) {
        const { rows } = await session.query<{ project_id: string }>(
          `SELECT DISTINCT project_id FROM project.${table}`,
        );
        for (const row of rows) seen.add(row.project_id);
      }
      expect([...seen]).toEqual([a.projectId]);
      // Writes without a filter reach only the named project; a row of another is refused.
      expect((await session.query("UPDATE project.customers SET email = NULL")).rowCount).toBe(1);
      await session.query("SAVEPOINT before_insert");
      await expect(
        session.query(
          `INSERT INTO project.customers (project_id, id, attributes, created_at, updated_at)
           VALUES ($1, 'intruder', '{}', 0, 0)`,
          [b.projectId],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await session.query("ROLLBACK TO SAVEPOINT before_insert");
      expect((await session.query("DELETE FROM project.events")).rowCount).toBe(1);
      await session.query("ROLLBACK");
    } finally {
      await session.end();
    }
    const { rows } = await admin.query(
      "SELECT project_id, email FROM project.customers WHERE project_id = $1",
      [b.projectId],
    );
    expect(rows).toEqual([{ project_id: b.projectId, email: "c1@example.test" }]);
  });

  it("lets a drain's and a wake's steps see only their own project", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const pool = appPool();
    let failing = true;
    const delivered: DeliveryJob[] = [];
    // The drain after each command fails, so both projects keep an outbox row for their wake.
    const deliveryQueue: DeliveryQueue = {
      async send(jobs) {
        if (failing) throw new Error("queue down");
        delivered.push(...jobs);
      },
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const writer = executorOn({ pool, clock, deliveryQueue });
    const [a, b] = [newScope(), newScope()];
    for (const scope of [a, b]) {
      await writer.execute(scope, "contractOutbox", { messageId: `msg_${scope.projectId}` });
      await writer.execute(scope, "contractScheduleWake", { at: clock.now() });
    }
    vi.restoreAllMocks();
    failing = false;

    // Before each step commits: the project it names, and every project_id it can see unfiltered.
    const union = projectTables.map((t) => `SELECT project_id FROM project.${t}`).join(" UNION ");
    const steps: Array<{ project: string; visible: string[] }> = [];
    const probing: PostgresPool = {
      async connect() {
        const session = await pool.connect();
        return {
          async query(text: string, params?: unknown[]) {
            if (text === "COMMIT") {
              const named = await session.query<{ project: string }>(
                "SELECT current_setting('app.project_id', true) AS project",
              );
              const visible = await session.query<{ project_id: string }>(union);
              steps.push({
                project: named.rows[0]!.project,
                visible: visible.rows.map((row) => row.project_id),
              });
            }
            return session.query(text, params);
          },
          release: (error?: Error) => session.release(error),
          on: session.on.bind(session),
          removeListener: session.removeListener.bind(session),
        };
      },
    };
    await executorOn({ pool: probing, clock, deliveryQueue }).runDueWakes(a);

    expect(steps.length).toBeGreaterThan(3);
    expect(steps.every((step) => step.project === a.projectId)).toBe(true);
    expect([...new Set(steps.flatMap((step) => step.visible))]).toEqual([a.projectId]);
    expect(delivered.map((job) => job.projectId)).toEqual([a.projectId]);
    const left = await admin.query("SELECT project_id FROM project.outbox WHERE project_id = $1", [
      b.projectId,
    ]);
    expect(left.rowCount).toBe(1);
  });
});

describe("the project's workspace binding on a real Postgres", () => {
  it("refuses a scope that pairs the project with another workspace, as every target does, changing nothing", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const pool = appPool();
    const executor = executorOn({ pool, clock });
    const scope = newScope();
    await populate(executor, scope, clock);
    const before = await storedText(pool, scope.projectId);
    const elsewhere = { ...scope, workspaceId: `${scope.workspaceId}_other` };
    await expect(
      executor.execute(elsewhere, "upsertCustomer", { id: "c1", email: "b@example.test" }),
    ).rejects.toMatchObject({ message: PROJECT_STORE_SCOPE_MISMATCH });
    await expect(executor.runDueWakes(elsewhere)).rejects.toMatchObject({
      message: PROJECT_STORE_SCOPE_MISMATCH,
    });
    await expect(executor.purge(elsewhere, 1_000)).rejects.toMatchObject({
      message: PROJECT_STORE_SCOPE_MISMATCH,
    });
    expect(await storedText(pool, scope.projectId)).toBe(before);
  });
});

describe("the project's advisory lock on a real Postgres (decision 10)", () => {
  it("never interleaves one project's commands, and does not hold back another project's", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const gate = barrier();
    const commands = heldCommands(gate);
    const api = executorOn({ pool: appPool(), clock, commands });
    const scheduler = executorOn({ pool: appPool(), clock, commands });
    const [scope, other] = [newScope(), newScope()];

    const held = api.execute(scope, "contractHeldIncrement", {});
    await gate.arrived;
    let secondDone = false;
    const second = scheduler.execute(scope, "contractIncrement", {}).then(() => {
      secondDone = true;
    });
    await waitUntil(async () => secondDone || (await advisoryWaiters()) > 0);
    expect(secondDone).toBe(false);
    // Another project's command runs while the first project's lock is held.
    await scheduler.execute(other, "contractIncrement", {});
    expect(await counter(other.projectId, "counter")).toBe(1);

    gate.open();
    await Promise.all([held, second]);
    expect(await counter(scope.projectId, "counter")).toBe(2);
  });

  it("makes a wake's read wait for a command in flight, so the wake sees the wake it registers", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const gate = barrier();
    const commands = heldCommands(gate);
    const api = executorOn({ pool: appPool(), clock, commands });
    const scheduler = executorOn({ pool: appPool(), clock, commands });
    const scope = newScope();
    await api.execute(scope, "upsertCustomer", { id: "c1" });

    const held = api.execute(scope, "contractHeldWake", { at: clock.now() });
    await gate.arrived;
    let wakeDone = false;
    const wake = scheduler.runDueWakes(scope).then(() => {
      wakeDone = true;
    });
    await waitUntil(async () => wakeDone || (await advisoryWaiters()) > 0);
    expect(wakeDone).toBe(false);
    gate.open();
    await Promise.all([held, wake]);
    expect(await counter(scope.projectId, "wakes")).toBe(1);
  });
});

describe("the wake on a real Postgres (decision 11, as amended)", () => {
  it("keeps a wake an API command registers again while a wake runs, and fires it at the next wake", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const wakeGate = barrier();
    let holdWake = true;
    const onWake: WakeHandler<HeldCommands> = async (execute, context) => {
      if (holdWake) {
        holdWake = false;
        wakeGate.reached();
        await wakeGate.opened;
      }
      return (contractWakeHandler as WakeHandler<HeldCommands>)(execute, context);
    };
    const scheduler = executorOn({ pool: appPool(), clock, onWake });
    const api = executorOn({ pool: appPool(), clock });
    const scope = newScope();
    const t = clock.now();
    await api.execute(scope, "contractScheduleWake", { at: t });
    clock.advance(1_000);

    const wake = scheduler.runDueWakes(scope);
    await wakeGate.arrived;
    // The wake has read its due wakes and runs its handler, holding no lock: an API command on
    // another connection registers the same time again, which raises its sequence, and commits.
    await api.execute(scope, "contractScheduleWake", { at: t });
    wakeGate.open();
    await wake;

    expect(await counter(scope.projectId, "wakes")).toBe(1);
    expect(await nextAt(scope.projectId)).toBe(t);
    await scheduler.runDueWakes(scope);
    expect(await counter(scope.projectId, "wakes")).toBe(2);
    expect(await nextAt(scope.projectId)).toBeNull();
  });

  it("drains, at the next wake, an outbox row a command committed before its process crashed", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const pool = appPool();
    // The process dies once the command commits: nothing after it, the drain included, runs.
    let crashed = false;
    const crashing: PostgresPool = {
      async connect() {
        if (crashed) throw new Error("the process crashed");
        const session = await pool.connect();
        return {
          async query(text: string, params?: unknown[]) {
            const result = await session.query(text, params);
            if (text === "COMMIT") crashed = true;
            return result;
          },
          release: (error?: Error) => session.release(error),
        };
      },
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const scope = newScope();
    try {
      await executorOn({ pool: crashing, clock }).execute(scope, "contractOutbox", {
        messageId: "msg_crash",
      });
    } finally {
      vi.restoreAllMocks();
    }
    expect(crashed).toBe(true);

    // The next process's scheduler finds the project due, and its scope from the binding.
    const due = await admin.query<{ project_id: string; workspace_id: string }>(
      `SELECT w.project_id, b.workspace_id FROM runtime.project_wakeups w
         JOIN runtime.project_bindings b USING (project_id)
        WHERE w.next_at <= $1 AND w.project_id = $2`,
      [clock.now(), scope.projectId],
    );
    expect(due.rows).toEqual([{ project_id: scope.projectId, workspace_id: scope.workspaceId }]);
    const delivered: DeliveryJob[] = [];
    await executorOn({ pool: appPool(), clock, delivered }).runDueWakes(scope);
    expect(delivered.map((job) => job.messageId)).toEqual(["msg_crash"]);
    const left = await admin.query("SELECT 1 FROM project.outbox WHERE project_id = $1", [
      scope.projectId,
    ]);
    expect(left.rowCount).toBe(0);
  });

  it("asks a pool for no more sessions than the wakes it runs at once", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const pool = appPool(2);
    let borrowed = 0;
    let most = 0;
    const counting: PostgresPool = {
      async connect() {
        borrowed += 1;
        most = Math.max(most, borrowed);
        const session = await pool.connect();
        return {
          query: (text: string, params?: unknown[]) => session.query(text, params),
          release: (error?: Error) => {
            borrowed -= 1;
            session.release(error);
          },
        };
      },
    };
    const executor = executorOn({ pool: counting, clock });
    const scopes = [newScope(), newScope()];
    for (const scope of scopes) {
      await executor.execute(scope, "contractScheduleWake", { at: clock.now() });
    }
    most = 0;
    await Promise.all(scopes.map((scope) => executor.runDueWakes(scope)));
    expect(most).toBe(2);
  });
});

describe("the purge on a real Postgres (decision 12)", () => {
  /** Adds `n` customers and `n` events to the project, as the administrator. */
  async function bulk(projectId: string, n: number) {
    await admin.query(
      `INSERT INTO project.customers (project_id, id, email, attributes, created_at, updated_at)
       SELECT $1, 'bulk_' || g, 'bulk' || g || '@example.test', '{}', g, g FROM generate_series(1, $2) g`,
      [projectId, n],
    );
    await admin.query(
      `INSERT INTO project.events (project_id, id, customer_id, name, properties, received_at)
       SELECT $1, 'evt_' || g, 'bulk_' || g, 'signup', '{}', g FROM generate_series(1, $2) g`,
      [projectId, n],
    );
  }

  /** Every row the project holds in any table, as the administrator counts them. */
  async function rowsOf(projectId: string): Promise<number> {
    let total = 0;
    for (const table of [
      ...projectTables.map((t) => `project.${t}`),
      "runtime.project_wakeups",
      "runtime.project_bindings",
    ]) {
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE project_id = $1`,
        [projectId],
      );
      total += rows[0]!.n;
    }
    return total;
  }

  it("empties a large project, its wake row, and its binding, and leaves another project", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const executor = executorOn({ pool: appPool(), clock });
    const [purged, kept] = [newScope(), newScope()];
    for (const scope of [purged, kept]) await populate(executor, scope, clock);
    await bulk(purged.projectId, 100_000);
    await bulk(kept.projectId, 1_000);
    const keptBefore = await rowsOf(kept.projectId);
    expect(await nextAt(purged.projectId)).not.toBeUndefined();

    await executor.purge(purged, 5_000);

    expect(await rowsOf(purged.projectId)).toBe(0);
    const tombstone = await admin.query(
      "SELECT purged_at FROM runtime.project_tombstones WHERE project_id = $1",
      [purged.projectId],
    );
    expect(tombstone.rows).toEqual([{ purged_at: 5_000 }]);
    expect(await rowsOf(kept.projectId)).toBe(keptBefore);
  }, 120_000);

  it("rolls a purge that times out back whole, and a later purge completes", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const pool = appPool();
    const executor = executorOn({ pool, clock });
    const scope = newScope();
    await populate(executor, scope, clock);
    const before = await storedText(pool, scope.projectId);

    // Another session holds a lock on one of the project's rows past the purge's lock timeout.
    const blocker = await server.adminOn(database);
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM project.events WHERE project_id = $1 FOR UPDATE", [
      scope.projectId,
    ]);
    try {
      await expect(executor.purge(scope, 5_000)).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await blocker.query("ROLLBACK");
    }
    expect(await storedText(pool, scope.projectId)).toBe(before);
    expect(await executor.execute(scope, "getCustomer", { id: "c1" })).not.toBeNull();

    await executor.purge(scope, 6_000);
    expect(await rowsOf(scope.projectId)).toBe(0);
  }, 60_000);
});

describe("a session lost mid-transaction on a real Postgres (decision 10)", () => {
  it("ends a session idle in its transaction past the timeout it sets, releasing the project's lock", async () => {
    const connect = async () => {
      const client = new pg.Client(
        postgresClientConfig("DATABASE_URL", appRole.urlFor(database), "read committed"),
      );
      await client.connect();
      return client;
    };
    const [stalled, other] = [await connect(), await connect()];
    // `on`, not `once`: after the timeout's error, the closed socket can report a second one.
    const lost = new Promise<Error>((resolve) => stalled.on("error", resolve));
    try {
      await stalled.query("BEGIN");
      await stalled.query("SELECT set_config('idle_in_transaction_session_timeout', $1, true)", [
        "200ms",
      ]);
      await stalled.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["prj_idle"]);
      expect(await lost).toMatchObject({ code: "25P03" });
      const { rows } = await other.query<{ taken: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS taken",
        ["prj_idle"],
      );
      expect(rows).toEqual([{ taken: true }]);
    } finally {
      await Promise.all([stalled.end().catch(() => undefined), other.end()]);
    }
  });

  it("fails a command whose session Postgres ends while it stalls, without an unhandled error, and frees its project", async () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 1));
    const gate = barrier();
    const commands = heldCommands(gate);
    const executor = executorOn({ pool: appPool(), clock, commands });
    const scope = newScope();

    const held = executor.execute(scope, "contractHeldIncrement", {});
    await gate.arrived;
    // What the idle-in-transaction timeout does to a stalled session, without waiting for it.
    const ended = await admin.query<{ ended: boolean }>(
      `SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity
        WHERE usename = $1 AND state = 'idle in transaction'`,
      [appRole.name],
    );
    expect(ended.rows).toEqual([{ ended: true }]);
    await executor.execute(scope, "contractIncrement", {});
    gate.open();
    await expect(held).rejects.toThrow();
    expect(await counter(scope.projectId, "counter")).toBe(1);
  });
});
