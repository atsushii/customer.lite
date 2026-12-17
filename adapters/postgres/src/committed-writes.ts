// SPDX-License-Identifier: AGPL-3.0-only
import { AsyncLocalStorage } from "node:async_hooks";
import { StoreBusyError } from "@customer-lite/core";

// A busy store's 503 says the call wrote nothing (ADR 0079, decision 15, amended 2026-12-11). On
// Postgres each step of a call is a transaction of its own, so a step may commit before a later
// one stays busy: that call's outcome is unknown, and it must not answer 503.
// A write here is conservative: every committed transaction, one that changed no row or only read
// included, a COMMIT cut off with its outcome unknown, and an auth statement other than a read.

/** Whether the call being served has committed a write. */
interface CallWrites {
  committed: boolean;
}

const calls = new AsyncLocalStorage<CallWrites>();

/**
 * A store that stayed busy after the same call had committed a write: the call's outcome is
 * unknown, so surfaces answer it as an internal error, never as a busy store's 503. It is not a
 * `StoreBusyError` and does not carry one, so nothing answers it as one.
 */
export class StoreBusyAfterWriteError extends Error {
  override readonly name = "StoreBusyAfterWriteError";
  constructor() {
    super("the store stayed busy after this call had committed a write: its outcome is unknown");
  }
}

/**
 * Serves one call, such as one HTTP request, noting each write its stores commit: within it, a
 * store that stays busy after a committed write throws `StoreBusyAfterWriteError`, not
 * `StoreBusyError`. Work the call starts past its answer shares the note, which only turns its
 * own busy store into the same error.
 */
export function servingOneCall<T>(serve: () => T): T {
  return calls.run({ committed: false }, serve);
}

/** Notes that a write of the call being served committed; outside a call, does nothing. */
export function noteCommittedWrite(): void {
  const call = calls.getStore();
  if (call !== undefined) call.committed = true;
}

/**
 * The error of a store that stayed busy: `StoreBusyError`, which surfaces answer with 503, unless
 * the call being served has committed a write.
 */
export function storeBusy(): Error {
  return calls.getStore()?.committed ? new StoreBusyAfterWriteError() : new StoreBusyError();
}
