// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";
import pg from "pg";
import { postgresClientConfig, type TransactionIsolation } from "./connection";
import { PURGE_STATEMENT_TIMEOUT_MS, STATEMENT_TIMEOUT_MS } from "./timeouts";

/**
 * How long the client waits for the server's answer to one statement before it gives up on the
 * session: a little past the project executor's statement timeout, so on its sessions it fires
 * only where the server never answers, such as a COMMIT on a connection lost without a reset. It
 * does not cancel the statement on the server: the pool's borrower discards the session, and the
 * server ends the statement, and a project's lock, once it sees the session gone. The control
 * plane sets no statement timeout of its own yet, so there this bounds the client's wait alone.
 */
export const QUERY_TIMEOUT_MS = STATEMENT_TIMEOUT_MS + 5_000;
/** A purge's: a little past the purge's statement timeout. */
export const PURGE_QUERY_TIMEOUT_MS = PURGE_STATEMENT_TIMEOUT_MS + 5_000;
/** How long a borrower waits for a session of a full pool before its work fails. */
export const POOL_CONNECT_TIMEOUT_MS = 5_000;

export interface PostgresPoolOptions {
  /** How many sessions the pool opens at most. */
  max: number;
  /** `QUERY_TIMEOUT_MS` when unset. */
  queryTimeoutMs?: number;
}

/**
 * A process's pool on the database `url` (held in the setting `setting`), whose sessions default
 * to `isolation` (ADR 0079, decision 15): each statement bounded on the client by
 * `queryTimeoutMs`, each wait for a session by `POOL_CONNECT_TIMEOUT_MS`, and a dead peer found by
 * TCP keepalive. A session lost while idle in the pool is logged, never left an unhandled error.
 */
export function createPostgresPool(
  setting: string,
  url: string,
  isolation: TransactionIsolation,
  options: PostgresPoolOptions,
): pg.Pool {
  const pool = new pg.Pool({
    ...postgresClientConfig(setting, url, isolation),
    max: options.max,
    connectionTimeoutMillis: POOL_CONNECT_TIMEOUT_MS,
    query_timeout: options.queryTimeoutMs ?? QUERY_TIMEOUT_MS,
    keepAlive: true,
  });
  pool.on("error", (error) => logError("an idle database session was lost", error));
  return pool;
}
