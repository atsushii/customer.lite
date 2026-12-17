// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";

/** A library constant such as `FAILED_TO_GET_SESSION`; a value of another shape may quote the request. */
const CONSTANT = /^[A-Z][A-Z0-9_]{0,63}$/;
export const constantOrNull = (value: unknown): string | null =>
  typeof value === "string" && CONSTANT.test(value) ? value : null;

/** The constant code of a JSON answer (`{ code }` or `{ error: { code } }`), else null. */
async function answeredCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as { code?: unknown; error?: { code?: unknown } };
    return constantOrNull(body?.code) ?? constantOrNull(body?.error?.code);
  } catch {
    return null;
  }
}

/**
 * Logs a 429 of Better Auth's own limiter, which answers it without throwing: the route only.
 * The limiter's answers carry `X-Retry-After`; the mount's own limits throw and log themselves.
 */
export function logLimiterAnswer(path: string, response: Response): void {
  if (response.status === 429 && response.headers.has("x-retry-after")) {
    logError(`auth route ${path} refused: Better Auth's per-IP limit`);
  }
}

/**
 * Logs a 5xx that Better Auth's handler answered itself (it answers its endpoints'
 * errors, and logs only a fixed level code): the route, the status, and the code
 * when it is a constant. Never the message or the body (ADR 0032).
 */
export async function logServerErrorAnswer(path: string, response: Response): Promise<void> {
  if (response.status < 500) return;
  const code = await answeredCode(response);
  logError(`auth route ${path} answered ${response.status}${code ? ` ${code}` : ""}`);
}
