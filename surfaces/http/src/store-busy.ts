// SPDX-License-Identifier: AGPL-3.0-only
import { logError, temporarilyUnavailableBody, type StoreBusyError } from "@customer-lite/core";
import type { Context } from "hono";

/**
 * A busy store's answer (ADR 0079, decision 15): `temporarily_unavailable` with 503 and
 * `Retry-After`, logged by the error's name only; the database's error, which it does not carry,
 * is never shown.
 */
export function storeBusyResponse(c: Context, error: StoreBusyError) {
  logError(`answered temporarily_unavailable: ${error.name}`);
  return c.json(temporarilyUnavailableBody, 503, {
    "retry-after": String(error.retryAfterSeconds),
  });
}
