// SPDX-License-Identifier: AGPL-3.0-only
import type { RawWebhookRequest, SendTags } from "@customer-lite/core";
import bounceOnAccountSuppressionList from "./testing/fixtures/bounce-on-account-suppression-list.json" with { type: "json" };
import bounceOnTenantSuppressionList from "./testing/fixtures/bounce-on-tenant-suppression-list.json" with { type: "json" };
import bounceSuppressed from "./testing/fixtures/bounce-suppressed.json" with { type: "json" };
import bouncePermanent from "./testing/fixtures/bounce-permanent.json" with { type: "json" };
import bounceTransient from "./testing/fixtures/bounce-transient.json" with { type: "json" };
import bounceUndetermined from "./testing/fixtures/bounce-undetermined.json" with { type: "json" };
import complaintOnAccountSuppressionList from "./testing/fixtures/complaint-on-account-suppression-list.json" with { type: "json" };
import complaint from "./testing/fixtures/complaint.json" with { type: "json" };
import deliveryDelay from "./testing/fixtures/delivery-delay.json" with { type: "json" };
import delivery from "./testing/fixtures/delivery.json" with { type: "json" };
import reject from "./testing/fixtures/reject.json" with { type: "json" };
import renderingFailure from "./testing/fixtures/rendering-failure.json" with { type: "json" };
import send from "./testing/fixtures/send.json" with { type: "json" };
import tenantSendingStatusDisabled from "./testing/fixtures/tenant-sending-status-disabled.json" with { type: "json" };
import tenantSendingStatusEnabled from "./testing/fixtures/tenant-sending-status-enabled.json" with { type: "json" };
import { SES_EVENTS_SECRET_HEADER } from "./events";

// Test support, for tests only (the `/testing` subpath): the anonymized SES
// EventBridge events of ./testing/fixtures (see its README), and the request an
// EventBridge API destination makes with one of them.

export const SES_EVENT_FIXTURES = {
  send,
  delivery,
  "delivery-delay": deliveryDelay,
  "bounce-permanent": bouncePermanent,
  "bounce-on-tenant-suppression-list": bounceOnTenantSuppressionList,
  "bounce-on-account-suppression-list": bounceOnAccountSuppressionList,
  "bounce-suppressed": bounceSuppressed,
  "bounce-transient": bounceTransient,
  "bounce-undetermined": bounceUndetermined,
  complaint,
  "complaint-on-account-suppression-list": complaintOnAccountSuppressionList,
  reject,
  "rendering-failure": renderingFailure,
  "tenant-sending-status-enabled": tenantSendingStatusEnabled,
  "tenant-sending-status-disabled": tenantSendingStatusDisabled,
};
export type SesEventFixture = keyof typeof SES_EVENT_FIXTURES;

/** What a test changes in a fixture: the stored message it reports on, and envelope fields. */
export interface SesEventChanges {
  tags?: SendTags;
  /** The SES message ID in `detail.mail.messageId`. */
  messageId?: string;
  /** The EventBridge event ID, which deduplicates EventBridge retries. */
  id?: string;
  region?: string;
  account?: string;
  source?: string;
  detailType?: string;
}

/** A fixture as the JSON body EventBridge posts, with `changes` applied. */
export function sesEventBody(fixture: SesEventFixture, changes: SesEventChanges = {}): string {
  const event = structuredClone(SES_EVENT_FIXTURES[fixture]) as Record<string, unknown> & {
    detail: { mail?: { messageId: string; tags: Record<string, string[]> } };
  };
  if (changes.id !== undefined) event.id = changes.id;
  if (changes.region !== undefined) event.region = changes.region;
  if (changes.account !== undefined) event.account = changes.account;
  if (changes.source !== undefined) event.source = changes.source;
  if (changes.detailType !== undefined) event["detail-type"] = changes.detailType;
  const mail = event.detail.mail;
  if (mail !== undefined) {
    if (changes.messageId !== undefined) mail.messageId = changes.messageId;
    if (changes.tags !== undefined) {
      mail.tags.project_id = [changes.tags.projectId];
      mail.tags.message_id = [changes.tags.messageId];
      mail.tags.attempt_id = [changes.tags.attemptId];
    }
  }
  return JSON.stringify(event);
}

/** The request of an EventBridge API destination whose connection sends `secret` in the API key header. */
export function sesEventsRequest(secret: string | null, body: string): RawWebhookRequest {
  return {
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...(secret === null ? {} : { [SES_EVENTS_SECRET_HEADER]: secret }),
    },
    body,
  };
}
