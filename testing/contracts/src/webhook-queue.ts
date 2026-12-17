// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookBatchJob, WebhookQueue } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The WebhookQueue contract (ADR 0059): a send hands each batch to the `webhooks` queue as one
// message, unchanged, so the consumer reads exactly what the store wrote; an empty send sends
// nothing; and a sink with no queue behind it rejects every send, so the store keeps its rows.

/** A sink over a stand-in queue, and the messages the queue received. */
export interface WebhookQueueUnderTest {
  queue: WebhookQueue;
  received(): Promise<WebhookBatchJob[]>;
}

const batch = (endpointId: string): WebhookBatchJob => ({
  v: 1,
  kind: "webhook_batch",
  workspaceId: "ws_contract",
  projectId: "prj_contract",
  endpointId,
  events: [
    {
      id: `mev_${endpointId}`,
      type: "message.delivered",
      at: 1,
      messageId: "msg_1",
      engagement: null,
      linkIndex: null,
      reason: null,
    },
  ],
});

export function describeWebhookQueue(
  name: string,
  bound: () => WebhookQueueUnderTest,
  unbound: () => WebhookQueue,
): void {
  describe(`WebhookQueue contract: ${name}`, () => {
    it("sends each batch as one message, unchanged and in order", async () => {
      const sink = bound();
      const batches = [batch("whk_a"), batch("whk_b")];
      await sink.queue.send(batches);
      await sink.queue.send([batch("whk_c")]);
      expect(await sink.received()).toEqual([...batches, batch("whk_c")]);
    });

    it("sends nothing for an empty send", async () => {
      const sink = bound();
      await sink.queue.send([]);
      expect(await sink.received()).toEqual([]);
    });

    it("rejects every send when no queue is bound", async () => {
      await expect(unbound().send([batch("whk_a")])).rejects.toThrow();
    });
  });
}
