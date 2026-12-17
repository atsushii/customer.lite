// SPDX-License-Identifier: AGPL-3.0-only
import { waitUntil } from "cloudflare:workers";

/**
 * Runs a task after the response, within the current request's lifetime
 * (`waitUntil`). Sign-in sends its code mail this way so that the answer's
 * timing does not tell whether a mail was sent (ADR 0040).
 */
export function runAfterResponse(task: Promise<unknown>): void {
  waitUntil(task);
}
