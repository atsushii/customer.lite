// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef } from "react";
import { useSession } from "../auth/session";
import { useWorkspaces } from "./current-workspace";
import { workspacesErrorCode } from "./workspaces-client";

// Every workspace action answers not_found when the caller is not a member of the
// workspace, forbidden when they lack the role, and unauthorized when the session
// ended. So a refusal may mean the user's own access changed since the page loaded.

/** What to read again after a refusal: the session, the workspaces, or nothing. */
export function rereadAfter(error: unknown): "session" | "workspaces" | null {
  switch (workspacesErrorCode(error)) {
    case "unauthorized":
      return "session";
    case "forbidden":
    case "not_found":
      return "workspaces";
    default:
      return null;
  }
}

/** What a page says when the API answered unauthorized. */
export const SESSION_ENDED = "Your session has ended. Sign in again.";
/** What it says instead once the session check finds the user still signed in. */
export const STILL_SIGNED_IN = "That was refused, but you are still signed in. Try again.";

type SetMessage = (update: (shown: string | null) => string | null) => void;

/**
 * Reads again what a refusal may have changed. The workspaces are read again, so the
 * page shows where the user is and their role. The session is checked again in the
 * background (the session provider keeps that from looping); the page stays, and
 * sign-in follows only if the session ended. If it is still valid, `setMessage`
 * replaces SESSION_ENDED, when the page still shows it, with STILL_SIGNED_IN.
 * The callback keeps its identity across renders.
 */
export function useRereadAfterRefusal(): (error: unknown, setMessage?: SetMessage) => void {
  const { recheck } = useSession();
  const { reload } = useWorkspaces();
  const latest = useRef({ recheck, reload });
  useEffect(() => {
    latest.current = { recheck, reload };
  });

  return useCallback((error: unknown, setMessage?: SetMessage) => {
    const what = rereadAfter(error);
    if (what === "workspaces") latest.current.reload();
    if (what === "session") {
      void latest.current.recheck().then((signedIn) => {
        if (signedIn) setMessage?.((shown) => (shown === SESSION_ENDED ? STILL_SIGNED_IN : shown));
      });
    }
  }, []);
}
