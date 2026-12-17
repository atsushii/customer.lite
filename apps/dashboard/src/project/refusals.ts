// SPDX-License-Identifier: AGPL-3.0-only
import { SERVER_BUSY, type WorkspacesErrorCode } from "../workspaces/workspaces-client";

// What a page that reads the project says when a read is refused (ADR 0041). A session's project
// read answers not_found when the project is no longer in the user's workspaces, and
// forbidden when their role is too low; the read reads the workspaces again after
// either (project/project-read.ts).

/** Why a project read failed, from the refusal's code. */
export function readRefusal(code: WorkspacesErrorCode | null): string {
  switch (code) {
    case "not_found":
      return "You may no longer be in this workspace. The dashboard is reading your workspaces again.";
    case "forbidden":
      return "Your role in this workspace may have changed. The dashboard is reading your workspaces again.";
    case "unauthorized":
      // The session is checked again in the background: sign-in opens if it has ended.
      return "The request was refused. Try again; if your session has ended, sign-in opens.";
    case "temporarily_unavailable":
      return SERVER_BUSY;
    default:
      return "The dashboard could not reach the server.";
  }
}
