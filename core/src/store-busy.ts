// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A store's read or write that ran out of its tries because concurrent writes kept conflicting
 * with it (ADR 0079, decision 15): nothing of it was written, and the same call may succeed when
 * tried again. Surfaces answer it `temporarily_unavailable` with 503 and `Retry-After`. It carries
 * nothing of the database's error, so neither an answer nor a log can show it.
 */
export class StoreBusyError extends Error {
  override readonly name = "StoreBusyError";
  /** How long a caller waits before trying again. */
  readonly retryAfterSeconds = 1;
  constructor() {
    super("the store is busy: concurrent writes conflicted with each try");
  }
}
