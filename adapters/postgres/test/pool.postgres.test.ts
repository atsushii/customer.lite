// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import {
  createPostgresPool,
  createPostgresSchedulerPool,
  QUERY_TIMEOUT_MS,
  STATEMENT_TIMEOUT_MS,
} from "../src/index";
import { TestServer, type TestRole } from "./real-postgres";

// A statement the server never answers, such as a COMMIT on a connection lost without a reset,
// must not hold its session, and the project's lock with it, forever: the client gives up.
describe("a process's pool on a real Postgres", () => {
  let server: TestServer;
  let role: TestRole;
  let database: string;
  beforeAll(async () => {
    server = await TestServer.open();
    role = await server.createRole();
    database = await server.createDatabase(role.name);
  });
  afterAll(() => server.close());

  it("gives up on a statement that gets no answer within its query timeout", async () => {
    const pool = createPostgresPool("DATABASE_URL", role.urlFor(database), "read committed", {
      max: 2,
      queryTimeoutMs: 300,
    });
    try {
      const started = Date.now();
      // pg_sleep stands for a server that does not answer: no statement timeout ends it.
      await expect(pool.query("SELECT pg_sleep(5)")).rejects.toThrow(/timeout/i);
      expect(Date.now() - started).toBeLessThan(2_000);
      // The pool still lends a working session afterwards.
      expect((await pool.query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
    } finally {
      await pool.end();
    }
  });

  it("waits past the server's statement timeout by default, so only an unanswered statement trips it", () => {
    expect(QUERY_TIMEOUT_MS).toBeGreaterThan(STATEMENT_TIMEOUT_MS);
  });

  it("is the scheduler's too, which gives up after the same query timeout", async () => {
    const pool = createPostgresSchedulerPool("DATABASE_URL", role.urlFor(database)) as pg.Pool;
    expect((pool.options as { query_timeout?: number }).query_timeout).toBe(QUERY_TIMEOUT_MS);
    await pool.end();
  });

  it("sets each session's default isolation", async () => {
    const pool = createPostgresPool("DATABASE_URL", role.urlFor(database), "serializable", {
      max: 1,
    });
    try {
      expect(
        (await pool.query("SELECT current_setting('default_transaction_isolation') AS level")).rows,
      ).toEqual([{ level: "serializable" }]);
    } finally {
      await pool.end();
    }
  });
});
