// SPDX-License-Identifier: AGPL-3.0-only

// The server-side limits of a runtime transaction, the project executor's and the queues' and the
// scheduler's (ADR 0079, decisions 10, 11, and 13), and the pool's client-side limits derive from them.

/** How long a transaction waits for a lock, the project's included, before it fails. */
export const LOCK_TIMEOUT_MS = 10_000;
/** How long one statement may run before it fails, so a stuck one cannot hold the project's lock. */
export const STATEMENT_TIMEOUT_MS = 30_000;
/** A purge's statement timeout: one `DELETE` may sweep a large project's table. */
export const PURGE_STATEMENT_TIMEOUT_MS = 600_000;
/**
 * How long a transaction may sit idle between statements before Postgres ends its session, so a
 * process that stalls mid-transaction cannot hold the project's lock indefinitely.
 */
export const IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;

/** The timeouts as a transaction's settings, with `statementTimeoutMs` as its statement timeout. */
export function transactionTimeouts(statementTimeoutMs: number) {
  return {
    lock_timeout: `${LOCK_TIMEOUT_MS}ms`,
    statement_timeout: `${statementTimeoutMs}ms`,
    idle_in_transaction_session_timeout: `${IDLE_IN_TRANSACTION_TIMEOUT_MS}ms`,
  };
}
