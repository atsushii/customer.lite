// SPDX-License-Identifier: AGPL-3.0-only
import type { OutgoingEmail, RawWebhookRequest } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { describeEmailProvider, type ContractSendScenario } from "@customer-lite/testing-contracts";
import { createFakeEmailProvider } from "../src/index";

const recipientPrefix = {
  accepted: "",
  rejected_retryable: "retry+",
  rejected_permanent: "reject+",
  unavailable: "unavailable+",
  lost_response: "unknown+",
} satisfies Record<ContractSendScenario, string>;

describeEmailProvider("fake", () => {
  const webhooks: RawWebhookRequest[] = [];
  const sent: OutgoingEmail[] = [];
  const fake = createFakeEmailProvider({
    webhookSecret: "fake-contract-secret",
    clock: new ManualClock(1_000),
    postWebhook: async (w) => void webhooks.push(w),
    waitUntil: () => {},
    onSend: ({ email }) => sent.push(email),
  });
  let calls = 0;
  return {
    // The fake has no network: each call of send is one request to it.
    provider: {
      ...fake,
      send: (email, tags, context) => {
        calls += 1;
        return fake.send(email, tags, context);
      },
    },
    arrange: (scenario) => ({
      to: `${recipientPrefix[scenario]}ada@example.test`,
      from: "team@example.test",
      subject: "Hi",
      text: "Hello",
    }),
    providerCalls: () => calls,
    // The tags the fake received are the ones it echoes in its events.
    lastTags: () => webhooks.flatMap((w) => fake.normalizeEvents(w.body)).at(-1)?.tags ?? null,
    lastHeaders: () => {
      const email = sent.at(-1);
      return email === undefined ? null : { ...email.headers };
    },
    lastParts: () => {
      const email = sent.at(-1);
      return email === undefined ? null : { text: email.text, html: email.html ?? null };
    },
    secrets: ["fake-contract-secret"],
  };
});
