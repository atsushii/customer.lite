// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { MAX_ENDPOINTS } from "../src/webhooks/limits";
import { endpoint, PROJECT } from "./webhook-fixtures";

// The fake answers as webhookEndpoints.* answers (ADR 0059), so the pages' tests mean something.

const HOUR = 3_600_000;
const input = (overrides = {}) => ({
  name: "Orders",
  url: "https://hooks.example.com/o",
  ...overrides,
});

function fake(clock = { now: 0 }, endpoints = [endpoint()]) {
  return createFakeProjectClient({
    webhookEndpoints: { [PROJECT.id]: endpoints },
    now: () => clock.now,
  });
}

describe("the fake webhook endpoints", () => {
  it("answers a repeated idempotency key with conflict, before the limit", async () => {
    const client = fake({ now: 0 }, []);
    await client.createWebhookEndpoint(PROJECT.id, input({ idempotencyKey: "k" }));
    for (let i = 1; i < MAX_ENDPOINTS; i += 1) {
      await client.createWebhookEndpoint(PROJECT.id, input());
    }
    await expect(
      client.createWebhookEndpoint(PROJECT.id, input({ idempotencyKey: "k" })),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(client.createWebhookEndpoint(PROJECT.id, input())).rejects.toMatchObject({
      code: "endpoint_limit_reached",
    });
  });

  it("refuses an empty name and an empty list of event types", async () => {
    const client = fake();
    await expect(
      client.createWebhookEndpoint(PROJECT.id, input({ name: "" })),
    ).rejects.toMatchObject({ code: "validation_error" });
    await expect(
      client.createWebhookEndpoint(PROJECT.id, input({ eventTypes: [] })),
    ).rejects.toMatchObject({ code: "validation_error" });
    await expect(
      client.updateWebhookEndpoint(PROJECT.id, "whk_1", { eventTypes: [] }),
    ).rejects.toMatchObject({ code: "validation_error" });
  });

  it("keeps at most two earlier secrets, newest first, and drops expired ones", async () => {
    const clock = { now: 0 };
    const client = fake(clock);
    await client.rotateWebhookEndpointSecret(PROJECT.id, "whk_1");
    clock.now = HOUR;
    await client.rotateWebhookEndpointSecret(PROJECT.id, "whk_1");
    clock.now = 2 * HOUR;
    const { endpoint: third } = await client.rotateWebhookEndpointSecret(PROJECT.id, "whk_1");
    expect(third.signing.earlier.map((s) => s.expiresAt)).toEqual([26 * HOUR, 25 * HOUR]);
    clock.now = 30 * HOUR;
    const { endpoint: fourth } = await client.rotateWebhookEndpointSecret(PROJECT.id, "whk_1");
    expect(fourth.signing.earlier.map((s) => s.expiresAt)).toEqual([54 * HOUR]);
  });

  it("finds no endpoint of another project", async () => {
    const client = fake();
    await expect(client.deleteWebhookEndpoint("prj_other", "whk_1")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(client.rotateWebhookEndpointSecret("prj_other", "whk_1")).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await client.listWebhookEndpoints("prj_other")).toEqual([]);
    await expect(client.testWebhookEndpoint("prj_other", "whk_1")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("tests at most once every 10 seconds a project, answering as the endpoint last failed or 204", async () => {
    const clock = { now: 0 };
    const failing = endpoint({
      id: "whk_2",
      lastFailure: { at: 0, status: null, errorClass: "timeout", givenUp: false },
      status: "failing",
    });
    const client = fake(clock, [endpoint(), failing]);
    expect(await client.testWebhookEndpoint(PROJECT.id, "whk_1")).toMatchObject({
      eventId: expect.stringMatching(/^mev_/),
      status: 204,
      errorClass: null,
    });
    clock.now = 9_999;
    await expect(client.testWebhookEndpoint(PROJECT.id, "whk_2")).rejects.toMatchObject({
      code: "rate_limited",
    });
    clock.now = 10_000;
    expect(await client.testWebhookEndpoint(PROJECT.id, "whk_2")).toMatchObject({
      status: null,
      errorClass: "timeout",
    });
    // A test changes nothing on the endpoint.
    expect((await client.listWebhookEndpoints(PROJECT.id))[1]).toEqual(failing);
  });

  it("keeps event types in the groups' order", async () => {
    const client = fake();
    const { endpoint: created } = await client.createWebhookEndpoint(
      PROJECT.id,
      input({ eventTypes: ["message.clicked", "message.sent"] }),
    );
    expect(created.eventTypes).toEqual(["message.sent", "message.clicked"]);
  });
});
