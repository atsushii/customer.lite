// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookBatchJob, WebhookQueue } from "@customer-lite/core";

/** The error of a send while the installation has no `webhooks` queue bound. */
export class WebhookQueueUnboundError extends Error {
  override name = "WebhookQueueUnboundError";
  constructor() {
    super("the WEBHOOKS queue is not bound");
  }
}

/**
 * The `webhooks` queue (ADR 0059) on Cloudflare Queues: one send is one `sendBatch`, one message
 * per batch. Without a binding every send rejects, so the store keeps its rows, holds them back,
 * and drops them at 28 hours, and the actions answer `webhooks_unavailable`.
 */
export function createQueueWebhookQueue(queue: Queue<WebhookBatchJob> | undefined): WebhookQueue {
  return {
    async send(batches) {
      if (queue === undefined) throw new WebhookQueueUnboundError();
      if (batches.length > 0) await queue.sendBatch(batches.map((body) => ({ body })));
    },
  };
}
