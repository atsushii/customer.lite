// SPDX-License-Identifier: AGPL-3.0-only
import type { DeliveryJob, DeliveryQueue } from "@customer-lite/core";

export function createQueueDeliveryQueue(queue: Queue<DeliveryJob>): DeliveryQueue {
  return {
    async send(jobs) {
      if (jobs.length > 0) await queue.sendBatch(jobs.map((body) => ({ body })));
    },
  };
}
