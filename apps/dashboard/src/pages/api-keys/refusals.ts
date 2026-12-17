// SPDX-License-Identifier: AGPL-3.0-only
import { SESSION_ENDED } from "../../workspaces/reread";
import {
  busyChangeRefusal,
  SERVER_BUSY,
  workspacesErrorCode,
  type ApiKey,
  type WorkspacesErrorCode,
} from "../../workspaces/workspaces-client";

// What the API keys page says when the API refuses (ADR 0041). Every project and
// key action needs an admin, so forbidden means the user may no longer be one, and
// not_found that they may no longer be in the workspace; the page reads the
// workspaces again after either (workspaces/reread.ts).

const PROJECT_REFUSED = {
  forbidden:
    "Nothing was created: only admins can create the project, and you may no longer be an admin of this workspace.",
  not_found: "Nothing was created: you may no longer be in this workspace.",
  unauthorized: SESSION_ENDED,
  unexpected:
    "The project may not have been created. Try again: a retry does not create a second one.",
} as const;

const CREATE_REFUSED = {
  forbidden:
    "No key was created: only admins can create API keys, and you may no longer be an admin of this workspace.",
  not_found:
    "No key was created: this project is no longer in your workspaces, or you are no longer in this workspace.",
  unauthorized: SESSION_ENDED,
  unexpected: "The key may not have been created. Try again: a retry does not create a second key.",
} as const;

/** ADR 0076: keys work only while the organization has a paid subscription. */
export const KEY_NEEDS_SUBSCRIPTION =
  "No key was created: API keys work only while this workspace's organization has a paid subscription. An admin of the organization subscribes under Billing, then you can create one.";

/** What the New API key form says under Name when the API refuses the name. */
export const NAME_REFUSED =
  "No key was created: a name has up to 100 characters, with no tabs, line breaks, invisible characters, or key or secret (cl_…). Change it, or leave it empty.";

const REVOKE_REFUSED = {
  forbidden: "Nothing was revoked: you may no longer be an admin of this workspace.",
  not_found:
    "Nothing was revoked. Either the key is no longer in this project, or you are no longer in this workspace.",
  unauthorized: SESSION_ENDED,
  unexpected: "The key may not have been revoked. Try again.",
} as const;

type Messages = Record<"forbidden" | "not_found" | "unauthorized" | "unexpected", string>;

function lookUp(messages: Messages, error: unknown): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const code = workspacesErrorCode(error);
  return code === "forbidden" || code === "not_found" || code === "unauthorized"
    ? messages[code]
    : messages.unexpected;
}

/** Why the project or its keys could not be read, from the refusal's code. */
export function listRefusal(code: WorkspacesErrorCode | null): string {
  switch (code) {
    case "not_found":
      return "You may no longer be in this workspace. The dashboard is reading your workspaces again.";
    case "forbidden":
      return "You may no longer be an admin of this workspace. The dashboard is reading your workspaces again.";
    case "unauthorized":
      // The session is checked again in the background: sign-in opens if it has ended.
      return "The request was refused. Try again; if your session has ended, sign-in opens.";
    case "temporarily_unavailable":
      return SERVER_BUSY;
    default:
      return "The dashboard could not reach the server.";
  }
}

export function createProjectRefusal(error: unknown): string {
  return lookUp(PROJECT_REFUSED, error);
}

export function createKeyRefusal(error: unknown): string {
  if (workspacesErrorCode(error) === "subscription_required") return KEY_NEEDS_SUBSCRIPTION;
  return lookUp(CREATE_REFUSED, error);
}

export function revokeRefusal(error: unknown): string {
  return lookUp(REVOKE_REFUSED, error);
}

/**
 * The key an earlier try created when a retried create answers conflict: an earlier try
 * with the same idempotency key created a key whose secret was lost with its answer. The
 * API's message names that key's ID, which finds it among `keys`; core/test/api-keys.test.ts
 * pins that it does. Undefined when the message names no listed key.
 */
export function earlierKey(error: unknown, keys: readonly ApiKey[]): ApiKey | undefined {
  const words = (error instanceof Error ? error.message : "").split(/[^\w-]+/);
  return keys.find((key) => words.includes(key.id));
}

/** What follows the earlier key's name in the conflict message. */
export const EARLIER_KEY_REFUSED =
  "but a key's secret is shown only once. If you did not store it, revoke it and create another.";

export function isRefusal(
  error: unknown,
  code: "conflict" | "not_found" | "validation_error",
): boolean {
  return workspacesErrorCode(error) === code;
}
