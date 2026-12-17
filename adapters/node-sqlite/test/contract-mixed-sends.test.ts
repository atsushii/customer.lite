// SPDX-License-Identifier: AGPL-3.0-only
import type { AlertOccurrence, DeliveryJob, WebhookBatchJob } from "@customer-lite/core";
import {
  contractDeliveryQueue,
  contractOperatorAlerts,
  contractWebhookQueue,
  expectNoMixedSends,
} from "@customer-lite/testing-contracts";
import { describe, expect, it } from "vitest";

// The contract sinks' check that each send carries one project. An executor takes a throw from a
// send for a queue failure and retries, so a mixed send must be recorded for a suite's check to
// fail the test that made it.

const job = (projectId: string): DeliveryJob => ({
  v: 1,
  kind: "deliver",
  workspaceId: "wsp_mixed",
  projectId,
  messageId: `msg_${projectId}`,
});

describe("the contract sinks' one-project-per-send check", () => {
  it("records a mixed delivery send, which the check then fails on once", async () => {
    const sink: DeliveryJob[] = [];
    await expect(contractDeliveryQueue(sink).send([job("prj_a"), job("prj_b")])).rejects.toThrow(
      "contract: a send mixed projects",
    );
    expect(sink).toEqual([]);
    expect(expectNoMixedSends).toThrow("contract sends that mixed projects");
    expect(expectNoMixedSends).not.toThrow();
  });

  it("records a mixed webhooks send and a mixed raise", async () => {
    const batch = (projectId: string) => ({ projectId }) as WebhookBatchJob;
    const occurrence = (projectId: string) => ({ projectId }) as AlertOccurrence;
    await expect(contractWebhookQueue([]).send([batch("prj_a"), batch("prj_b")])).rejects.toThrow();
    await expect(
      contractOperatorAlerts([]).raise([occurrence("prj_a"), occurrence("prj_b")]),
    ).rejects.toThrow();
    expect(expectNoMixedSends).toThrow("contract sends that mixed projects");
  });

  it("passes one project's sends, and an empty one", async () => {
    const sink: DeliveryJob[] = [];
    await contractDeliveryQueue(sink).send([job("prj_a"), job("prj_a")]);
    await contractDeliveryQueue(sink).send([]);
    expect(sink).toHaveLength(2);
    expect(expectNoMixedSends).not.toThrow();
  });
});
