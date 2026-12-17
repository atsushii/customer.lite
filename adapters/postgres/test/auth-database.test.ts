// SPDX-License-Identifier: AGPL-3.0-only
import { StoreBusyError } from "@customer-lite/core";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPostgresAuthDatabase,
  migratePostgres,
  postgresControlMigrations,
  type PostgresPool,
  type PostgresPoolClient,
  type WaitBeforeRetry,
} from "../src/index";
import { APP_ROLE, openPgliteDatabase, singleSessionPool, type PgliteDatabase } from "./pglite";

// The control plane as Better Auth reads and writes it on Postgres (ADR 0079, decision 22): each
// statement on its own, outside a transaction, at the connection's SERIALIZABLE default, with the
// `control` schema on the search path.

/** A database error with Postgres's SQLSTATE, as `pg` and PGlite raise them. */
const failure = (code: string) => Object.assign(new Error(`SQLSTATE ${code}`), { code });

/** A wait before a new try that waits for nothing and records how many tries had failed. */
function recordingWait() {
  const waits: number[] = [];
  const wait: WaitBeforeRetry = async (failedTries) => void waits.push(failedTries);
  return { wait, waits };
}

/**
 * A pool of sessions that record each statement and fail those `fail` returns an error for;
 * `released` records what each borrowed session was released with.
 */
function recordingPool(fail: (text: string) => Error | undefined = () => undefined) {
  const sent: string[] = [];
  const released: Array<Error | undefined> = [];
  const pool: PostgresPool = {
    async connect(): Promise<PostgresPoolClient> {
      return {
        async query(text) {
          sent.push(text);
          const error = fail(text);
          if (error) throw error;
          return { rows: [{ n: 1 }], rowCount: 1 };
        },
        release: (error) => void released.push(error),
      };
    },
  };
  return { pool, sent, released };
}

describe("createPostgresAuthDatabase", () => {
  let database: PgliteDatabase;

  beforeEach(async () => {
    database = await openPgliteDatabase();
    await database.asOwner(() =>
      migratePostgres(
        database.db,
        [{ schema: "control", migrations: postgresControlMigrations }],
        1,
        APP_ROLE,
      ),
    );
  });
  afterEach(() => database.close());

  it("reads and writes the control schema's tables by their bare names", async () => {
    const db = createPostgresAuthDatabase(singleSessionPool(database));
    await db
      .insertInto("auth_rate_limits")
      .values({ key_hash: "k", window_start: 1, count: 1, expires_at: 2 })
      .execute();
    const { rows } = await database.db.query("SELECT key_hash FROM control.auth_rate_limits");
    expect(rows).toEqual([{ key_hash: "k" }]);
    expect(await db.selectFrom("auth_rate_limits").select("count").execute()).toEqual([
      { count: 1 },
    ]);
  });

  it("reports the rows a write changed", async () => {
    const db = createPostgresAuthDatabase(singleSessionPool(database));
    const inserted =
      await sql`INSERT INTO auth_rate_limits VALUES ('a', 1, 1, 2), ('b', 1, 1, 2)`.execute(db);
    expect(inserted.numAffectedRows).toBe(2n);
  });

  it("sets the search path once per session, not before every statement", async () => {
    const { pool, sent } = recordingPool();
    const client = await pool.connect();
    const reused: PostgresPool = { connect: async () => client };
    const db = createPostgresAuthDatabase(reused);
    await sql`SELECT 1`.execute(db);
    await sql`SELECT 2`.execute(db);
    expect(sent).toEqual(["SET search_path TO control", "SELECT 1", "SELECT 2"]);
  });

  it.each([
    ["a serialization failure", "40001"],
    ["a deadlock", "40P01"],
  ])("runs a statement again after %s, waiting between tries", async (_, code) => {
    let failures = 2;
    const { pool, sent } = recordingPool((text) =>
      text === "SELECT 1" && failures-- > 0 ? failure(code) : undefined,
    );
    const { wait, waits } = recordingWait();
    const result = await sql<{ n: number }>`SELECT 1`.execute(
      createPostgresAuthDatabase(pool, wait),
    );
    expect(result.rows).toEqual([{ n: 1 }]);
    expect(sent.filter((text) => text === "SELECT 1")).toHaveLength(3);
    expect(waits).toEqual([1, 2]);
  });

  it("throws StoreBusyError, carrying nothing of the database's error, after the third failure", async () => {
    const { pool, sent, released } = recordingPool((text) =>
      text === "SELECT 1" ? failure("40001") : undefined,
    );
    const { wait } = recordingWait();
    const thrown = await sql`SELECT 1`
      .execute(createPostgresAuthDatabase(pool, wait))
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(StoreBusyError);
    expect(String((thrown as Error).message)).not.toContain("SQLSTATE");
    expect(sent.filter((text) => text === "SELECT 1")).toHaveLength(3);
    // A serialization failure leaves the session usable: it goes back to the pool.
    expect(released).toEqual([undefined, undefined, undefined]);
  });

  it("rethrows any other error at once, discarding a session that reported no SQLSTATE", async () => {
    const lost = new Error("Connection terminated unexpectedly");
    const { pool, released } = recordingPool((text) => (text === "SELECT 1" ? lost : undefined));
    const thrown = await sql`SELECT 1`
      .execute(createPostgresAuthDatabase(pool, recordingWait().wait))
      .catch((error: unknown) => error);
    expect(thrown).toBe(lost);
    expect(released).toEqual([lost]);

    // A socket's error code is no SQLSTATE: the session is discarded.
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    const dropped = recordingPool((text) => (text === "SELECT 1" ? reset : undefined));
    await sql`SELECT 1`
      .execute(createPostgresAuthDatabase(dropped.pool, recordingWait().wait))
      .catch(() => undefined);
    expect(dropped.released).toEqual([reset]);

    const unique = failure("23505");
    const refused = recordingPool((text) => (text === "SELECT 1" ? unique : undefined));
    const answered = await sql`SELECT 1`
      .execute(createPostgresAuthDatabase(refused.pool, recordingWait().wait))
      .catch((error: unknown) => error);
    expect(answered).toBe(unique);
    expect(refused.released).toEqual([undefined]);
  });

  it("refuses a transaction: every statement runs on its own", async () => {
    const db = createPostgresAuthDatabase(recordingPool().pool);
    await expect(db.transaction().execute(async () => undefined)).rejects.toThrow(/transaction/);
  });
});
