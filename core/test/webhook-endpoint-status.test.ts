// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  WEBHOOK_RECENT_DELIVERY_MS,
  webhookDeliveryRecordDue,
  WEBHOOK_DELIVERY_RECORD_INTERVAL_MS,
  webhookEndpointStatus,
  type WebhookFailure,
} from "../src/index";

const NOW = 10 * WEBHOOK_RECENT_DELIVERY_MS;
const failure: WebhookFailure = { at: NOW - 1, givenUp: true, status: 500, errorClass: null };

describe("webhookEndpointStatus (ADR 0059, amendment of 2026-11-25)", () => {
  it.each([
    ["never delivered", null, null, "no_recent_events"],
    ["delivered just now", null, NOW, "active"],
    ["delivered just inside 7 days", null, NOW - WEBHOOK_RECENT_DELIVERY_MS + 1, "active"],
    ["delivered exactly 7 days ago", null, NOW - WEBHOOK_RECENT_DELIVERY_MS, "no_recent_events"],
    ["failing, never delivered", failure, null, "failing"],
    ["failing after a recent delivery", failure, NOW, "failing"],
  ] as const)("%s is %s", (_name, lastFailure, lastDeliveredAt, expected) => {
    expect(webhookEndpointStatus({ lastFailure, lastDeliveredAt }, NOW)).toBe(expected);
  });
});

describe("webhookDeliveryRecordDue", () => {
  it("is due with no recorded delivery, and once the recorded one is the interval old", () => {
    expect(webhookDeliveryRecordDue(null, NOW)).toBe(true);
    expect(webhookDeliveryRecordDue(NOW - WEBHOOK_DELIVERY_RECORD_INTERVAL_MS + 1, NOW)).toBe(
      false,
    );
    expect(webhookDeliveryRecordDue(NOW - WEBHOOK_DELIVERY_RECORD_INTERVAL_MS, NOW)).toBe(true);
  });
});
