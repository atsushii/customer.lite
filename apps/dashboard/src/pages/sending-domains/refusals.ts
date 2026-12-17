// SPDX-License-Identifier: AGPL-3.0-only
import { refusalOf, wasAnswered } from "../../project/project-client";
import { SESSION_ENDED } from "../../workspaces/reread";
import { SERVER_BUSY_UNCHANGED } from "../../workspaces/workspaces-client";

// What the Sending domains pages say when a write is refused or unanswered. The API's message
// says what is wrong in its own words, which the user's AI reads too, so the page quotes it, with
// its code, except where the dashboard has more to say: about the user's own access, and an
// installation that sets domains up by hand.

/** What a member reads where an admin has the writes. */
export const ADMINS_ONLY = "Only admins can add, check, or remove a sending domain.";

export type DomainWrite = "add" | "check" | "remove";

const DONE: Record<DomainWrite, string> = { add: "added", check: "checked", remove: "removed" };
const ASK: Record<DomainWrite, string> = {
  add: "add yours",
  check: "check it",
  remove: "remove it",
};
const UNANSWERED: Record<DomainWrite, string> = {
  add: "The domain may not have been added: no answer came from the server, or it failed. Try again; adding a domain the workspace has already changes nothing.",
  check:
    "The check may not have been asked for: no answer came from the server, or it failed. Try again.",
  remove:
    "The domain may not have been removed: no answer came from the server, or it failed. The page reads it again.",
};

export interface WriteRefusal {
  /** What the page says. */
  text: string;
  /** The API's code, shown in mono beside it, or null when the server did not answer. */
  code: string | null;
  /** Whether the installation sets domains up by hand, so the page names its contact. */
  byHand: boolean;
}

/** Why a write of `kind` did not happen, or may not have, from what the API answered. */
export function writeRefusal(kind: DomainWrite, error: unknown): WriteRefusal {
  // A server error may have made the change: it is an unknown outcome, as no answer is.
  const refusal = wasAnswered(error) ? refusalOf(error)! : null;
  if (refusal === null) return { text: UNANSWERED[kind], code: null, byHand: false };
  const not = `Not ${DONE[kind]}`;
  const of = (text: string) => ({ text, code: refusal.code, byHand: false });
  switch (refusal.code) {
    case "unauthorized":
      return of(SESSION_ENDED);
    case "temporarily_unavailable":
      return of(SERVER_BUSY_UNCHANGED);
    case "forbidden":
      return of(
        `${not}: only admins can add, check, or remove a sending domain, and you may no longer be an admin of this workspace.`,
      );
    case "provisioning_unavailable":
      return {
        text: `${not}: this installation sets up sending domains by hand. Ask its operator to ${ASK[kind]}.`,
        code: refusal.code,
        byHand: true,
      };
    default:
      return of(`${not}: ${sentence(refusal.message)}.`);
  }
}

/** The API's message as the end of a sentence of the page's: without its own full stop. */
export function sentence(message: string): string {
  return message.replace(/\.$/, "");
}

/**
 * Rewrites a shown refusal's text as `reread` rewrites a message: "Your session has ended" becomes
 * "still signed in" once the session is found to be.
 */
export function rewriteText(
  setRefusal: (update: (shown: WriteRefusal | null) => WriteRefusal | null) => void,
) {
  return (update: (shown: string | null) => string | null) =>
    setRefusal((shown) => (shown === null ? null : { ...shown, text: update(shown.text) ?? "" }));
}
