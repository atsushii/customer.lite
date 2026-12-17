// SPDX-License-Identifier: AGPL-3.0-only
import { MESSAGE_STATES, type MessageReason } from "./states";

// The reasons of a message's state as users see them (ADR 0077): on every user-facing surface,
// REST, MCP, the dashboard, and outbound webhooks. Several stored reasons say which part of the
// installation's sending refused or failed (the provider's credentials or quota, an adapter
// error, a lease), which only the operator can act on; users get one provider-neutral reason
// for each of them. The stored reason, and the provider's own code with it, stay for the
// operator's alerts and logs.

/** Every reason a message's state carries as users see it. */
export const MESSAGE_VIEW_REASONS = [
  "unavailable",
  "rejected",
  "unconfirmed",
  "retries_exhausted",
  "outcome_unknown",
  "plan_limit",
  "paused",
  "customer_missing",
  "no_address",
  "unsubscribed",
  "suppressed",
  "workflow_stopped",
  "sender_not_verified",
  "content_too_large",
] as const;
export type MessageViewReason = (typeof MESSAGE_VIEW_REASONS)[number];

/** Each stored reason's view reason: a closed map, so a stored reason added without one fails to compile. */
const VIEW_REASON_OF = {
  // Sending could not take the message for now: throttling, a paused or misconfigured sender.
  provider_retryable: "unavailable",
  provider_unavailable: "unavailable",
  provider_rejected: "rejected",
  // The attempt has no answer: the message may have been sent, and is never sent again.
  lease_expired: "unconfirmed",
  adapter_error: "unconfirmed",
  provider: "unconfirmed",
  retries_exhausted: "retries_exhausted",
  outcome_unknown: "outcome_unknown",
  plan_limit: "plan_limit",
  paused: "paused",
  customer_missing: "customer_missing",
  no_address: "no_address",
  unsubscribed: "unsubscribed",
  suppressed: "suppressed",
  workflow_stopped: "workflow_stopped",
  sender_not_verified: "sender_not_verified",
  content_too_large: "content_too_large",
} as const satisfies Record<MessageReason, MessageViewReason>;

/** A stored reason as users see it. */
export function messageViewReason<R extends MessageReason>(reason: R): (typeof VIEW_REASON_OF)[R] {
  return VIEW_REASON_OF[reason];
}

/** The stored reasons a user's filter by `reason` selects. */
export function storedReasonsOf(reason: MessageViewReason): [MessageReason, ...MessageReason[]] {
  const [first, ...rest] = (Object.keys(VIEW_REASON_OF) as MessageReason[]).filter(
    (stored) => VIEW_REASON_OF[stored] === reason,
  );
  // Every view reason is some stored reason's, as MESSAGE_VIEW_REASONS lists only those.
  if (first === undefined) throw new Error(`no stored reason is shown as ${reason}`);
  return [first, ...rest];
}

/**
 * Any reason code a store or a log wrote, as users see it: a message's stored reason as its view
 * reason, any other code (a run's, which share the step log) as written. A name both share, such as
 * `workflow_stopped`, is shown as itself, so a run's reason is never rewritten.
 */
export function viewReasonOfCode(code: string): string {
  return Object.hasOwn(VIEW_REASON_OF, code) ? VIEW_REASON_OF[code as MessageReason] : code;
}

const MESSAGE_STATE_SET: ReadonlySet<string> = new Set(MESSAGE_STATES);

/** Counts by stored reason as users see them: those of stored reasons shown as one added up. */
export function viewReasonCounts(
  byStored: Readonly<Record<string, number>>,
): Record<string, number> {
  const shown: Record<string, number> = {};
  for (const [reason, count] of Object.entries(byStored)) {
    const key = viewReasonOfCode(reason);
    shown[key] = (shown[key] ?? 0) + count;
  }
  return shown;
}

/**
 * A step-log outcome as users see it: a message's `state:reason` with its view reason. A run's
 * outcome, and any outcome whose reason is not a message's, is shown as written.
 */
export function viewStepOutcome(outcome: string): string {
  const colon = outcome.indexOf(":");
  if (colon < 0) return outcome;
  const state = outcome.slice(0, colon);
  const reason = outcome.slice(colon + 1);
  return MESSAGE_STATE_SET.has(state) ? `${state}:${viewReasonOfCode(reason)}` : outcome;
}
