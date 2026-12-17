// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect } from "react";
import { ErrorState } from "../ui/states";
import { SERVER_BUSY_SENTENCE } from "../workspaces/workspaces-client";
import type { SessionReadFailure } from "./session";

/**
 * The longest wait the dashboard retries after by itself. A longer `Retry-After`, which
 * only a proxy in front of the server would send, is shown but not waited for: a timer
 * past 2^31 ms would also fire at once.
 */
const LONGEST_AUTOMATIC_RETRY_SECONDS = 60 * 60;

/** "42 seconds" under a minute; then about so many minutes, or hours, rounded up. */
function retryDelayInWords(seconds: number): string {
  if (seconds < 60) return seconds === 1 ? "1 second" : `${seconds} seconds`;
  const [count, unit] =
    seconds <= 60 * 60 ? [Math.ceil(seconds / 60), "minute"] : [Math.ceil(seconds / 3600), "hour"];
  return `about ${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** The seconds after which the read is tried again by itself, or null. */
function automaticRetrySeconds(failure: SessionReadFailure): number | null {
  if (failure.kind === "unreachable" || failure.kind === "server") return null;
  if (failure.retryAfterSeconds === null) return null;
  return failure.retryAfterSeconds <= LONGEST_AUTOMATIC_RETRY_SECONDS
    ? failure.retryAfterSeconds
    : null;
}

function explanation(failure: SessionReadFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return "The dashboard could not reach the server. Check your connection, then try again.";
    case "server":
      return "The server could not answer. Try again in a moment.";
    case "rate-limited":
      return `Too many requests came from your network in a short time. ${retryWords(
        failure,
        "Wait a minute, then try again.",
      )}`;
    case "busy":
      return `${SERVER_BUSY_SENTENCE} ${retryWords(failure, "Try again in a moment.")}`;
  }
}

/** When to try again: by itself after the server's wait, else as `unknown` says when it gave none. */
function retryWords(
  failure: Extract<SessionReadFailure, { retryAfterSeconds: number | null }>,
  unknown: string,
): string {
  if (failure.retryAfterSeconds === null) return unknown;
  return automaticRetrySeconds(failure) === null
    ? `Try again in ${retryDelayInWords(failure.retryAfterSeconds)}.`
    : `The dashboard tries again in ${retryDelayInWords(failure.retryAfterSeconds)}.`;
}

/**
 * The first session read failed: why, with Try again. When the server said how long
 * to wait, up to an hour, the read is tried again then by itself. The text does not count down, so a
 * screen reader hears the alert once.
 */
export function SessionErrorState({
  failure,
  onRetry,
}: {
  failure: SessionReadFailure;
  onRetry: () => void;
}) {
  // Each failure waits anew: a read that fails again before the loading state is drawn keeps
  // this component mounted, with the same wait, so the wait alone would not start a timer.
  useEffect(() => {
    const retryAfter = automaticRetrySeconds(failure);
    if (retryAfter === null) return;
    const timer = window.setTimeout(onRetry, retryAfter * 1000);
    return () => window.clearTimeout(timer);
  }, [failure, onRetry]);
  return (
    <ErrorState title="Could not check your session" onRetry={onRetry}>
      {explanation(failure)}
    </ErrorState>
  );
}
