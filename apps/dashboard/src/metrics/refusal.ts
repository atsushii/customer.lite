// SPDX-License-Identifier: AGPL-3.0-only
import { readRefusal } from "../project/refusals";
import type { WorkspacesErrorCode } from "../workspaces/workspaces-client";

/**
 * Why sending figures could not be read. A browser can know a zone the server does not, which the
 * server refuses as it would any input it cannot take: the words say what to change.
 */
export function figuresRefusal(code: WorkspacesErrorCode | null, fix: string): string {
  return code === "validation_error"
    ? `The server refused the period or the time zone. ${fix}`
    : readRefusal(code);
}
