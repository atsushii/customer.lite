// SPDX-License-Identifier: AGPL-3.0-only
import { SESSION_ENDED } from "../../workspaces/reread";
import {
  busyChangeRefusal,
  refusalReason,
  SERVER_BUSY,
  workspacesErrorCode,
  type WorkspacesErrorCode,
} from "../../workspaces/workspaces-client";

// What the Members page says when the API refuses a change (ADR 0041, ADR 0070). Some codes
// have more than one cause the page cannot tell apart, so the message names each.
// After a refusal that may mean the user's own access changed, the page reads it
// again (workspaces/reread.ts); a banner says so if that read fails, so these
// messages do not claim what the page shows.

const UNEXPECTED = "That did not work. Try again.";

const CHANGE_REFUSED = {
  not_found:
    "Nothing changed. Either they are no longer a member, or you are no longer in this workspace.",
  conflict:
    "A workspace always keeps an admin, and an installation admin stays one. Make someone else an admin first; only the operator can change an installation admin.",
  // Also for an admin the sign-in list does not name, who may change only their own membership.
  forbidden:
    "Nothing changed. Either you are no longer an admin of this workspace, or sign-in here is limited to a list of addresses that does not name yours, and an admin not on that list can change only their own membership.",
  unauthorized: SESSION_ENDED,
} as const;

const REVOKE_REFUSED = {
  not_found:
    "Nothing changed. Either the invitation is no longer pending, or you are no longer in this workspace.",
  forbidden: "Nothing changed: you are no longer an admin of this workspace.",
  unauthorized: SESSION_ENDED,
} as const;

function lookUp<T extends Record<string, string>>(messages: T, error: unknown): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const code = workspacesErrorCode(error);
  return code !== null && code in messages ? messages[code as keyof T]! : UNEXPECTED;
}

/** Why a list of the workspace could not be read, from the refusal's code; `otherwise` for the rest. */
export function listFailure(code: WorkspacesErrorCode | null, otherwise: string): string {
  switch (code) {
    case "not_found":
      return "You may no longer be in this workspace. The dashboard is reading your workspaces again.";
    case "temporarily_unavailable":
      return SERVER_BUSY;
    default:
      return otherwise;
  }
}

/** For a role change or a removal. */
export function changeRefusal(error: unknown): string {
  return lookUp(CHANGE_REFUSED, error);
}

/** For revoking an invitation. */
export function revokeRefusal(error: unknown): string {
  return lookUp(REVOKE_REFUSED, error);
}

/**
 * Whether an invitation may have been issued although the call was not answered with it: its
 * mail failed (it is saved, ADR 0070); the server was busy after the invitation was saved, on a
 * read before the mail; or no answer the page explains came back, which includes no answer at
 * all. The page then reads the pending invitations again.
 */
export function mayHaveIssued(error: unknown): boolean {
  const code = workspacesErrorCode(error);
  return (
    code === "invitation_delivery_failed" || code === "temporarily_unavailable" || code === null
  );
}

/**
 * What the page says when inviting `email` was refused: from the invite form, or by Resend. A
 * rate limit gives the API's reason, since only the API knows which of its three limits it was.
 */
export function inviteRefusal(error: unknown, email: string): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  switch (workspacesErrorCode(error)) {
    case "conflict":
      return "No invitation was sent: that address is already a member of this workspace.";
    case "rate_limited":
      return `No invitation was sent. ${refusalReason(error) ?? "Too many invitations were sent in the last 24 hours. Try again later."}`;
    case "invitation_delivery_failed":
      // The API says whether the mail failed or its outcome is unknown, when it may still
      // arrive; Resend replaces the link, so the page does not urge it either way.
      return `Invitation to ${email}: ${refusalReason(error) ?? "it is listed under Pending invitations, but its email may not have been sent. If it does not arrive, use Resend, which replaces its link."}`;
    case "forbidden":
      return "No invitation was sent. Either you are no longer an admin of this workspace, or sign-in here is limited to a list of addresses and yours is not on the sign-in list, which inviting needs.";
    case "not_found":
      return "No invitation was sent: you are no longer in this workspace.";
    case "validation_error":
      return "Enter the address to invite, such as name@example.com.";
    case "unauthorized":
      return SESSION_ENDED;
    default:
      return "That did not work, and an invitation may have been sent. Check Pending invitations, then try again.";
  }
}

export function isNotFound(error: unknown): boolean {
  return workspacesErrorCode(error) === "not_found";
}
