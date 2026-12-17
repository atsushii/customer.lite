// SPDX-License-Identifier: AGPL-3.0-only
import { noteCommittedWrite } from "./committed-writes";
import type { TransactionIsolation } from "./connection";
import type { PostgresPool, PostgresPoolClient, PostgresSession } from "./session";

/** A SQLSTATE: five digits or upper-case letters. Node's socket errors (`ECONNRESET`) are not. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * SQLSTATEs after which the server has closed the session, whatever language its severity is
 * reported in: a connection exception (class 08), an administrator's or a crash's shutdown, a
 * dropped database, and the idle-session and transaction timeouts.
 */
const SESSION_ENDED = /^(08...|57P0[1-5]|25P0[34])$/;

/**
 * Whether the server reported `error` and kept the session: it carries a SQLSTATE that does not
 * end the session, and its severity is not one after which the server closes the session.
 */
function serverKeptSession(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return (
    SQLSTATE.test(String(code)) &&
    !SESSION_ENDED.test(String(code)) &&
    severity !== "FATAL" &&
    severity !== "PANIC"
  );
}

const asError = (error: unknown) =>
  error instanceof Error ? error : new Error("a database statement failed");

/** A schema's name, written into the statement that puts a session on it. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The search path each session was put on, at session level, by `withPooledSession`. */
const searchPaths = new WeakMap<PostgresPoolClient, string>();

export interface PooledSessionOptions {
  /**
   * The search path the session keeps between loans: set once, the first time the session is lent
   * with it, rather than in each transaction. Only for a pool whose every borrower reads that path.
   */
  searchPath?: string;
}

/**
 * Lends `work` one session of `pool`, then returns it to the pool. The session is discarded rather
 * than lent again when its state is unknown: when Postgres ended it while it was lent (`pg`'s
 * `error` event, listened to here so it never goes unhandled), or when a statement on it failed
 * with an error the server did not report, such as a lost connection or the client's query
 * timeout. An error the server reported, or one `work` threw itself, leaves it usable.
 */
export async function withPooledSession<T>(
  pool: PostgresPool,
  work: (session: PostgresSession) => Promise<T>,
  { searchPath }: PooledSessionOptions = {},
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  const lost = (error: Error) => {
    broken ??= error;
  };
  client.on?.("error", lost);
  const session: PostgresSession = {
    async query(text, params) {
      try {
        return await client.query(text, params);
      } catch (error) {
        if (!serverKeptSession(error)) broken ??= asError(error);
        throw error;
      }
    },
  };
  try {
    if (searchPath !== undefined && searchPaths.get(client) !== searchPath) {
      if (!SCHEMA_NAME.test(searchPath)) throw new Error("a search path is not a schema's name");
      await session.query(`SET search_path TO ${searchPath}`);
      searchPaths.set(client, searchPath);
    }
    return await work(session);
  } finally {
    client.removeListener?.("error", lost);
    client.release(broken);
  }
}

/** Settings a transaction sets for itself alone: `set_config(name, value, true)`, values bound. */
export type LocalSettings = Readonly<Record<string, string>>;

/** A setting's name, written into the statement: a plain, possibly qualified, identifier. */
const SETTING_NAME = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

const BEGIN: Record<TransactionIsolation, string> = {
  serializable: "BEGIN ISOLATION LEVEL SERIALIZABLE",
  "read committed": "BEGIN ISOLATION LEVEL READ COMMITTED",
};

/**
 * Runs `work` in one transaction on `session` at `isolation`, with `settings` set for that
 * transaction alone, all in one statement. A failed transaction is rolled back and its first error
 * rethrown; a rollback that fails too, as on a lost connection, is left to the session's lender. A
 * committed one is noted as a write of the call being served, whether or not it changed a row, and
 * so is one whose COMMIT was cut off with its outcome unknown.
 */
export async function inTransaction<T>(
  session: PostgresSession,
  isolation: TransactionIsolation,
  settings: LocalSettings,
  work: (tx: PostgresSession) => Promise<T>,
): Promise<T> {
  const names = Object.keys(settings);
  const refused = names.find((name) => !SETTING_NAME.test(name));
  if (refused !== undefined) throw new Error("a transaction's setting name is not an identifier");
  await session.query(BEGIN[isolation]);
  try {
    if (names.length > 0) {
      await session.query(
        `SELECT ${names.map((name, i) => `set_config('${name}', $${i + 1}, true)`).join(", ")}`,
        names.map((name) => settings[name]),
      );
    }
    const result = await work(session);
    try {
      await session.query("COMMIT");
    } catch (error) {
      // Only a COMMIT the server reported failing surely wrote nothing; one cut off, such as on a
      // lost connection, may have committed.
      if (!serverKeptSession(error)) noteCommittedWrite();
      throw error;
    }
    noteCommittedWrite();
    return result;
  } catch (error) {
    await session.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
