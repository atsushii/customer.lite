// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";

// The loop under the `delivery` and `scheduler` services (ADR 0079, decisions 11, 13, and 17):
// it polls, and polls again at once while a poll finds work, else after its interval.

export interface PollingLoop {
  /** Stops polling: resolves once the poll in flight, if any, has returned. */
  stop(): Promise<void>;
}

/** The longest wait after failed polls. */
export const POLL_BACKOFF_CAP_MS = 30_000;

/**
 * Calls `poll` until stopped: again at once when it found work (resolved true), else after
 * `intervalMs`. A poll that rejects is logged as `what`, and each failure in a row doubles the
 * wait, up to `POLL_BACKOFF_CAP_MS`, so an outage logs a line now and then, not every interval.
 */
export function pollEvery(
  intervalMs: number,
  what: string,
  poll: () => Promise<boolean>,
): PollingLoop {
  let stopped = false;
  let wake: (() => void) | null = null;
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });
  const loop = (async () => {
    let wait = intervalMs;
    while (!stopped) {
      let more = false;
      try {
        more = await poll();
        wait = intervalMs;
      } catch (error) {
        logError(`${what} failed`, error);
        await pause(wait);
        wait = Math.min(wait * 2, Math.max(POLL_BACKOFF_CAP_MS, intervalMs));
        continue;
      }
      if (!more && !stopped) await pause(intervalMs);
    }
  })();
  return {
    async stop() {
      stopped = true;
      wake?.();
      await loop;
    },
  };
}
