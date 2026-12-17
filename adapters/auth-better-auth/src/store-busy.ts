// SPDX-License-Identifier: AGPL-3.0-only
import { StoreBusyError } from "@customer-lite/core";

/**
 * The busy store (`StoreBusyError`, ADR 0079, decision 15) behind `error`: the error itself, or
 * the cause Better Auth keeps when it turns a database's error into its own 500 refusal, as its
 * session read does. Null for any other error.
 */
export function storeBusyBehind(error: unknown): StoreBusyError | null {
  if (error instanceof StoreBusyError) return error;
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof StoreBusyError ? cause : null;
}
