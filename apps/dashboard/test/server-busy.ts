// SPDX-License-Identifier: AGPL-3.0-only
import { ApiError } from "@customer-lite/api-client";

/** What the API answers when its store stayed busy (ADR 0079): 503, with nothing written. */
export function serverBusy(): ApiError {
  return new ApiError(503, {
    error: { code: "temporarily_unavailable", message: "the service is busy; try again shortly" },
  });
}

/** What a page says of it. */
export const SERVER_BUSY_TEXT = "The server is busy. Try again in a moment.";

/** What a page says of a change the busy server did not make. */
export const SERVER_BUSY_UNCHANGED_TEXT =
  "Nothing was changed: the server is busy. Try again in a moment.";
