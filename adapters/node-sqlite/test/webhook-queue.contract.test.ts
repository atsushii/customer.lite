// SPDX-License-Identifier: AGPL-3.0-only
import type { WebhookBatchJob } from "@customer-lite/core";
import {
  contractWebhookQueue,
  describeWebhookQueue,
  expectNoMixedSends,
} from "@customer-lite/testing-contracts";
import { afterEach } from "vitest";

// node-sqlite has no queue of its own: its composition root injects the sink. This runs the
// sink its contract tests inject, so the outbox contract on node-sqlite rests on a sink that
// keeps the WebhookQueue contract.

// An executor takes a contract send that mixes projects for a queue failure: fail the test here.
afterEach(expectNoMixedSends);

describeWebhookQueue(
  "node-sqlite injected sink",
  () => {
    const sends: WebhookBatchJob[][] = [];
    return { queue: contractWebhookQueue(sends), received: async () => sends.flat() };
  },
  () => ({
    send: async () => {
      throw new Error("no webhooks queue is wired");
    },
  }),
);
