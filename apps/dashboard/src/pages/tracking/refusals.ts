// SPDX-License-Identifier: AGPL-3.0-only
import { SESSION_ENDED } from "../../workspaces/reread";
import { busyChangeRefusal, workspacesErrorCode } from "../../workspaces/workspaces-client";

// What the Tracking page says when a change is refused (ADR 0041). Only an admin may change
// tracking, so forbidden means the user may no longer be one, and not_found that they may no
// longer be in the workspace; the page reads the workspaces again after either
// (workspaces/reread.ts). Any other failure may or may not have changed the settings, so the
// page reads them again.

const CHANGE_REFUSED = {
  forbidden:
    "Nothing was changed: only admins can change tracking, and you may no longer be an admin of this workspace.",
  not_found: "Nothing was changed: you may no longer be in this workspace.",
  unauthorized: SESSION_ENDED,
  unexpected:
    "The change may not have been saved. The page is reading the settings again to show what the server has.",
} as const;

export function changeRefusal(error: unknown): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const code = workspacesErrorCode(error);
  return code === "forbidden" || code === "not_found" || code === "unauthorized"
    ? CHANGE_REFUSED[code]
    : CHANGE_REFUSED.unexpected;
}
