// SPDX-License-Identifier: AGPL-3.0-only
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { ALERT_OUTBOX_RETRY_MS } from "@customer-lite/adapter-sql";
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import type { DeliveryJob, ProjectScope } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import {
  contractCommands,
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractQueueFaults,
  contractWebhookQueue,
  expectNoMixedSends,
} from "@customer-lite/testing-contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPostgresProjectExecutor,
  createPostgresScheduler,
  migratePostgres,
  postgresRuntimeMigrations,
  SCHEDULER_CONCURRENT_WAKES,
  WAKE_LEASE_MS,
  type PostgresPool,
} from "../src/index";
import { APP_ROLE, openPgliteDatabase, singleSessionPool, type PgliteDatabase } from "./pglite";

// The scheduler (ADR 0079, decision 11) on PGlite's one session: what it claims and when, by the
// injected clock, and how it releases. Its concurrency cases, stepped on two connections, are in
// scheduler.postgres.test.ts. PGlite's clock is today's, years past the tests' clock, so a claim
// that read the database's `now()` would claim every wake early.

let database: PgliteDatabase;
let pool: PostgresPool;
const START = Date.UTC(2026, 0, 1);
const clock = new ManualClock(START);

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
beforeEach(async () => {
  await database.db.exec(
    "DELETE FROM runtime.project_wakeups; DELETE FROM runtime.project_bindings;",
  );
  clock.set(START);
});
afterEach(() => {
  vi.restoreAllMocks();
  contractQueueFaults.clear();
  expectNoMixedSends();
});
afterAll(() => database.close());

let projects = 0;
const newScope = (): ProjectScope => scopeForTest("wsp_sched", `prj_sched_${++projects}`);

/** A project bound to its workspace, whose wake is due at `at`, as the executor leaves one. */
async function dueAt(scope: ProjectScope, at: number): Promise<void> {
  await database.db.query(
    "INSERT INTO runtime.project_bindings (project_id, workspace_id) VALUES ($1, $2)",
    [scope.projectId, scope.workspaceId],
  );
  await database.db.query(
    "INSERT INTO runtime.project_wakeups (project_id, next_at) VALUES ($1, $2)",
    [scope.projectId, at],
  );
}

interface WakeRow {
  next_at: number | null;
  lease_token: string | null;
}
async function wakeRow(projectId: string): Promise<WakeRow | undefined> {
  const { rows } = await database.db.query<WakeRow>(
    "SELECT next_at::float8 AS next_at, lease_token FROM runtime.project_wakeups WHERE project_id = $1",
    [projectId],
  );
  return rows[0];
}

/** A scheduler whose wakes record their scope, then do `then`. */
function schedulerRecording(then: (scope: ProjectScope) => Promise<void> = async () => undefined) {
  const woken: ProjectScope[] = [];
  const scheduler = createPostgresScheduler({
    pool,
    clock,
    runWake: async (scope) => {
      woken.push(scope);
      await then(scope);
    },
  });
  return { scheduler, woken };
}

describe("the scheduler on PGlite", () => {
  it("claims a wake only once it is due by the injected clock, never by the database's", async () => {
    const scope = newScope();
    await dueAt(scope, START + 60_000);
    const { scheduler, woken } = schedulerRecording();
    clock.set(START + 59_999);
    expect(await scheduler.poll()).toBe(0);
    await scheduler.idle();
    expect(woken).toEqual([]);
    clock.set(START + 60_000);
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(woken.map((s) => s.projectId)).toEqual([scope.projectId]);
  });

  it("runs a wake in the scope its binding names, and leaves a wake no command bound", async () => {
    const bound = scopeForTest("wsp_bound", `prj_sched_${++projects}`);
    await dueAt(bound, START);
    // Unbound rows due earlier than the bound one, as many as the claim has slots: they must not
    // use them up.
    const unbound = newScope();
    for (let i = 0; i < SCHEDULER_CONCURRENT_WAKES; i += 1) {
      await database.db.query(
        "INSERT INTO runtime.project_wakeups (project_id, next_at) VALUES ($1, $2)",
        [i === 0 ? unbound.projectId : `${unbound.projectId}_${i}`, START - 1],
      );
    }
    const { scheduler, woken } = schedulerRecording();
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(woken).toEqual([{ workspaceId: "wsp_bound", projectId: bound.projectId }]);
    expect(await wakeRow(unbound.projectId)).toEqual({ next_at: START - 1, lease_token: null });
  });

  it("waits, when asked to be idle, for a claim still in flight and the wakes it starts", async () => {
    const scope = newScope();
    await dueAt(scope, START);
    // The claim's COMMIT waits at a gate, as one still in flight when shutdown begins.
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    let arrived!: () => void;
    const atCommit = new Promise<void>((resolve) => (arrived = resolve));
    const gated: PostgresPool = {
      async connect() {
        const session = await pool.connect();
        return {
          async query(text: string, params?: unknown[]) {
            if (text === "COMMIT") {
              arrived();
              await opened;
            }
            return session.query(text, params);
          },
          release: (error?: Error) => session.release(error),
        };
      },
    };
    const woken: string[] = [];
    const scheduler = createPostgresScheduler({
      pool: gated,
      clock,
      runWake: async (s) => {
        woken.push(s.projectId);
      },
    });
    const polled = scheduler.poll();
    await atCommit;
    let idle = false;
    const idled = scheduler.idle().then(() => (idle = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(idle).toBe(false);
    open();
    await idled;
    expect(woken).toEqual([scope.projectId]);
    expect(await polled).toBe(1);
    expect(await wakeRow(scope.projectId)).toEqual({ next_at: START, lease_token: null });
  });

  it("runs no more wakes than its slots when polls are asked for at once", async () => {
    const scopes = Array.from({ length: SCHEDULER_CONCURRENT_WAKES + 2 }, newScope);
    for (const scope of scopes) await dueAt(scope, START);
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const { scheduler, woken } = schedulerRecording(() => opened);
    const claims = await Promise.all([scheduler.poll(), scheduler.poll()]);
    expect(claims).toEqual([SCHEDULER_CONCURRENT_WAKES, 0]);
    expect(woken).toHaveLength(SCHEDULER_CONCURRENT_WAKES);
    open();
    await scheduler.idle();
  });

  it("runs a wake again once the lease of a scheduler that died with it expires", async () => {
    const scope = newScope();
    await dueAt(scope, START);
    // A claimed and committed; its wake never returns, as one whose process died.
    const a = schedulerRecording(() => new Promise<void>(() => undefined));
    expect(await a.scheduler.poll()).toBe(1);
    const b = schedulerRecording();
    expect(await b.scheduler.poll()).toBe(0);
    clock.advance(WAKE_LEASE_MS - 1);
    expect(await b.scheduler.poll()).toBe(0);
    clock.advance(1);
    expect(await b.scheduler.poll()).toBe(1);
    await b.scheduler.idle();
    expect(b.woken.map((s) => s.projectId)).toEqual([scope.projectId]);
  });

  it("logs a failed wake, releases its lease, and claims it again at the next poll", async () => {
    const scope = newScope();
    await dueAt(scope, START);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let failures = 1;
    const { scheduler, woken } = schedulerRecording(async () => {
      if (failures-- > 0) throw new Error("the wake failed");
    });
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]![0])).toContain("a scheduled wake failed");
    expect(await wakeRow(scope.projectId)).toEqual({ next_at: START, lease_token: null });
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(woken).toHaveLength(2);
  });

  it("releases a lease without writing next_at, which only the executor writes", async () => {
    const scope = newScope();
    await dueAt(scope, START);
    // The wake's executor moves the next wake while the lease is held.
    const { scheduler } = schedulerRecording(async () => {
      await database.db.query(
        "UPDATE runtime.project_wakeups SET next_at = $2 WHERE project_id = $1",
        [scope.projectId, START + 5_000],
      );
    });
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(await wakeRow(scope.projectId)).toEqual({ next_at: START + 5_000, lease_token: null });
  });

  /**
   * An executor of the contract's commands on `executorPool`, whose wake handler does nothing, so
   * its outbox rows wait for the drain that follows the wake's settle; and a scheduler that runs
   * its wakes.
   */
  function wakingExecutor(executorPool: PostgresPool = pool) {
    const delivered: DeliveryJob[] = [];
    const executor = createPostgresProjectExecutor({
      pool: executorPool,
      commands: contractCommands,
      clock,
      ids: randomIdGenerator,
      deliveryQueue: contractDeliveryQueue(delivered),
      operatorAlerts: contractOperatorAlerts([]),
      webhookQueue: contractWebhookQueue([]),
      onWake: async () => ({ more: false }),
    });
    // One session for the claims and the executor: a claim still open while its wake runs would
    // wait for itself.
    const scheduler = createPostgresScheduler({
      pool,
      clock,
      runWake: (scope) => executor.runDueWakes(scope),
    });
    return { executor, scheduler, delivered };
  }

  /** A command's outbox row whose drain after commit was cut off, as by a crash. */
  async function undrainedOutboxRow(scope: ProjectScope): Promise<void> {
    vi.spyOn(console, "error").mockImplementation(() => {});
    contractQueueFaults.set(scope.projectId, 1);
    await wakingExecutor().executor.execute(scope, "contractOutbox", { messageId: "msg_crash" });
    expect(contractQueueFaults.get(scope.projectId)).toBe(0);
  }

  it("drains at the next poll an outbox row whose command's drain was cut off, then fires the settle's extra wake once", async () => {
    const scope = newScope();
    await undrainedOutboxRow(scope);
    const { scheduler, delivered } = wakingExecutor();
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(delivered.map((job) => job.messageId)).toEqual(["msg_crash"]);
    // The wake's settle registered one wake a minute on, in case its drain were cut off too
    // (ADR 0079's amendment of 2026-12-10). It fires once, finds nothing, and leaves no wake.
    expect(await wakeRow(scope.projectId)).toEqual({
      next_at: START + ALERT_OUTBOX_RETRY_MS,
      lease_token: null,
    });
    clock.advance(ALERT_OUTBOX_RETRY_MS - 1);
    expect(await scheduler.poll()).toBe(0);
    clock.advance(1);
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(delivered).toHaveLength(1);
    expect(await wakeRow(scope.projectId)).toEqual({ next_at: null, lease_token: null });
    clock.advance(24 * 60 * 60_000);
    expect(await scheduler.poll()).toBe(0);
  });

  it("drains a minute later an outbox row whose wake was cut off after its settle", async () => {
    const scope = newScope();
    await undrainedOutboxRow(scope);
    // The wake's process loses its database once the wake's read and settle have committed.
    let commitsLeft = 2;
    const cutOff: PostgresPool = {
      async connect() {
        if (commitsLeft === 0) throw new Error("the process crashed");
        const session = await pool.connect();
        return {
          async query(text: string, params?: unknown[]) {
            const result = await session.query(text, params);
            if (text === "COMMIT") commitsLeft -= 1;
            return result;
          },
          release: (error?: Error) => session.release(error),
        };
      },
    };
    const first = wakingExecutor(cutOff);
    expect(await first.scheduler.poll()).toBe(1);
    await first.scheduler.idle();
    expect(commitsLeft).toBe(0);
    expect(first.delivered).toEqual([]);

    const { scheduler, delivered } = wakingExecutor();
    clock.advance(ALERT_OUTBOX_RETRY_MS - 1);
    expect(await scheduler.poll()).toBe(0);
    clock.advance(1);
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(delivered.map((job) => job.messageId)).toEqual(["msg_crash"]);
  });
});
