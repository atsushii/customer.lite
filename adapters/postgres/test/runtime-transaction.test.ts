// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { PostgresPool, PostgresPoolClient } from "../src/index";
import { inRuntimeTransaction } from "../src/runtime-transaction";

// The sessions the queues and the scheduler write `runtime` on keep the one discard rule of
// `withPooledSession` (pooled-session.ts): a session the server ended is discarded, and one the
// server only refused a statement on goes back to the pool.

/** A pool of one fake session that records what it is sent, and how it was released. */
function fakePool(fail: (text: string) => Error | undefined) {
  const sent: string[] = [];
  const released: Array<Error | undefined> = [];
  const session: PostgresPoolClient = {
    async query(text) {
      sent.push(text);
      const error = fail(text);
      if (error) throw error;
      return { rows: [], rowCount: 1 };
    },
    release: (error) => void released.push(error),
  };
  const pool: PostgresPool = { connect: async () => session };
  return { pool, sent, released };
}

/** A database error with Postgres's SQLSTATE, as `pg` raises it. */
const reported = (code: string, severity = "ERROR") =>
  Object.assign(new Error(`SQLSTATE ${code}`), { code, severity });

const WRITE = "UPDATE runtime.jobs SET attempts = attempts + 1";

describe("inRuntimeTransaction's session", () => {
  it.each([
    ["the server ended the session", reported("57P01", "FATAL")],
    ["the connection failed", reported("08006")],
  ])("is discarded when a statement failed because %s", async (_, error) => {
    const { pool, sent, released } = fakePool((text) => (text === WRITE ? error : undefined));
    await expect(inRuntimeTransaction(pool, (tx) => tx.query(WRITE))).rejects.toBe(error);
    expect(sent.at(-1)).toBe("ROLLBACK");
    expect(released).toEqual([error]);
  });

  it("goes back to the pool when the server refused a statement, as a unique violation", async () => {
    const violation = reported("23505");
    const { pool, sent, released } = fakePool((text) => (text === WRITE ? violation : undefined));
    await expect(inRuntimeTransaction(pool, (tx) => tx.query(WRITE))).rejects.toBe(violation);
    expect(sent.at(-1)).toBe("ROLLBACK");
    expect(released).toEqual([undefined]);
  });
});
