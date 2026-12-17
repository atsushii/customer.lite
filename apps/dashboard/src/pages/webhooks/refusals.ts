// SPDX-License-Identifier: AGPL-3.0-only
import type { ErrorCode } from "@customer-lite/api-client";
import { refusalOf, wasAnswered } from "../../project/project-client";
import { MAX_ENDPOINTS, TEST_INTERVAL_SECONDS } from "../../webhooks/limits";
import { SESSION_ENDED } from "../../workspaces/reread";
import { busyChangeRefusal } from "../../workspaces/workspaces-client";

// What the Webhooks page says when a write is refused (ADR 0059). Every webhookEndpoints action
// needs an admin, so forbidden means the user may no longer be one, and not_found that the
// endpoint or the user's membership is gone; the page reads the workspaces again after either
// (workspaces/reread.ts). A failure with no answer may or may not have made the change.

const NOT_ADMIN =
  "only admins can manage webhook endpoints, and you may no longer be an admin of this workspace.";
const UNAVAILABLE =
  "this installation cannot keep webhook signing secrets: its operator has not set the key that encrypts them.";

// Keyed by the API's codes, so a misspelt one fails to compile.
type Messages = Partial<Record<ErrorCode, string>> & { unexpected: string };

const CREATE: Messages = {
  forbidden: `Nothing was created: ${NOT_ADMIN}`,
  not_found: "Nothing was created: you may no longer be in this workspace.",
  validation_error: "Nothing was created: check the fields marked below.",
  endpoint_limit_reached: `Nothing was created: a project has at most ${MAX_ENDPOINTS} endpoints. Delete one to add another.`,
  webhooks_unavailable: `Nothing was created: ${UNAVAILABLE}`,
  conflict:
    "An earlier try already created this endpoint, and its secret was shown only then. The page is reading the endpoints again to list it: rotate its secret to get one you can store.",
  unauthorized: SESSION_ENDED,
  unexpected:
    "The endpoint may not have been created. Try again without changing the fields: that retry does not create a second one.",
};

const UPDATE: Messages = {
  forbidden: `Nothing was saved: ${NOT_ADMIN}`,
  not_found:
    "Nothing was saved: the endpoint is no longer in this project, or you are no longer in this workspace.",
  validation_error: "Nothing was saved: check the fields marked below.",
  unauthorized: SESSION_ENDED,
  unexpected: "The changes may not have been saved. The page is reading the endpoints again.",
};

const DELETE: Messages = {
  forbidden: `Nothing was deleted: ${NOT_ADMIN}`,
  not_found:
    "Nothing was deleted. Either the endpoint is no longer in this project, or you are no longer in this workspace.",
  unauthorized: SESSION_ENDED,
  unexpected:
    "The endpoint may not have been deleted. The page is reading the endpoints again: if it is still listed, try again.",
};

const ROTATE: Messages = {
  forbidden: `The secret was not rotated: ${NOT_ADMIN}`,
  not_found:
    "The secret was not rotated. Either the endpoint is no longer in this project, or you are no longer in this workspace.",
  webhooks_unavailable: `The secret was not rotated: ${UNAVAILABLE}`,
  unauthorized: SESSION_ENDED,
  // Never shown: rotateRefusal says it with the ending the secret had.
  unexpected: "",
};

const TEST: Messages = {
  forbidden: `No test was sent: ${NOT_ADMIN}`,
  not_found:
    "No test was sent. Either the endpoint is no longer in this project, or you are no longer in this workspace.",
  rate_limited: `No test was sent: a project sends at most one test every ${TEST_INTERVAL_SECONDS} seconds. Try again in a few seconds.`,
  webhooks_unavailable:
    "No test was sent: this installation cannot send webhooks. Its operator has not set the key that encrypts signing secrets, or has not set up the webhooks queue.",
  unauthorized: SESSION_ENDED,
  unexpected: `The test may have been sent, but its answer was lost. A test changes nothing, so you can send another in ${TEST_INTERVAL_SECONDS} seconds.`,
};

/** `last4` is the secret's ending before the rotation, to compare with should it get no answer. */
export function rotateRefusal(error: unknown, last4: string): string {
  const busy = busyChangeRefusal(error);
  if (busy !== null) return busy;
  const code = refusalOf(error)?.code;
  const known = code === undefined ? undefined : ROTATE[code];
  // Each call rotates again, so the page never retries one by itself.
  return (
    known ??
    `The secret may have been rotated. The page is reading the endpoints again: if the secret's last four characters are no longer ${last4}, it was, and the new secret is lost. Rotate it again to get one you can store.`
  );
}

function lookUp(messages: Messages, error: unknown): string {
  const code = refusalOf(error)?.code;
  return (code === undefined ? undefined : messages[code]) ?? messages.unexpected;
}

export const createRefusal = (error: unknown) => busyChangeRefusal(error) ?? lookUp(CREATE, error);
export const updateRefusal = (error: unknown) => busyChangeRefusal(error) ?? lookUp(UPDATE, error);
export const deleteRefusal = (error: unknown) => busyChangeRefusal(error) ?? lookUp(DELETE, error);
/** A refusal the API answered with a code that has no words of its own sent nothing. */
export const testRefusal = (error: unknown) =>
  wasAnswered(error) && TEST[refusalOf(error)!.code] === undefined
    ? `No test was sent: the server refused it. Try again in ${TEST_INTERVAL_SECONDS} seconds.`
    : lookUp(TEST, error);

/** Whether the API answered the write with this code, so it was not made. */
export function refusedWith(error: unknown, code: ErrorCode): boolean {
  return refusalOf(error)?.code === code;
}
