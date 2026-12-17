// SPDX-License-Identifier: AGPL-3.0-only
import { refusalOf } from "../../project/project-client";
import { SESSION_ENDED } from "../../workspaces/reread";
import { busyChangeRefusal } from "../../workspaces/workspaces-client";

// What the workflow writes say when the API refuses them in a way the page does not show
// field by field. Saving needs the member role, so forbidden and not_found mean the user's
// access changed; the page reads the workspaces again after either (workspaces/reread.ts).
// The API's own messages are not shown: they can quote the author's step IDs (cso S4).

/** Why a save failed, other than its issues or a conflict. */
export function saveRefusal(error: unknown): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const refusal = refusalOf(error);
  switch (refusal?.code) {
    case "forbidden":
      return "Not saved: your role in this workspace may have changed. The dashboard is reading your workspaces again.";
    case "not_found":
      return "Not saved: you may no longer be in this workspace. The dashboard is reading your workspaces again.";
    case "unauthorized":
      return SESSION_ENDED;
    // No answer: the save may have been written.
    case undefined:
      return "The edits may not have been saved: the dashboard could not reach the server. Try again: if they were saved, the server answers with the version as it is.";
    // The server failed, perhaps after it wrote (ADR 0050): not a refusal.
    case "internal_error":
      return "The server failed, so the dashboard could not tell whether they were saved. Your edits are still here. Try again: if they were saved, the server answers with the version as it is.";
    default:
      return "Not saved: the server refused the save. Your edits are still here; try again later.";
  }
}

/** Why an activation, or its preview, was refused; `retry` when starting again can help. */
export function activationRefusal(error: unknown): { message: string; retry: boolean } {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return { message: busy, retry: true };
  switch (refusalOf(error)?.code) {
    // No answer, or the server failed after it may have committed (ADR 0050): not a refusal.
    case undefined:
    case "internal_error":
      // It may have gone live. Trying again confirms the same preview, which
      // the API answers with its first result, or reads the workflow first.
      return {
        message:
          "The dashboard could not tell whether the version went live. Try again: it cannot make it live twice.",
        retry: true,
      };
    case "sender_not_verified":
      return {
        message:
          "Not made live: a send step's sender domain is not a verified sending domain of this workspace. Verify it on Sending domains, or change the sender in a new version, then try again.",
        retry: false,
      };
    case "no_approvers":
      return {
        message:
          "Not made live: this workspace requires approval, but has no one who can approve. Nothing was requested.",
        retry: false,
      };
    case "rate_limited":
      return {
        message:
          "Not made live: this project has used its previews or approval links for now. Try again later.",
        retry: false,
      };
    case "approval_delivery_failed":
      return {
        message:
          "The approval was requested, but its link could not be mailed to every approver. Try again to see a new preview; confirming it mails new links.",
        retry: true,
      };
    case "confirmation_invalid":
      return {
        message:
          "The preview expired or changed, so nothing was made live. Try again to see the current preview.",
        retry: true,
      };
    case "forbidden":
      return {
        message:
          "Not made live: only admins can make a version live, and you may no longer be an admin of this workspace. The dashboard is reading your workspaces again.",
        retry: false,
      };
    case "not_found":
      return {
        message:
          "Not made live: this workflow is no longer in the project, or you are no longer in this workspace. The dashboard is reading your workspaces again.",
        retry: false,
      };
    case "unauthorized":
      return { message: SESSION_ENDED, retry: false };
    default:
      return {
        message: "Not made live: the server refused it. Try again later.",
        retry: true,
      };
  }
}

/**
 * Why a change of the workflow's tracking failed, and whether it may have been made anyway
 * (`unknown`), in which case the section reads the tracking again. Only an admin may change
 * it, so forbidden means the user may no longer be one; not_found, since no action deletes a
 * workflow, that the user is no longer in the workspace. Any other refusal changed nothing. As saveRefusal does,
 * only no answer or internal_error (ADR 0050) leave the outcome unknown; the project's tracking
 * page (pages/tracking/refusals.ts) still reads again after any refusal.
 */
export function trackingChangeRefusal(error: unknown): { message: string; unknown: boolean } {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return { message: busy, unknown: false };
  switch (refusalOf(error)?.code) {
    case "forbidden":
      return {
        message:
          "Nothing was changed: only admins can change tracking, and you may no longer be an admin of this workspace.",
        unknown: false,
      };
    case "not_found":
      return {
        message: "Nothing was changed: you may no longer be in this workspace.",
        unknown: false,
      };
    case "unauthorized":
      return { message: SESSION_ENDED, unknown: false };
    // No answer, or the server failed, perhaps after it wrote (ADR 0050).
    case undefined:
    case "internal_error":
      return {
        // The re-read that follows shows the outcome: the switches, or an alert if it fails.
        message: "The change may not have been saved.",
        unknown: true,
      };
    default:
      return {
        message: "Nothing was changed: the server refused the change. Try again later.",
        unknown: false,
      };
  }
}
