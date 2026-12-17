// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectScope } from "@customer-lite/core";
import { ManualClock, scopeForTest } from "@customer-lite/core/testing";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectPostgres,
  createPostgresScheduler,
  createPostgresSchedulerPool,
  migratePostgres,
  postgresRuntimeMigrations,
  SCHEDULER_CONCURRENT_WAKES,
  SCHEDULER_CONNECT_TIMEOUT_MS,
  SCHEDULER_POOL_SIZE,
  WAKE_LEASE_MS,
  type PostgresPool,
  type PostgresPoolClient,
} from "../src/index";
import { TestServer, waitUntil, type TestRole } from "./real-postgres";

// ADR 0079, decision 11's scheduler on a real Postgres: two schedulers on two pools stand for two
// `scheduler` replicas. Each concurrency case is stepped with explicit barriers on two connections,
// and was shown to fail without its guard (`FOR UPDATE SKIP LOCKED`, the claim's commit before the
// wake, the release's token, the bound on wakes at once, the pool's connection timeout).

let server: TestServer;
let appRole: TestRole;
let database: string;
let admin: pg.Client;
const pools: pg.Pool[] = [];
const sessionsEnded: Promise<void>[] = [];
const START = Date.UTC(2026, 0, 1);
const clock = new ManualClock(START);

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
      [{ schema: "runtime", migrations: postgresRuntimeMigrations }],
      1,
      appRole.name,
    );
  } finally {
    await owner.end();
  }
  admin = await server.adminOn(database);
});
beforeEach(async () => {
  await admin.query("DELETE FROM runtime.project_wakeups; DELETE FROM runtime.project_bindings");
  clock.set(START);
});
afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await Promise.all(sessionsEnded);
  await server.close();
});

/** The pool a `scheduler` process opens, of the app role. */
function schedulerPool(): pg.Pool {
  const pool = createPostgresSchedulerPool("DATABASE_URL", appRole.urlFor(database));
  pool.on("connect", (client) => {
    sessionsEnded.push(new Promise((resolve) => client.once("end", () => resolve())));
  });
  pools.push(pool);
  return pool;
}

/** A gate a wake waits at, and a signal that it has reached it. */
function barrier() {
  let open!: () => void;
  let reached!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  return { open, reached, opened, arrived };
}

/** `pool`, whose first transaction waits at its COMMIT until `open`, having said it `arrived`. */
function holdFirstCommit(pool: PostgresPool) {
  const gate = barrier();
  let held = false;
  const gated: PostgresPool = {
    async connect() {
      const session = await pool.connect();
      return {
        query: async (text, params) => {
          if (text === "COMMIT" && !held) {
            held = true;
            gate.reached();
            await gate.opened;
          }
          return session.query(text, params);
        },
        release: (error) => session.release(error),
        on: session.on?.bind(session),
        removeListener: session.removeListener?.bind(session),
      };
    },
  };
  return { pool: gated, open: gate.open, arrived: gate.arrived };
}

let projects = 0;
/** `n` projects bound to their workspace, each with a wake due now, as the executor leaves them. */
async function dueProjects(n: number): Promise<ProjectScope[]> {
  const scopes = Array.from({ length: n }, () =>
    scopeForTest("wsp_pg", `prj_sched_${String(++projects).padStart(4, "0")}`),
  );
  for (const scope of scopes) {
    await admin.query("INSERT INTO runtime.project_bindings VALUES ($1, $2)", [
      scope.projectId,
      scope.workspaceId,
    ]);
    await admin.query("INSERT INTO runtime.project_wakeups (project_id, next_at) VALUES ($1, $2)", [
      scope.projectId,
      clock.now(),
    ]);
  }
  return scopes;
}

/** Sessions of the database that wait for a lock. */
async function lockWaiters(): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'`,
    [database],
  );
  return rows[0]!.n;
}

async function leaseOf(projectId: string): Promise<string | null> {
  const { rows } = await admin.query<{ lease_token: string | null }>(
    "SELECT lease_token FROM runtime.project_wakeups WHERE project_id = $1",
    [projectId],
  );
  return rows[0]!.lease_token;
}

/** A scheduler on `pool` whose wakes record their project, then do `then`. */
function schedulerOn(
  pool: PostgresPool,
  then: (scope: ProjectScope) => Promise<void> = async () => undefined,
) {
  const woken: string[] = [];
  const scheduler = createPostgresScheduler({
    pool,
    clock,
    runWake: async (scope) => {
      woken.push(scope.projectId);
      await then(scope);
    },
  });
  return { scheduler, woken };
}

describe("the scheduler on a real Postgres", () => {
  it("lets a second scheduler claim, without waiting, only the projects the first one's open claim did not take", async () => {
    const scopes = await dueProjects(SCHEDULER_CONCURRENT_WAKES + 3);
    const held = holdFirstCommit(schedulerPool());
    const a = schedulerOn(held.pool);
    const b = schedulerOn(schedulerPool());
    const aPoll = a.scheduler.poll();
    await held.arrived;
    // A's claim has taken its projects and not committed: B skips them rather than wait for A.
    let bSettled = false;
    const bPoll = b.scheduler.poll().finally(() => (bSettled = true));
    try {
      await waitUntil(async () => bSettled || (await lockWaiters()) > 0);
      expect(bSettled).toBe(true);
    } finally {
      held.open();
    }
    expect(await aPoll).toBe(SCHEDULER_CONCURRENT_WAKES);
    expect(await bPoll).toBe(3);
    await Promise.all([a.scheduler.idle(), b.scheduler.idle()]);
    expect([...a.woken, ...b.woken].sort()).toEqual(scopes.map((s) => s.projectId));
    expect(b.woken).toEqual(scopes.slice(SCHEDULER_CONCURRENT_WAKES).map((s) => s.projectId));
  });

  it("commits the claim before the wake runs, and holds no lock on the row while it runs", async () => {
    const [scope] = await dueProjects(1);
    const seen: { lease: string | null }[] = [];
    const { scheduler } = schedulerOn(schedulerPool(), async () => {
      // Another session sees the lease, and can lock the row at once.
      await admin.query("BEGIN");
      try {
        await admin.query("SET LOCAL lock_timeout = '1s'");
        const { rows } = await admin.query<{ lease_token: string | null }>(
          "SELECT lease_token FROM runtime.project_wakeups WHERE project_id = $1 FOR UPDATE NOWAIT",
          [scope!.projectId],
        );
        seen.push({ lease: rows[0]!.lease_token });
      } finally {
        await admin.query("ROLLBACK");
      }
    });
    expect(await scheduler.poll()).toBe(1);
    await scheduler.idle();
    expect(seen).toEqual([{ lease: expect.any(String) }]);
    expect(await leaseOf(scope!.projectId)).toBeNull();
  });

  it("never clears a newer claim when a wake whose lease expired releases it", async () => {
    const [scope] = await dueProjects(1);
    const aGate = barrier();
    const a = schedulerOn(schedulerPool(), () => aGate.opened);
    expect(await a.scheduler.poll()).toBe(1);
    const aLease = await leaseOf(scope!.projectId);
    // A's wake outlives its lease; B claims the project.
    clock.advance(WAKE_LEASE_MS);
    const bGate = barrier();
    const b = schedulerOn(schedulerPool(), () => bGate.opened);
    expect(await b.scheduler.poll()).toBe(1);
    const bLease = await leaseOf(scope!.projectId);
    expect(bLease).not.toBe(aLease);
    // A finishes and releases: B's claim stands, so a third scheduler does not claim the project.
    aGate.open();
    await a.scheduler.idle();
    expect(await leaseOf(scope!.projectId)).toBe(bLease);
    const c = schedulerOn(schedulerPool());
    expect(await c.scheduler.poll()).toBe(0);
    bGate.open();
    await b.scheduler.idle();
    expect(await leaseOf(scope!.projectId)).toBeNull();
    expect(c.woken).toEqual([]);
  });

  it("runs fewer wakes at once than its pool has sessions, so a wake and a release never wait for one", async () => {
    expect(SCHEDULER_CONCURRENT_WAKES).toBeLessThan(SCHEDULER_POOL_SIZE);
    const scopes = await dueProjects(SCHEDULER_CONCURRENT_WAKES + 2);
    const pool = schedulerPool();
    const gate = barrier();
    let running = 0;
    const failures: unknown[] = [];
    // Each wake holds one session of the pool until the gate opens, as the executor's wake borrows
    // one at a time.
    const { scheduler, woken } = schedulerOn(pool, async () => {
      let session: PostgresPoolClient;
      try {
        session = await pool.connect();
      } catch (error) {
        failures.push(error);
        throw error;
      }
      running += 1;
      try {
        await gate.opened;
      } finally {
        running -= 1;
        session.release();
      }
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await scheduler.poll()).toBe(SCHEDULER_CONCURRENT_WAKES);
      await waitUntil(async () => running === SCHEDULER_CONCURRENT_WAKES || failures.length > 0);
      // Every slot is taken: the next poll claims nothing, and a session is still free.
      expect(await scheduler.poll()).toBe(0);
      expect(pool.waitingCount).toBe(0);
      expect(pool.totalCount - pool.idleCount).toBe(SCHEDULER_CONCURRENT_WAKES);
      gate.open();
      await scheduler.idle();
      // These fake wakes write no next_at, as the executor would: their rows are settled here.
      await admin.query(
        "UPDATE runtime.project_wakeups SET next_at = NULL WHERE project_id = ANY($1)",
        [woken],
      );
      expect(await scheduler.poll()).toBe(2);
      await scheduler.idle();
    } finally {
      gate.open();
      vi.restoreAllMocks();
    }
    expect(failures).toEqual([]);
    expect([...woken].sort()).toEqual(scopes.map((s) => s.projectId));
  });

  it(
    "gives up waiting for a session of a pool whose sessions are all held",
    async () => {
      await dueProjects(1);
      const pool = schedulerPool();
      const held = await Promise.all(
        Array.from({ length: SCHEDULER_POOL_SIZE }, () => pool.connect()),
      );
      try {
        const { scheduler, woken } = schedulerOn(pool);
        const started = Date.now();
        await expect(scheduler.poll()).rejects.toThrow(/timeout/i);
        expect(Date.now() - started).toBeGreaterThanOrEqual(SCHEDULER_CONNECT_TIMEOUT_MS - 100);
        expect(woken).toEqual([]);
        // Its claim slots are given back: once a session is free, the next poll claims the wake.
        held.pop()!.release();
        expect(await scheduler.poll()).toBe(1);
        await scheduler.idle();
      } finally {
        for (const session of held) session.release();
      }
    },
    SCHEDULER_CONNECT_TIMEOUT_MS + 20_000,
  );
});
