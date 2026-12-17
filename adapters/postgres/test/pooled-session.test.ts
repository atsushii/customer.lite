// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { PostgresPool, PostgresPoolClient } from "../src/index";
import { inTransaction, withPooledSession } from "../src/pooled-session";

/** A pool of one fake session that records what it is sent, and how it was released. */
function fakePool(fail: (text: string) => Error | undefined = () => undefined) {
  const sent: string[] = [];
  const params: unknown[][] = [];
  const released: Array<Error | undefined> = [];
  const listeners = new Set<(error: Error) => void>();
  const session: PostgresPoolClient = {
    async query(text, values) {
      sent.push(text);
      params.push(values ?? []);
      const error = fail(text);
      if (error) throw error;
      return { rows: [{ n: 1 }], rowCount: 1 };
    },
    release: (error) => void released.push(error),
    on: (_event, listener) => listeners.add(listener),
    removeListener: (_event, listener) => listeners.delete(listener),
  };
  const pool: PostgresPool = { connect: async () => session };
  return { pool, sent, params, released, listeners };
}

/** A database error with Postgres's SQLSTATE, as `pg` and PGlite raise them. */
const reported = (code: string, severity = "ERROR") =>
  Object.assign(new Error(`SQLSTATE ${code}`), { code, severity });

describe("withPooledSession", () => {
  it("lends the session and returns it to the pool, listening for its loss only while lent", async () => {
    const { pool, sent, released, listeners } = fakePool();
    const rows = await withPooledSession(pool, async (session) => {
      expect(listeners.size).toBe(1);
      return (await session.query("SELECT 1")).rows;
    });
    expect(rows).toEqual([{ n: 1 }]);
    expect(sent).toEqual(["SELECT 1"]);
    expect(released).toEqual([undefined]);
    expect(listeners.size).toBe(0);
  });

  it("discards a session Postgres ended while it was lent", async () => {
    const lost = new Error("connection terminated");
    const { pool, released, listeners } = fakePool((text) => {
      // The server ends the session between statements: pg emits `error` on the client.
      if (text === "SELECT 1") for (const listener of listeners) listener(lost);
      return undefined;
    });
    await withPooledSession(pool, (session) => session.query("SELECT 1"));
    expect(released).toEqual([lost]);
  });

  it.each([
    ["a lost connection", new Error("Connection terminated unexpectedly")],
    ["the client's query timeout", new Error("Query read timeout")],
    [
      "a socket's error code, which is no SQLSTATE",
      Object.assign(new Error("x"), { code: "ECONNRESET" }),
    ],
    ["a FATAL error, after which the server closes the session", reported("57P01", "FATAL")],
    [
      "a session-ending SQLSTATE whose severity the server translated",
      reported("25P03", "SCHWERWIEGEND"),
    ],
    ["a connection exception", reported("08006", "FEHLER")],
  ])("discards a session a statement failed on with %s", async (_, failure) => {
    const { pool, released } = fakePool((text) => (text === "SELECT 1" ? failure : undefined));
    const thrown = await withPooledSession(pool, (session) => session.query("SELECT 1")).catch(
      (error: unknown) => error,
    );
    expect(thrown).toBe(failure);
    expect(released).toEqual([failure]);
  });

  it("returns a session after an error the server reported, or one the work threw itself", async () => {
    const unique = reported("23505");
    const { pool, released } = fakePool((text) => (text === "INSERT" ? unique : undefined));
    await expect(withPooledSession(pool, (session) => session.query("INSERT"))).rejects.toBe(
      unique,
    );
    const refused = new Error("refused");
    await expect(
      withPooledSession(pool, async () => {
        throw refused;
      }),
    ).rejects.toBe(refused);
    expect(released).toEqual([undefined, undefined]);
  });

  it("sets a search path once per session, the first time it is lent with it", async () => {
    const { pool, sent } = fakePool();
    for (const text of ["SELECT 1", "SELECT 2"]) {
      await withPooledSession(pool, (session) => session.query(text), { searchPath: "control" });
    }
    expect(sent).toEqual(["SET search_path TO control", "SELECT 1", "SELECT 2"]);
  });

  it("sets it again on a session whose first try failed", async () => {
    let failures = 1;
    const { pool, sent, released } = fakePool((text) =>
      text.includes("search_path") && failures-- > 0
        ? new Error("Connection terminated")
        : undefined,
    );
    const borrow = () =>
      withPooledSession(pool, (session) => session.query("SELECT 1"), { searchPath: "control" });
    await expect(borrow()).rejects.toThrow("Connection terminated");
    await borrow();
    expect(sent).toEqual(["SET search_path TO control", "SET search_path TO control", "SELECT 1"]);
    expect(released).toHaveLength(2);
  });

  it("refuses a search path that is not a schema's name", async () => {
    const { pool, sent } = fakePool();
    await expect(
      withPooledSession(pool, (session) => session.query("SELECT 1"), {
        searchPath: "control; DROP TABLE x",
      }),
    ).rejects.toThrow(/schema's name/);
    expect(sent).toEqual([]);
  });
});

describe("inTransaction", () => {
  it("begins at the isolation, sets each setting for the transaction alone with bound values, and commits", async () => {
    const { pool, sent, params } = fakePool();
    const result = await withPooledSession(pool, (session) =>
      inTransaction(
        session,
        "read committed",
        { "app.project_id": "prj_1", lock_timeout: "10000ms" },
        async (tx) => (await tx.query("SELECT 1")).rows,
      ),
    );
    expect(result).toEqual([{ n: 1 }]);
    expect(sent).toEqual([
      "BEGIN ISOLATION LEVEL READ COMMITTED",
      "SELECT set_config('app.project_id', $1, true), set_config('lock_timeout', $2, true)",
      "SELECT 1",
      "COMMIT",
    ]);
    expect(params[1]).toEqual(["prj_1", "10000ms"]);
  });

  it("sends no settings statement when there are none", async () => {
    const { pool, sent } = fakePool();
    await withPooledSession(pool, (session) =>
      inTransaction(session, "serializable", {}, (tx) => tx.query("SELECT 1")),
    );
    expect(sent).toEqual(["BEGIN ISOLATION LEVEL SERIALIZABLE", "SELECT 1", "COMMIT"]);
  });

  it("refuses a setting name that is not a plain identifier", async () => {
    const { pool, sent } = fakePool();
    await expect(
      withPooledSession(pool, (session) =>
        inTransaction(session, "serializable", { "x', 'y": "z" }, (tx) => tx.query("SELECT 1")),
      ),
    ).rejects.toThrow(/setting name/);
    expect(sent).toEqual([]);
  });

  it("rolls back and rethrows the work's error, keeping a session the rollback left usable", async () => {
    const unique = reported("23505");
    const { pool, sent, released } = fakePool((text) => (text === "INSERT" ? unique : undefined));
    await expect(
      withPooledSession(pool, (session) =>
        inTransaction(session, "serializable", {}, (tx) => tx.query("INSERT")),
      ),
    ).rejects.toBe(unique);
    expect(sent).toEqual(["BEGIN ISOLATION LEVEL SERIALIZABLE", "INSERT", "ROLLBACK"]);
    expect(released).toEqual([undefined]);
  });

  it("reports the work's error when the rollback fails too, and discards the session", async () => {
    const refused = new Error("refused");
    const notConnected = new Error("Client was closed and is not queryable");
    const { pool, released } = fakePool((text) => (text === "ROLLBACK" ? notConnected : undefined));
    await expect(
      withPooledSession(pool, (session) =>
        inTransaction(session, "read committed", {}, async () => {
          throw refused;
        }),
      ),
    ).rejects.toBe(refused);
    expect(released).toEqual([notConnected]);
  });
});
