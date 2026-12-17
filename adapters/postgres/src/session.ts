// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One database session: a `pg` client, or PGlite in tests. Never a pool:
 * transactions and session locks need every statement on the same connection.
 * `rowCount` is how many rows a write changed, as `pg` reports it.
 */
export interface PostgresSession {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

/** A session borrowed from a pool (a `pg.PoolClient`); `release` returns it, and with an error discards it. */
export interface PostgresPoolClient extends PostgresSession {
  release(error?: Error): void;
  /**
   * `pg`'s report of a session lost while no statement runs, such as one Postgres ended at its
   * idle-in-transaction timeout. A pool listens only to the sessions it holds, so the borrower
   * must, or the event goes unhandled. PGlite has no connection to lose.
   */
  on?(event: "error", listener: (error: Error) => void): unknown;
  removeListener?(event: "error", listener: (error: Error) => void): unknown;
}

/** Where the project executor borrows one session per transaction: a `pg.Pool`. */
export interface PostgresPool {
  connect(): Promise<PostgresPoolClient>;
}
