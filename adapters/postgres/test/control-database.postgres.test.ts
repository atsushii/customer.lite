// SPDX-License-Identifier: AGPL-3.0-only
import type { CompiledQuery } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { postgresControlDatabase } from "../src/control-database";
import {
  connectPostgres,
  postgresClientConfig,
  type PostgresPool,
  type PostgresPoolClient,
} from "../src/index";
import { TestServer, waitUntil } from "./real-postgres";

// The control plane's sessions on a real Postgres (ADR 0079, decisions 14 and 15): a read is its
// one statement, on a session put on the `control` schema once; a write that fails to serialize
// runs again on the same session, which goes back to the pool; a session lost while held is
// discarded, and the next borrower gets a new one.

const statement = (text: string, parameters: unknown[] = []) =>
  ({ sql: text, parameters, query: {} as never, queryId: {} as never }) as CompiledQuery;

let server: TestServer;
let url: string;
let pool: pg.Pool;
let other: pg.Client;
const sessionsEnded: Promise<void>[] = [];

beforeAll(async () => {
  server = await TestServer.open();
  const role = await server.createRole();
  const database = await server.createDatabase(role.name);
  url = role.urlFor(database);
  other = await connectPostgres("DATABASE_URL", url, "serializable");
  await other.query(`CREATE SCHEMA control;
    CREATE TABLE control.seats (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL UNIQUE)`);
  // One session at most, so the same one is lent again unless it was discarded.
  pool = new pg.Pool({ ...postgresClientConfig("DATABASE_URL", url, "serializable"), max: 1 });
  pool.on("connect", (client) => {
    sessionsEnded.push(new Promise((resolve) => client.once("end", () => resolve())));
  });
  pool.on("error", () => undefined);
});

afterAll(async () => {
  await other.end();
  await pool.end();
  await Promise.all(sessionsEnded);
  await server.close();
});

beforeEach(async () => {
  await other.query("DELETE FROM control.seats");
});

/**
 * `pool`, recording every statement its sessions run and the backend each is lent on, and holding
 * the first statement that starts with `pausedAt` until `resume`, after it ran. Each `pg` client
 * keeps one wrapper, so the search path set on a session is known when it is lent again.
 */
function recordingPool(pausedAt?: string) {
  const sent: string[] = [];
  let reached!: () => void;
  const atBarrier = new Promise<void>((resolve) => (reached = resolve));
  let resume!: () => void;
  const barrier = new Promise<void>((resolve) => (resume = resolve));
  let paused = false;
  const wrappers = new WeakMap<pg.PoolClient, PostgresPoolClient>();
  const recording: PostgresPool = {
    async connect() {
      const client = await pool.connect();
      let wrapper = wrappers.get(client);
      if (wrapper === undefined) {
        wrapper = {
          async query(text: string, params?: unknown[]) {
            sent.push(text);
            const result = await client.query(text, params);
            if (pausedAt !== undefined && !paused && text.startsWith(pausedAt)) {
              paused = true;
              reached();
              await barrier;
            }
            return result;
          },
          release: (error?: Error) => client.release(error),
          on: (event, listener) => client.on(event, listener),
          removeListener: (event, listener) => client.removeListener(event, listener),
        };
        wrappers.set(client, wrapper);
      }
      return wrapper;
    },
  };
  return { recording, sent, atBarrier, resume };
}

const backend = statement("SELECT pg_backend_pid() AS pid");
const pidOf = async (db: ReturnType<typeof postgresControlDatabase>) =>
  ((await db.read<{ pid: number }>(backend)) as Array<{ pid: number }>)[0]!.pid;

describe("the control plane's sessions on a real Postgres", () => {
  it("reads in one statement, at SERIALIZABLE, on the control schema the session was put on once", async () => {
    const { recording, sent } = recordingPool();
    const db = postgresControlDatabase(recording);
    const probe = statement(
      `SELECT current_setting('transaction_isolation') AS isolation,
              current_setting('search_path') AS search_path,
              (SELECT count(*)::int FROM seats) AS seats`,
    );
    const first = await db.read(probe);
    sent.length = 0;
    const second = await db.read(probe);
    expect(first).toEqual([{ isolation: "serializable", search_path: "control", seats: 0 }]);
    expect(second).toEqual(first);
    // Before this change: BEGIN, set_config('search_path'), the read, COMMIT.
    expect(sent).toEqual([probe.sql]);
  });

  it("runs a write that failed to serialize again on the same session, which goes back to the pool", async () => {
    const { recording, sent, atBarrier, resume } = recordingPool("SELECT count(*)");
    const db = postgresControlDatabase(recording);
    const pid = await pidOf(db);
    sent.length = 0;
    // The workspace cap: add a seat only while the workspace has none. Between this write's read
    // and its insert, another connection takes the seat the same way and commits.
    const write = db.batch([
      statement("SELECT count(*) FROM seats WHERE workspace_id = 'w'"),
      statement(
        "INSERT INTO seats SELECT 'w', 'b' WHERE NOT EXISTS (SELECT 1 FROM seats WHERE workspace_id = 'w')",
      ),
    ]);
    await atBarrier;
    await other.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await other.query("SELECT count(*) FROM control.seats WHERE workspace_id = 'w'");
    await other.query("INSERT INTO control.seats VALUES ('w', 'a')");
    await other.query("COMMIT");
    resume();
    await write;
    expect(sent.filter((text) => text.startsWith("BEGIN"))).toHaveLength(2);
    expect(sent.filter((text) => text === "ROLLBACK")).toHaveLength(1);
    const { rows } = await other.query("SELECT user_id FROM control.seats ORDER BY user_id");
    expect(rows).toEqual([{ user_id: "a" }]);
    expect(await pidOf(db)).toBe(pid);
  });

  it("keeps a session after a unique index's refusal", async () => {
    const db = postgresControlDatabase(recordingPool().recording);
    const pid = await pidOf(db);
    const insert = statement("INSERT INTO seats VALUES ('w', 'a')");
    await db.batch([insert]);
    const refused = await db.batch([insert]).catch((error: unknown) => error);
    expect(db.isUniqueViolation(refused)).toBe(true);
    expect(await pidOf(db)).toBe(pid);
  });

  it("discards a session lost while held, and lends the next borrower a new one on the control schema", async () => {
    const { recording, atBarrier, resume } = recordingPool("SELECT count(*)");
    const db = postgresControlDatabase(recording);
    const pid = await pidOf(db);
    const write = db
      .batch([
        statement("SELECT count(*) FROM seats"),
        statement("INSERT INTO seats VALUES ('w', 'lost')"),
      ])
      .catch((error: unknown) => error);
    await atBarrier;
    await other.query("SELECT pg_terminate_backend($1)", [pid]);
    await waitUntil(async () => {
      const { rows } = await other.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid]);
      return rows.length === 0;
    });
    resume();
    expect(await write).toBeInstanceOf(Error);
    const next = await db.read<{ pid: number; search_path: string }>(
      statement(
        "SELECT pg_backend_pid() AS pid, current_setting('search_path') AS search_path, (SELECT count(*)::int FROM seats) AS seats",
      ),
    );
    expect(next).toEqual([{ pid: expect.any(Number), search_path: "control", seats: 0 }]);
    expect((next[0] as { pid: number }).pid).not.toBe(pid);
  });
});
