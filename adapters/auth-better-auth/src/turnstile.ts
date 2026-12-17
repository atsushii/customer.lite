// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";

// Cloudflare Turnstile's server-side check (ADR 0040, amendment of 2026-12-06):
// every code request carries the token the sign-in page's widget gave, and the
// mount asks Siteverify whether a browser that passed the challenge made it.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** How long Siteverify may take before the check counts as unavailable. */
const SITEVERIFY_TIMEOUT_MS = 5_000;

/** Turnstile's tokens are at most 2048 characters. */
const MAX_TOKEN_LENGTH = 2048;

/**
 * Error codes that say nothing of the browser's token: the installation's own secret is wrong,
 * which holds until the operator fixes it, or Siteverify failed inside and asks for a retry.
 */
const UNAVAILABLE_ERRORS = new Set([
  "missing-input-secret",
  "invalid-input-secret",
  "internal-error",
]);

/** Turnstile on an installation: its secret key, and the network Siteverify is called over. */
export interface TurnstileSettings {
  /** `TURNSTILE_SECRET_KEY`. */
  secretKey: string;
  /** The platform's `fetch`; a stub in tests. */
  network: typeof fetch;
}

/**
 * What Siteverify said of a token: `passed`; `failed`, the token is missing, malformed, spent,
 * expired, or not one Turnstile issued; or `unavailable`, Siteverify did not answer in time, its
 * answer was not one, or it could not check the token (`UNAVAILABLE_ERRORS`). Sign-in fails closed on both.
 */
export type TurnstileOutcome = "passed" | "failed" | "unavailable";

/** A Siteverify error code, as the log may name it: a fixed lower-case word, never free text. */
const isErrorCode = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z-]{1,64}$/.test(value);

/**
 * Asks Siteverify about `token`, sent from `remoteIp` when it is known. Logs only an unavailable check, by a
 * fixed reason or Siteverify's error codes; never the token, the IP address, or the secret.
 */
export async function verifyTurnstile(
  settings: TurnstileSettings,
  token: unknown,
  remoteIp: string | null,
): Promise<TurnstileOutcome> {
  if (typeof token !== "string" || token === "" || token.length > MAX_TOKEN_LENGTH) {
    return "failed";
  }
  let answer: unknown;
  try {
    const response = await settings.network(SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: settings.secretKey,
        response: token,
        ...(remoteIp === null ? {} : { remoteip: remoteIp }),
      }),
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    if (!response.ok) {
      logError(`turnstile siteverify answered ${response.status}`);
      return "unavailable";
    }
    answer = await response.json();
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    logError(`turnstile siteverify failed: ${name}`);
    return "unavailable";
  }
  if (typeof answer !== "object" || answer === null) {
    logError("turnstile siteverify answered no object");
    return "unavailable";
  }
  const { success, "error-codes": errorCodes } = answer as Record<string, unknown>;
  if (success === true) return "passed";
  const codes = Array.isArray(errorCodes) ? errorCodes.filter(isErrorCode) : [];
  if (codes.some((code) => UNAVAILABLE_ERRORS.has(code))) {
    logError(`turnstile siteverify could not check the token: ${codes.join(",")}`);
    return "unavailable";
  }
  return "failed";
}
