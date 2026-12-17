// SPDX-License-Identifier: AGPL-3.0-only
// The send-attempt state machine of a message (ADR 0011): its states, the
// reasons each state may carry, and the transitions between states. Records,
// API views, and every write of a message state use these definitions; the
// writes themselves are in ./transitions.

export const MESSAGE_STATES = [
  "queued",
  "waiting",
  "sending",
  "accepted",
  "unknown",
  "failed",
  "skipped",
] as const;
export type MessageState = (typeof MESSAGE_STATES)[number];

/**
 * Delivery results reported by provider events, in rank order (ADR 0034): a
 * later one replaces an earlier one, never the reverse, so the result does not
 * depend on the order events arrive in. `delivered` ranks above `soft_bounced`,
 * so a transient bounce before or after it never hides a delivery; a permanent
 * bounce or complaint after a delivery still wins.
 */
export const DELIVERY_STATUSES = [
  "delayed",
  "soft_bounced",
  "delivered",
  "content_rejected",
  "bounced",
  "complained",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Whether `next` outranks `current`, so applying it never regresses the delivery status. */
export function outranksDeliveryStatus(
  next: DeliveryStatus,
  current: DeliveryStatus | null,
): boolean {
  return current === null || DELIVERY_STATUSES.indexOf(next) > DELIVERY_STATUSES.indexOf(current);
}

/** Why a customer may not be emailed now (ADR 0007). */
export type IneligibilityReason = "customer_missing" | "no_address" | "unsubscribed" | "suppressed";

/**
 * Why an attempt's outcome is unknown, a closed set (ADR 0034): the sending
 * lease expired (`lease_expired`), the adapter threw instead of returning an
 * outcome (`adapter_error`), or the adapter returned `unknown` (`provider`: a
 * 5xx, timeout, connection error, or unreadable response). The adapter's own
 * label goes in the message's `providerReason`.
 */
export const UNKNOWN_REASONS = ["lease_expired", "adapter_error", "provider"] as const;
export type UnknownReason = (typeof UNKNOWN_REASONS)[number];

/**
 * Why a message waits instead of being claimed (ADR 0011, ADR 0044, ADR 0062): a hold that may
 * lift. 72 hours after it first waited, a message still waiting is skipped with the same reason.
 */
export type WaitingReason = "plan_limit" | "paused";

/** A state with the reason it carries. A state that needs an explanation has a reason. */
export type MessageStatus =
  | { state: "queued"; reason: null | "provider_retryable" | "provider_unavailable" }
  | { state: "waiting"; reason: WaitingReason }
  | { state: "sending"; reason: null }
  | { state: "accepted"; reason: null }
  | { state: "unknown"; reason: UnknownReason }
  | {
      state: "failed";
      reason:
        "provider_rejected" | "provider_unavailable" | "retries_exhausted" | "outcome_unknown";
    }
  | {
      state: "skipped";
      reason:
        | IneligibilityReason
        | "workflow_stopped"
        | "sender_not_verified"
        | "content_too_large"
        | WaitingReason;
    };

/** The reason of a state that carries one. */
export type MessageReason = NonNullable<MessageStatus["reason"]>;

/** Every reason a message state carries, a closed set (ADR 0011, ADR 0034). */
export const MESSAGE_REASONS = [
  "provider_retryable",
  "provider_unavailable",
  "plan_limit",
  "paused",
  "lease_expired",
  "adapter_error",
  "provider",
  "provider_rejected",
  "retries_exhausted",
  "outcome_unknown",
  "customer_missing",
  "no_address",
  "unsubscribed",
  "suppressed",
  "workflow_stopped",
  "sender_not_verified",
  "content_too_large",
] as const satisfies readonly MessageReason[];

// Every reason of MessageStatus is listed above: this fails to compile when one is not.
const everyReasonListed: Exclude<MessageReason, (typeof MESSAGE_REASONS)[number]> extends never
  ? true
  : never = true;
void everyReasonListed;

/** States a message is created in: `queued`, or `skipped` when the customer is ineligible (ADR 0030). */
export const INITIAL_MESSAGE_STATES = [
  "queued",
  "skipped",
] as const satisfies readonly MessageState[];

/**
 * The allowed transitions (ADR 0011). ADR 0030 adds a late provider response
 * as a second trigger of `unknown → accepted`. The self-loop `queued → queued`
 * is ADR 0011's re-enqueue; it keeps the status, so it is written with
 * `updateMessage`, without a step log.
 */
export const MESSAGE_TRANSITIONS = {
  queued: ["queued", "sending", "skipped", "waiting"],
  waiting: ["queued", "skipped"],
  sending: ["accepted", "queued", "failed", "unknown"],
  unknown: ["accepted", "failed"],
  accepted: [],
  failed: [],
  skipped: [],
} as const satisfies Record<MessageState, readonly MessageState[]>;

export function canTransition(from: MessageState, to: MessageState): boolean {
  return (MESSAGE_TRANSITIONS[from] as readonly MessageState[]).includes(to);
}

/** Logged for a Send event that arrives after the 72-hour window; it is not billed (ADR 0030). */
export const LATE_SEND_OUTCOME = "accepted:late";

/** A message's step-log outcome: `state` or `state:reason` (docs/architecture.md glossary). */
export function messageOutcome(status: MessageStatus): string {
  return status.reason === null ? status.state : `${status.state}:${status.reason}`;
}
