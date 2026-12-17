// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookEndpoint } from "../project/project-client";

// Words for how a webhook endpoint is doing (ADR 0059), shared by the table, a test's answer and
// Integrations, so one outcome reads one way wherever it is shown.

/** The API's `status` in the words the dashboard shows, the API's own words. */
export const STATUS_WORDS: Readonly<Record<WebhookEndpoint["status"], string>> = {
  active: "Active",
  no_recent_events: "No recent events",
  failing: "Failing",
};

export type WebhookErrorClass = NonNullable<
  NonNullable<WebhookEndpoint["lastFailure"]>["errorClass"]
>;

// Every class the API answers needs words: a new one fails to compile.
const ERROR_CLASSES: Readonly<Record<WebhookErrorClass, string>> = {
  timeout: "timed out",
  network: "network error",
  url_refused: "URL refused",
  secret_unavailable: "secret unavailable",
};

/** Whether an HTTP status is a receiver's acceptance. */
export const isAccepted = (status: number | null): boolean =>
  status !== null && status >= 200 && status < 300;

/**
 * An attempt's outcome in a few words, to follow "Failed: " or start a line: the receiver's HTTP
 * status ("HTTP 401", "HTTP 413: too large", since ADR 0059 asks the page to name that limit), or
 * the error that stopped it, or "no answer" when the API gives neither.
 */
export function outcomeInWords(
  status: number | null,
  errorClass: WebhookErrorClass | null,
): string {
  if (status !== null) return `HTTP ${status}${status === 413 ? ": too large" : ""}`;
  if (errorClass === null) return "no answer";
  // A tab opened before an update can get a class this build has no words for: name it as the
  // API does, as Messages does with a reason it does not know.
  return ERROR_CLASSES[errorClass] ?? errorClass;
}

/** The words with their first letter capitalised, for the start of a line. */
export const atLineStart = (words: string): string =>
  words.charAt(0).toUpperCase() + words.slice(1);
