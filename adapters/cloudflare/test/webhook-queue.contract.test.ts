// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookBatchJob } from "@customer-lite/core";
import { describeWebhookQueue } from "@customer-lite/testing-contracts";
import { createQueueWebhookQueue } from "../src/index";

// The Cloudflare Queues sink, over a stand-in producer binding that keeps what `sendBatch` got.

describeWebhookQueue(
  "Cloudflare Queues",
  () => {
    const received: WebhookBatchJob[] = [];
    const queue = {
      send: async () => {
        throw new Error("the sink sends batches with sendBatch");
      },
      sendBatch: async (messages: Iterable<MessageSendRequest<WebhookBatchJob>>) => {
        for (const { body } of messages) received.push(structuredClone(body));
      },
    } as unknown as Queue<WebhookBatchJob>;
    return { queue: createQueueWebhookQueue(queue), received: async () => received };
  },
  () => createQueueWebhookQueue(undefined),
);
