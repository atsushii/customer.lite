// SPDX-License-Identifier: AGPL-3.0-only
import type { MessageRecord } from "../records";

// When a message that sending refused for now is tried again, and when that stops (ADR 0011,
// ADR 0034). The send state machine decides each refused attempt with `retryAfterRefusal`, and
// the message view (ADR 0077) runs the same rule forward to tell users the schedule.

/** The wait after a message's first refused attempt; it doubles with each attempt. */
export const RETRY_BASE_MS = 30 * 1000;
/** The longest wait between two attempts. */
export const RETRY_MAX_MS = 60 * 60 * 1000;
/** Attempts per message, the first included; a retryable rejection of the last one fails it (ADR 0030). */
export const MAX_SEND_ATTEMPTS = 8;
/** How long after its first attempt an `unavailable` outcome still requeues a message instead of failing it (ADR 0034). */
export const UNAVAILABLE_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

function retryBackoffMs(attemptCount: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** (attemptCount - 1), RETRY_MAX_MS);
}

/**
 * A refusal that requeues: `unavailable`, which does not use up an attempt until the window after
 * the first attempt ends, or a retryable rejection, which counts toward MAX_SEND_ATTEMPTS.
 */
export type Refusal = "unavailable" | "retryable";

type AttemptCounts = Pick<
  MessageRecord,
  "attemptCount" | "unavailableAttemptCount" | "firstAttemptedAt" | "attemptedAt"
>;

/**
 * What a refusal of the message's latest attempt, at `refusedAt`, leads to: a retry at the end of
 * its backoff (30 seconds, doubled each attempt, at most an hour), or no retry. `message` is as
 * the attempt left it: its counts include the attempt, apart from this refusal's
 * `unavailableAttemptCount`.
 */
export function retryAfterRefusal(
  message: AttemptCounts,
  refusal: Refusal,
  refusedAt: number,
): { retryAt: number } | null {
  if (refusal === "unavailable") {
    const firstAttemptedAt = message.firstAttemptedAt ?? message.attemptedAt ?? refusedAt;
    if (refusedAt - firstAttemptedAt >= UNAVAILABLE_RETRY_WINDOW_MS) return null;
  } else if (message.attemptCount - message.unavailableAttemptCount >= MAX_SEND_ATTEMPTS) {
    return null;
  }
  return { retryAt: refusedAt + retryBackoffMs(message.attemptCount) };
}

export interface MessageRetry {
  /** The earliest time the next attempt can start: the end of its backoff. */
  nextAttemptAt: number;
  /**
   * When the last attempt starts if every attempt is refused the same way as the latest and starts
   * at the end of its backoff; a refusal of that attempt is not retried. An estimate: attempts
   * start when they are picked up: the end comes no earlier than about one backoff before
   * this, and later when attempts are picked up late or sending is paused.
   */
  until: number;
}

const REFUSAL_OF = {
  provider_unavailable: "unavailable",
  provider_retryable: "retryable",
} as const;

/**
 * The most attempts `messageRetry` runs forward, from the limits: the doubling backoffs up to
 * RETRY_MAX_MS, then one attempt per RETRY_MAX_MS of the window, plus the counted attempts and a
 * margin (41 with today's values). No stored schedule needs more, so one with no end (which no
 * stored message has) answers null instead of looping.
 */
const MAX_FORECAST_ATTEMPTS =
  Math.ceil(Math.log2(RETRY_MAX_MS / RETRY_BASE_MS)) +
  Math.ceil(UNAVAILABLE_RETRY_WINDOW_MS / RETRY_MAX_MS) +
  MAX_SEND_ATTEMPTS +
  2;

/**
 * A queued message's retry after a refused attempt; null for any other message, and for one whose
 * retries would not end.
 */
export function messageRetry(
  message: AttemptCounts & Pick<MessageRecord, "state" | "reason" | "notBefore">,
): MessageRetry | null {
  if (message.state !== "queued" || message.notBefore === null) return null;
  if (message.reason !== "provider_unavailable" && message.reason !== "provider_retryable") {
    return null;
  }
  const refusal = REFUSAL_OF[message.reason];
  const nextAttemptAt = message.notBefore;
  // Each attempt starts at the end of the backoff before it and is refused like the latest.
  let attempt: AttemptCounts = message;
  let startsAt = nextAttemptAt;
  for (let forecast = 0; forecast < MAX_FORECAST_ATTEMPTS; forecast += 1) {
    // As `claimSend` leaves it, which sets `firstAttemptedAt` on the first claim.
    attempt = {
      ...attempt,
      attemptCount: attempt.attemptCount + 1,
      firstAttemptedAt: attempt.firstAttemptedAt ?? startsAt,
      attemptedAt: startsAt,
    };
    const retry = retryAfterRefusal(attempt, refusal, startsAt);
    if (retry === null) return { nextAttemptAt, until: startsAt };
    if (refusal === "unavailable") {
      attempt = { ...attempt, unavailableAttemptCount: attempt.unavailableAttemptCount + 1 };
    }
    startsAt = retry.retryAt;
  }
  return null;
}
