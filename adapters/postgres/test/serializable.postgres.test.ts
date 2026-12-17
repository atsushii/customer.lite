// SPDX-License-Identifier: AGPL-3.0-only
import type pg from "pg";
import { StoreBusyError } from "@customer-lite/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkDefaultIsolation,
  connectPostgres,
  inSerializableTransaction,
  type PostgresSession,
  type TransactionIsolation,
} from "../src/index";
import { TestServer, type TestRole } from "./real-postgres";

// ADR 0079, decision 15: control-plane writes run at SERIALIZABLE, tried at most three times.
// The rule under test is a conditional write that relies on D1's single writer, such as the
// workspace cap: insert a seat only while the workspace has none. Two transactions on two
// connections are stepped with explicit barriers: B reads, then A reads, writes, and commits,
// then B writes.
describe("SERIALIZABLE control-plane writes on a real Postgres", () => {
  let server: TestServer;
  let role: TestRole;
  let database: string;
  let a: pg.Client;
  let b: pg.Client;
  beforeAll(async () => {
    server = await TestServer.open();
    role = await server.createRole();
    database = await server.createDatabase(role.name);
    [a, b] = await Promise.all([connect("serializable"), connect("serializable")]);
    await a.query("CREATE TABLE seats (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL)");
  });
  beforeEach(async () => {
    await a.query("DELETE FROM seats");
  });
  afterAll(async () => {
    await Promise.all([a.end(), b.end()]);
    await server.close();
  });

  const connect = (isolation: TransactionIsolation) =>
    connectPostgres("DATABASE_URL", role.urlFor(database), isolation);
  const seats = async () =>
    (await a.query<{ user_id: string }>("SELECT user_id FROM seats ORDER BY user_id")).rows.map(
      (row) => row.user_id,
    );
  const count = async (tx: PostgresSession) =>
    (
      (await tx.query("SELECT count(*)::int AS n FROM seats WHERE workspace_id = 'w'")).rows[0] as {
        n: number;
      }
    ).n;

  /** A's whole transaction: read the workspace's seats and add `user` while there is none. */
  const takeSeatAsA = (user: string) =>
    inSerializableTransaction(a, async (tx) => {
      if ((await count(tx)) === 0) await tx.query("INSERT INTO seats VALUES ('w', $1)", [user]);
    });

  it("at READ COMMITTED, the stepped writes break the rule", async () => {
    const [ra, rb] = await Promise.all([connect("read committed"), connect("read committed")]);
    try {
      await rb.query("BEGIN");
      expect(await count(rb)).toBe(0);
      await ra.query("BEGIN");
      expect(await count(ra)).toBe(0);
      await ra.query("INSERT INTO seats VALUES ('w', 'a')");
      await ra.query("COMMIT");
      await rb.query("INSERT INTO seats VALUES ('w', 'b')");
      await rb.query("COMMIT");
    } finally {
      await Promise.all([ra.end(), rb.end()]);
    }
    expect(await seats()).toEqual(["a", "b"]);
  });

  it("at SERIALIZABLE, one attempt of the later writer fails with a serialization failure", async () => {
    await b.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    expect(await count(b)).toBe(0);
    await takeSeatAsA("a");
    const late = b.query("INSERT INTO seats VALUES ('w', 'b')").then(() => b.query("COMMIT"));
    await expect(late).rejects.toMatchObject({ code: "40001" });
    await b.query("ROLLBACK");
    expect(await seats()).toEqual(["a"]);
  });

  it("tries the later writer again, which then sees the earlier one's seat and keeps the rule", async () => {
    let attempts = 0;
    await inSerializableTransaction(b, async (tx) => {
      attempts += 1;
      const n = await count(tx);
      if (attempts === 1) await takeSeatAsA("a");
      if (n === 0) await tx.query("INSERT INTO seats VALUES ('w', 'b')");
    });
    expect(attempts).toBe(2);
    expect(await seats()).toEqual(["a"]);
  });

  it("fails with StoreBusyError after the third serialization failure, and writes nothing of the failed work", async () => {
    let attempts = 0;
    const outcome = inSerializableTransaction(b, async (tx) => {
      attempts += 1;
      await count(tx);
      // A commits a seat of its own between B's read and B's write, every time.
      await inSerializableTransaction(a, async (ta) => {
        await ta.query("SELECT count(*) FROM seats WHERE workspace_id = 'w'");
        await ta.query("INSERT INTO seats VALUES ('w', $1)", [`a${String(attempts)}`]);
      });
      await tx.query("INSERT INTO seats VALUES ('w', 'b')");
    });
    // With the default pause between tries; the database's error is not passed on.
    await expect(outcome).rejects.toBeInstanceOf(StoreBusyError);
    expect(attempts).toBe(3);
    expect(await seats()).toEqual(["a1", "a2", "a3"]);
  });

  it("opens control connections at SERIALIZABLE and runtime ones at READ COMMITTED, and checks them", async () => {
    const level = async (client: pg.Client) =>
      (
        await client.query<{ level: string }>(
          "SELECT current_setting('transaction_isolation') AS level",
        )
      ).rows[0]!.level;
    const runtime = await connect("read committed");
    try {
      // A single statement outside a transaction, as Better Auth runs its writes.
      expect(await level(b)).toBe("serializable");
      expect(await level(runtime)).toBe("read committed");
      await expect(checkDefaultIsolation(b, "serializable")).resolves.toBeUndefined();
      await expect(checkDefaultIsolation(runtime, "read committed")).resolves.toBeUndefined();
      await expect(checkDefaultIsolation(runtime, "serializable")).rejects.toThrow(
        "The connection's default transaction isolation is read committed, not serializable.",
      );
      // A database default does not move a connection that sets its own.
      await server.admin.query(
        `ALTER DATABASE ${database} SET default_transaction_isolation = 'repeatable read'`,
      );
      const after = await connect("read committed");
      try {
        expect(await level(after)).toBe("read committed");
      } finally {
        await after.end();
      }
    } finally {
      await runtime.end();
      await server.admin.query(`ALTER DATABASE ${database} RESET default_transaction_isolation`);
    }
  });
});
