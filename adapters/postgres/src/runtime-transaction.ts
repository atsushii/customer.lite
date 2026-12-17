// SPDX-License-Identifier: AGPL-3.0-only
import { inTransaction, withPooledSession } from "./pooled-session";
import type { PostgresPool, PostgresSession } from "./session";
import { STATEMENT_TIMEOUT_MS, transactionTimeouts } from "./timeouts";

/**
 * Runs `work` in one READ COMMITTED transaction on a session of `pool`, with the project
 * executor's timeouts: how the queues and the scheduler write `runtime` (ADR 0079, decisions 11,
 * 13, and 15).
 */
export function inRuntimeTransaction<T>(
  pool: PostgresPool,
  work: (session: PostgresSession) => Promise<T>,
): Promise<T> {
  return withPooledSession(pool, (session) =>
    inTransaction(session, "read committed", transactionTimeouts(STATEMENT_TIMEOUT_MS), work),
  );
}
