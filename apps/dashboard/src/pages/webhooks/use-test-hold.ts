// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from "react";
import { TEST_INTERVAL_SECONDS } from "../../webhooks/limits";

/**
 * Whether Send test is held: while a test is on its way, and for `TEST_INTERVAL_SECONDS` after its
 * answer, since a project sends at most one test in that time and the API refuses the next with
 * rate_limited. The wait starts at the answer, not the press, as the API's own window starts when
 * it receives the request: a slow request would otherwise end the wait early.
 */
export function useTestHold(): {
  /** Whether a test is on its way or its wait has not ended. */
  held: boolean;
  /** Whether the wait after an answer has not ended. */
  waiting: boolean;
  /** Runs `send`, holding Send test until its wait ends. */
  hold: (send: () => Promise<void>) => Promise<void>;
} {
  const [sending, setSending] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const hold = useCallback(async (send: () => Promise<void>) => {
    setSending(true);
    try {
      await send();
    } finally {
      setSending(false);
      setWaiting(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setWaiting(false), TEST_INTERVAL_SECONDS * 1000);
    }
  }, []);

  return { held: sending || waiting, waiting, hold };
}
