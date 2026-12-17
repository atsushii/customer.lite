// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { postgresControlDatabase } from "../src/control-database";
import type { PostgresPool, PostgresPoolClient } from "../src/index";

/** A pool of one fake session that records what it is sent, and how it was released. */
function fakePool(fail: (text: string) => Error | undefined = () => undefined) {
  const sent: string[] = [];
  const released: Array<Error | undefined> = [];
  const listeners = new Set<(error: Error) => void>();
  const session: PostgresPoolClient = {
    async query(text) {
      sent.push(text);
      const error = fail(text);
      if (error) throw error;
      return { rows: [{ n: 1 }], rowCount: 1 };
    },
    release: (error) => void released.push(error),
    on: (_event, listener) => listeners.add(listener),
    removeListener: (_event, listener) => listeners.delete(listener),
  };
  const pool: PostgresPool = { connect: async () => session };
  return { pool, sent, released, listeners };
}

const read = { sql: "SELECT 1 AS n", parameters: [], query: {} as never, queryId: {} as never };

describe("postgresControlDatabase", () => {
  it("sends a read as one statement, at the session's SERIALIZABLE default, on a session already on the control schema", async () => {
    // Before: BEGIN ISOLATION LEVEL SERIALIZABLE, set_config('search_path', …), the read, and
    // COMMIT, four round trips for every read. Now the session is put on the control schema the
    // first time it is lent, and each read is the read alone.
    const { pool, sent, released, listeners } = fakePool();
    const db = postgresControlDatabase(pool);
    expect(await db.read(read)).toEqual([{ n: 1 }]);
    expect(sent).toEqual(["SET search_path TO control", "SELECT 1 AS n"]);
    sent.length = 0;
    expect(await db.read(read)).toEqual([{ n: 1 }]);
    expect(sent).toEqual(["SELECT 1 AS n"]);
    expect(released).toEqual([undefined, undefined]);
    expect(listeners.size).toBe(0);
  });

  it("runs a batch in one SERIALIZABLE transaction, with no search path statement of its own", async () => {
    const { pool, sent } = fakePool();
    const db = postgresControlDatabase(pool);
    await db.read(read);
    sent.length = 0;
    expect(await db.batch([read, read])).toEqual([
      { rows: [{ n: 1 }], changes: 1 },
      { rows: [{ n: 1 }], changes: 1 },
    ]);
    expect(sent).toEqual([
      "BEGIN ISOLATION LEVEL SERIALIZABLE",
      "SELECT 1 AS n",
      "SELECT 1 AS n",
      "COMMIT",
    ]);
  });

  it("runs a read that failed to serialize again, on the same session", async () => {
    let failures = 1;
    const { pool, sent, released } = fakePool((text) =>
      text === "SELECT 1 AS n" && failures-- > 0
        ? Object.assign(new Error("could not serialize"), { code: "40001" })
        : undefined,
    );
    expect(await postgresControlDatabase(pool).read(read)).toEqual([{ n: 1 }]);
    expect(sent.filter((text) => text === "SELECT 1 AS n")).toHaveLength(2);
    expect(released).toEqual([undefined]);
  });

  it("listens for a session lost while it holds it, and discards that session", async () => {
    const lost = new Error("connection terminated");
    const { pool, released, listeners } = fakePool((text) => {
      // The server ends the session between statements: pg emits `error` on the client.
      if (text === "SELECT 1 AS n") for (const listener of listeners) listener(lost);
      return undefined;
    });
    await postgresControlDatabase(pool).read(read);
    expect(released).toEqual([lost]);
    expect(listeners.size).toBe(0);
  });

  it("discards a session a statement failed on without the server's report, and keeps one the server refused a write on", async () => {
    const lost = new Error("Connection terminated unexpectedly");
    const dropped = fakePool((text) => (text === "SELECT 1 AS n" ? lost : undefined));
    await expect(postgresControlDatabase(dropped.pool).read(read)).rejects.toBe(lost);
    expect(dropped.released).toEqual([lost]);

    const unique = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const refused = fakePool((text) => (text === "SELECT 1 AS n" ? unique : undefined));
    await expect(postgresControlDatabase(refused.pool).batch([read])).rejects.toBe(unique);
    expect(refused.released).toEqual([undefined]);
  });

  it("rethrows a unique index's refusal at once, and names it as one; no other error", async () => {
    const refused = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const { pool, sent } = fakePool((text) => (text === "SELECT 1 AS n" ? refused : undefined));
    const db = postgresControlDatabase(pool);
    const thrown = await db.batch([read]).catch((error: unknown) => error);
    expect(thrown).toBe(refused);
    expect(sent.filter((text) => text.startsWith("BEGIN"))).toHaveLength(1);
    expect(db.isUniqueViolation(thrown)).toBe(true);
    expect(db.isUniqueViolation(Object.assign(new Error("x"), { code: "23503" }))).toBe(false);
    expect(db.isUniqueViolation(new Error("duplicate key value"))).toBe(false);
    expect(db.isUniqueViolation(null)).toBe(false);
  });
});
