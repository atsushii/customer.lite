// SPDX-License-Identifier: AGPL-3.0-only
import type { DeliveryJob, QueueMessage } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  connectPostgres,
  createPostgresJobQueues,
  createPostgresJobRunner,
  JOB_LEASE_MS,
  migratePostgres,
  postgresClientConfig,
  postgresRuntimeMigrations,
  type PostgresPool,
} from "../src/index";
import { TestServer, waitUntil, type TestRole } from "./real-postgres";

// ADR 0079, decision 13 on a real Postgres: two runners on two pools stand for two `delivery`
// processes. The claim is stepped: runner A's claim transaction waits at its COMMIT while runner B
// claims. Each case was shown to fail without its guard (`FOR UPDATE SKIP LOCKED`, the lease).

let server: TestServer;
let appRole: TestRole;
let database: string;
let admin: pg.Client;
const pools: pg.Pool[] = [];
const sessionsEnded: Promise<void>[] = [];
const clock = new ManualClock(Date.UTC(2026, 0, 1));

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
  await admin.query("DELETE FROM runtime.jobs");
  clock.set(Date.UTC(2026, 0, 1));
});
afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await Promise.all(sessionsEnded);
  await server.close();
});

/** A pool of the app role's sessions, as each `delivery` process opens one. */
function appPool(): pg.Pool {
  const pool = new pg.Pool({
    ...postgresClientConfig("DATABASE_URL", appRole.urlFor(database), "read committed"),
    max: 2,
  });
  pool.on("connect", (client) => {
    sessionsEnded.push(new Promise((resolve) => client.once("end", () => resolve())));
  });
  pools.push(pool);
  return pool;
}

/** `pool`, whose first transaction waits at its COMMIT until `open`, having said it `arrived`. */
function holdFirstCommit(pool: PostgresPool) {
  let open!: () => void;
  let reached!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  let held = false;
  const gated: PostgresPool = {
    async connect() {
      const session = await pool.connect();
      return {
        query: async (text, params) => {
          if (text === "COMMIT" && !held) {
            held = true;
            reached();
            await opened;
          }
          return session.query(text, params);
        },
        release: (error) => session.release(error),
        on: session.on?.bind(session),
        removeListener: session.removeListener?.bind(session),
      };
    },
  };
  return { pool: gated, open, arrived };
}

const deliveryJob = (n: number): DeliveryJob => ({
  v: 1,
  kind: "deliver",
  workspaceId: "wsp_pg",
  projectId: "prj_pg",
  messageId: `msg_${n}`,
});

/** A runner on `pool` whose consumer records each message it is handed, then does `then`. */
function runnerOn(pool: PostgresPool, then: () => Promise<void> = async () => undefined) {
  const handed: QueueMessage[] = [];
  const runner = createPostgresJobRunner({
    pool,
    clock,
    consume: async (messages) => {
      handed.push(...messages);
      await then();
    },
  });
  return { runner, handed };
}
const messageIds = (messages: QueueMessage[]) =>
  messages.map((message) => (message.body as DeliveryJob).messageId);

describe("the jobs runner on a real Postgres", () => {
  it("lets a second runner claim, without waiting, only the jobs the first runner's open claim did not take", async () => {
    await createPostgresJobQueues(appPool(), clock).deliveries.send(
      Array.from({ length: 12 }, (_, i) => deliveryJob(i)),
    );
    const held = holdFirstCommit(appPool());
    const a = runnerOn(held.pool);
    const b = runnerOn(appPool());
    const aRun = a.runner.runBatch("deliveries");
    await held.arrived;
    // A's claim has taken its 10 jobs and not committed: B skips them rather than wait for A.
    let bSettled = false;
    const bRun = b.runner.runBatch("deliveries").finally(() => (bSettled = true));
    try {
      await waitUntil(
        async () =>
          bSettled ||
          (
            await admin.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = $1 AND wait_event_type = 'Lock'`,
              [database],
            )
          ).rows[0]!.n > 0,
      );
      expect(bSettled).toBe(true);
    } finally {
      held.open();
    }
    expect(await aRun).toBe(10);
    expect(await bRun).toBe(2);
    expect(messageIds(a.handed)).toEqual(Array.from({ length: 10 }, (_, i) => `msg_${i}`));
    expect(messageIds(b.handed)).toEqual(["msg_10", "msg_11"]);
    expect((await admin.query("SELECT 1 FROM runtime.jobs")).rowCount).toBe(0);
  });

  it("never hands a leased job to a second runner, until the lease of a crashed consumer expires", async () => {
    await createPostgresJobQueues(appPool(), clock).deliveries.send([deliveryJob(1)]);
    // A claimed and committed; its consumer never returns, as one whose process died.
    const a = runnerOn(appPool(), () => new Promise<void>(() => undefined));
    void a.runner.runBatch("deliveries");
    await waitUntil(async () => a.handed.length === 1);
    const b = runnerOn(appPool());
    expect(await b.runner.runBatch("deliveries")).toBe(0);
    clock.advance(JOB_LEASE_MS - 1);
    expect(await b.runner.runBatch("deliveries")).toBe(0);
    clock.advance(1);
    expect(await b.runner.runBatch("deliveries")).toBe(1);
    expect(b.handed.map((message) => message.attempts)).toEqual([2]);
    expect(messageIds(b.handed)).toEqual(["msg_1"]);
  });
});
