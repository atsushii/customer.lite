// SPDX-License-Identifier: AGPL-3.0-only
import { WEBHOOK_MAX_ATTEMPTS, WEBHOOK_RETRY_DELAYS_SECONDS } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ports } from "../src/ports";
import { consumeQueueMessages, type QueueMessage } from "../src/queue-consumers";

// The queue consumers at their platform-neutral boundary (ADR 0079, decision 1): what each
// `QueueMessage` is told, by its `attempts`, and a throw left to the root, whose queue retries the
// whole batch. webhook-delivery.test.ts (apps/workers) runs them through the Worker's queue.

/** A message that records what it is told. */
function message(body: unknown, attempts: number) {
  const told: Array<{ ack: true } | { retry: { delaySeconds?: number } | undefined }> = [];
  const queued: QueueMessage = {
    body,
    attempts,
    ack: () => told.push({ ack: true }),
    retry: (options) => told.push({ retry: options }),
  };
  return { queued, told };
}

/** Ports none of whose members may be read: reading one throws a `TypeError`, not a setting's error. */
const unreadablePorts = new Proxy({} as Ports, {
  get(_, member) {
    throw new TypeError(`ports.${String(member)} read`);
  },
});

/** A webhook batch of a version this code does not read: its attempt fails without any wiring. */
const newerWebhookBatch = { v: 2, kind: "webhook_batch" };

afterEach(() => vi.restoreAllMocks());

describe("consumeQueueMessages", () => {
  it("retries a failed webhook batch on the ladder by its attempts, counted from 1, and gives it up after the last", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (let attempts = 1; attempts < WEBHOOK_MAX_ATTEMPTS; attempts++) {
      const { queued, told } = message(newerWebhookBatch, attempts);
      await consumeQueueMessages([queued], unreadablePorts);
      expect(told).toEqual([
        { retry: { delaySeconds: WEBHOOK_RETRY_DELAYS_SECONDS[attempts - 1] } },
      ]);
    }
    const { queued, told } = message(newerWebhookBatch, WEBHOOK_MAX_ATTEMPTS);
    await consumeQueueMessages([queued], unreadablePorts);
    expect(told).toEqual([{ ack: true }]);
  });

  it("rejects when the shared wiring throws, so the root's queue retries the whole batch, after settling the webhook batches", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deliver = message({ v: 1, kind: "deliver", projectId: "p", messageId: "m" }, 1);
    const webhook = message(newerWebhookBatch, 1);
    await expect(
      consumeQueueMessages([deliver.queued, webhook.queued], unreadablePorts),
    ).rejects.toThrow(TypeError);
    expect(deliver.told).toEqual([]);
    expect(webhook.told).toEqual([{ retry: { delaySeconds: WEBHOOK_RETRY_DELAYS_SECONDS[0] } }]);
  });

  it("logs a message newer than it reads without naming a platform, as both roots run it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await consumeQueueMessages([message(newerWebhookBatch, 1).queued], unreadablePorts);
    expect(log.mock.calls).toContainEqual([
      "a webhook batch newer than this release reads at attempt 1",
    ]);
    expect(log.mock.calls.flat().join("\n")).not.toMatch(/Worker|Node/);
  });

  it("does nothing with an empty batch, reading no port", async () => {
    await expect(consumeQueueMessages([], unreadablePorts)).resolves.toBeUndefined();
  });
});
