// SPDX-License-Identifier: AGPL-3.0-only
import { storeBusy } from "./committed-writes";
import { inTransaction } from "./pooled-session";
import type { PostgresSession } from "./session";

/** How many times a control-plane write is tried (ADR 0079, decision 15). */
const ATTEMPTS = 3;

/** Postgres's SQLSTATEs for a transaction that may succeed when run again. */
const RETRIED = new Set([
  "40001", // serialization_failure
  "40P01", // deadlock_detected
]);

const retried = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  RETRIED.has(String((error as { code?: unknown }).code));

/** Waits before a new try, after `failedTries` tries have failed. */
export type WaitBeforeRetry = (failedTries: number) => Promise<void>;

/** The longest wait after the first failed try; it doubles after each. */
const FIRST_WAIT_MS = 50;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A random wait of up to 50 ms after the first failed try and up to 100 ms after the second
 * ("full jitter"), so the transactions that failed each other do not meet again at once.
 */
export function jitteredWait(
  random: () => number = Math.random,
  wait: (ms: number) => Promise<void> = sleep,
): WaitBeforeRetry {
  return (failedTries) => wait(random() * FIRST_WAIT_MS * 2 ** (failedTries - 1));
}

/**
 * Runs `attempt` until it does not fail to serialize: a serialization failure or a deadlock waits
 * (`waitBeforeRetry`) and runs it again, at most three times in all; the third failure throws
 * `StoreBusyError`, or `StoreBusyAfterWriteError` once the call being served has committed a write
 * (`servingOneCall`); neither carries anything of the database's error. Any other error is
 * rethrown at once. `attempt` must leave nothing behind when it fails, so running it again is
 * running it once.
 */
export async function retryingSerializationFailures<T>(
  attempt: () => Promise<T>,
  waitBeforeRetry: WaitBeforeRetry = jitteredWait(),
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!retried(error)) throw error;
      if (tries >= ATTEMPTS) throw storeBusy();
    }
    await waitBeforeRetry(tries);
  }
}

/**
 * Runs `work` in one `SERIALIZABLE` transaction on `db`, the Postgres form of one D1 batch of a
 * control-plane write (ADR 0079, decision 15). The conditional statements that rely on D1's single
 * writer (the last-admin rule, the workspace cap, the invitation limits, claims, and leases) keep
 * their meaning without a lock: Postgres fails one of two transactions that would interleave
 * otherwise. A failed transaction rolls back, and one that failed to serialize is run again by
 * `retryingSerializationFailures`. `work` must therefore do nothing but its statements on `tx`.
 */
export function inSerializableTransaction<T>(
  db: PostgresSession,
  work: (tx: PostgresSession) => Promise<T>,
  waitBeforeRetry: WaitBeforeRetry = jitteredWait(),
): Promise<T> {
  return retryingSerializationFailures(
    () => inTransaction(db, "serializable", {}, work),
    waitBeforeRetry,
  );
}
