// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookEndpointRecord } from "../records";

// Whether a webhook endpoint works (ADR 0059, amendment of 2026-11-25): when a batch last reached
// it, recorded coarsely, and the status derived from that and its last failure when it is read.

/**
 * How often a success records `lastDeliveredAt`: at most one write per endpoint in this time,
 * as for an API key's or a grant's last use.
 */
export const WEBHOOK_DELIVERY_RECORD_INTERVAL_MS = 5 * 60_000;

/** Whether a success at `now` records its time, given the delivery time recorded. */
export function webhookDeliveryRecordDue(lastDeliveredAt: number | null, now: number): boolean {
  return lastDeliveredAt === null || now - lastDeliveredAt >= WEBHOOK_DELIVERY_RECORD_INTERVAL_MS;
}

/** How long after its last delivery an endpoint is `active`. */
export const WEBHOOK_RECENT_DELIVERY_MS = 7 * 24 * 60 * 60 * 1000;

export const WEBHOOK_ENDPOINT_STATUSES = ["active", "no_recent_events", "failing"] as const;
export type WebhookEndpointStatus = (typeof WEBHOOK_ENDPOINT_STATUSES)[number];

/**
 * `failing` while the endpoint has a `lastFailure`, which only a later successful batch clears;
 * otherwise `active` when a batch reached it within `WEBHOOK_RECENT_DELIVERY_MS` of `now`, and
 * `no_recent_events` when none has. `enabled`, `lastGivenUpAt`, and tests do not change it.
 */
export function webhookEndpointStatus(
  e: Pick<WebhookEndpointRecord, "lastFailure" | "lastDeliveredAt">,
  now: number,
): WebhookEndpointStatus {
  if (e.lastFailure !== null) return "failing";
  if (e.lastDeliveredAt !== null && now - e.lastDeliveredAt < WEBHOOK_RECENT_DELIVERY_MS) {
    return "active";
  }
  return "no_recent_events";
}
