// SPDX-License-Identifier: AGPL-3.0-only
import { webhookEndpointFromRow, webhookEndpointToRow } from "@customer-lite/adapter-sql";
import type { WebhookEndpointRecord } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// A webhook endpoint row that a newer build wrote stays readable after a rollback (ADR 0059): a
// value this build does not know is left out, rather than failing the endpoint's view.

const endpoint: WebhookEndpointRecord = {
  id: "whk_1",
  name: "Warehouse",
  url: "https://hooks.example.test/in",
  eventTypes: ["message.opened", "message.clicked"],
  frequency: "every",
  enabled: true,
  secret: { ciphertext: "k1.new", last4: "abcd" },
  earlierSecrets: [],
  lastFailure: { at: 5, givenUp: false, status: null, errorClass: "timeout" },
  lastGivenUpAt: null,
  lastDeliveredAt: null,
  createdAt: 1,
  updatedAt: 2,
  idempotencyKey: null,
};
const row = webhookEndpointToRow("prj_1", endpoint) as Parameters<typeof webhookEndpointFromRow>[0];

describe("webhookEndpointFromRow", () => {
  it("reads a row written by this build", () => {
    expect(webhookEndpointFromRow(row)).toEqual(endpoint);
  });

  it("leaves out an event type it does not know", () => {
    const newer = { ...row, event_types: JSON.stringify(["message.opened", "message.forwarded"]) };
    expect(webhookEndpointFromRow(newer).eventTypes).toEqual(["message.opened"]);
  });

  it("shows no last failure whose error class it does not know", () => {
    expect(webhookEndpointFromRow({ ...row, last_failure_error: "tls" }).lastFailure).toBeNull();
  });
});
