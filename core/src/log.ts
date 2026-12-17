// SPDX-License-Identifier: AGPL-3.0-only
import { CREDENTIAL_PREFIXES } from "./auth/credential-prefixes";

// Server logs carry no secrets and no personal data (ADR 0007, ADR 0032). Every
// server-side log line goes through logError or logWarning; the lint rule
// `no-console` allows console only in this file.

// Core has no platform types (ADR 0018); console is in every runtime we target
// (the WinterTC minimum common API), and this file is its only user.
declare const console: { error(...data: string[]): void; warn(...data: string[]): void };

const MASKS: ReadonlyArray<[RegExp, string]> = [
  // Personal data first, so a credential inside an address does not leave the rest of it behind.
  // The lookbehind starts a match only at the start of a local part, which keeps the scan linear.
  [
    /(?<![\p{L}\p{N}._%+'-])[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu,
    "[email]",
  ],
  [/\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g, "[ip]"],
  // IPv6: the full form, or a compressed form with at least two groups before `::`.
  [
    /(?<![\w:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){2,6}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?)(?![\w:])/g,
    "[ip]",
  ],
  // A webhook signing secret is standard base64 (ADR 0059), so it also holds `+`, `/`, and `=`,
  // and `%` once URL-encoded. Receivers' libraries take it without the leading `cl_`, as `whsec_…`.
  [
    new RegExp(
      `(?<![A-Za-z0-9])((?:cl_)?${CREDENTIAL_PREFIXES.webhookSigningSecret.slice("cl_".length)})[A-Za-z0-9_+/=%-]*`,
      "g",
    ),
    "$1[redacted]",
  ],
  [
    new RegExp(
      `(?<![A-Za-z0-9])(${Object.values(CREDENTIAL_PREFIXES)
        .filter((prefix) => prefix !== CREDENTIAL_PREFIXES.webhookSigningSecret)
        .join("|")})[A-Za-z0-9_-]*`,
      "g",
    ),
    "$1[redacted]",
  ],
  [/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]"],
];

/** Masks credentials, Bearer values, email addresses, and IP addresses in text bound for a log. */
export function redactForLog(text: string): string {
  return MASKS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

/**
 * An unexpected error as it may be logged: its name and its redacted message,
 * nothing else; for an AggregateError, also the summary of each error in it.
 */
export function errorSummaryForLog(error: unknown): string {
  if (!(error instanceof Error)) return `non-Error thrown (${typeof error})`;
  const summary = `${error.name}: ${redactForLog(error.message)}`;
  if (!(error instanceof AggregateError)) return summary;
  const inner = (error.errors as unknown[]).map(errorSummaryForLog);
  return `${summary} [${inner.join("; ")}]`;
}

/**
 * Logs a server-side failure: the redacted message and, when given, the error's
 * summary. Raw error objects and payloads are never logged.
 */
export function logError(message: string, ...error: [] | [unknown]): void {
  if (error.length === 0) console.error(redactForLog(message));
  else console.error(redactForLog(message), errorSummaryForLog(error[0]));
}

/**
 * Logs an expected condition the server handled and that needs no action, such as an event about
 * an organization this installation does not have: the redacted message, at warning level.
 */
export function logWarning(message: string): void {
  console.warn(redactForLog(message));
}
