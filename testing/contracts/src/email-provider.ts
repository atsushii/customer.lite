// SPDX-License-Identifier: AGPL-3.0-only
import type { EmailProvider, OutgoingEmail, SendContext, SendTags } from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The EmailProvider contract (ADR 0009, ADR 0034), run against every email
// adapter: `send` makes exactly one request to the provider and returns exactly
// one outcome, never retries, keeps credentials out of what it returns, and
// attaches the send-time tags.

/** What the provider does with the next send, as each adapter's harness arranges it. */
export const CONTRACT_SEND_SCENARIOS = [
  "accepted",
  "rejected_retryable",
  "rejected_permanent",
  "unavailable",
  /** The provider accepted the message, then the response was lost. */
  "lost_response",
] as const;
export type ContractSendScenario = (typeof CONTRACT_SEND_SCENARIOS)[number];

export interface EmailProviderHarness {
  provider: EmailProvider;
  /** Arranges the provider so that the next send meets `scenario`; returns the email to send. */
  arrange(scenario: ContractSendScenario): OutgoingEmail;
  /** Requests that have reached the provider so far. */
  providerCalls(): number;
  /** The tags the provider received with the latest request; null if none. */
  lastTags(): SendTags | null;
  /** The message headers the provider received with the latest request; null if none. */
  lastHeaders(): Record<string, string> | null;
  /** The text and HTML parts the provider received with the latest request (html null when none); null if no request. */
  lastParts(): { text: string; html: string | null } | null;
  /** Credentials the adapter holds; none may appear in a result. */
  secrets: readonly string[];
}

const expectedStatus = {
  accepted: { status: "accepted" },
  rejected_retryable: { status: "rejected", retryable: true },
  rejected_permanent: { status: "rejected", retryable: false },
  unavailable: { status: "unavailable" },
  lost_response: { status: "unknown" },
} as const satisfies Record<ContractSendScenario, object>;

const tags: SendTags = { projectId: "prj_contract", messageId: "msg_1", attemptId: "att_1" };
const marketing: SendContext = { stream: "marketing", providerTenant: null, providerRegion: null };

export function describeEmailProvider(name: string, makeHarness: () => EmailProviderHarness) {
  describe(`EmailProvider contract: ${name}`, () => {
    for (const scenario of CONTRACT_SEND_SCENARIOS) {
      it(`returns one ${scenario} outcome after exactly one provider request`, async () => {
        const h = makeHarness();
        const result = await h.provider.send(h.arrange(scenario), tags, marketing);
        expect(result).toMatchObject(expectedStatus[scenario]);
        expect(h.providerCalls()).toBe(1);
        if (result.status === "accepted") {
          expect(result.providerMessageId).not.toBe("");
        } else {
          // A code, never the provider's message text.
          expect(result.providerReason).toMatch(/^[a-z0-9_]+$/);
        }
        for (const secret of h.secrets) expect(JSON.stringify(result)).not.toContain(secret);
      });
    }

    it("attaches the send-time tags to the request", async () => {
      const h = makeHarness();
      await h.provider.send(h.arrange("accepted"), tags, marketing);
      expect(h.lastTags()).toEqual(tags);
    });

    it("passes the email's headers to the provider unchanged, and adds none of its own", async () => {
      const h = makeHarness();
      const headers = {
        "List-Unsubscribe": "<https://app.contract.test/u/prj_contract/msg_1/cl_unsub_t>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      };
      await h.provider.send({ ...h.arrange("accepted"), headers }, tags, marketing);
      expect(h.lastHeaders()).toEqual(headers);
      await h.provider.send(h.arrange("accepted"), tags, marketing);
      expect(h.lastHeaders()).toEqual({});
    });

    it("sends the HTML part beside the text part when the email has one, and only the text otherwise", async () => {
      const h = makeHarness();
      const html = '<p>Hello <a href="https://shop.contract.test/a?b=1&amp;c=2">shop</a></p>';
      await h.provider.send({ ...h.arrange("accepted"), text: "Hello", html }, tags, marketing);
      expect(h.lastParts()).toEqual({ text: "Hello", html });
      await h.provider.send({ ...h.arrange("accepted"), text: "Hello" }, tags, marketing);
      expect(h.lastParts()).toEqual({ text: "Hello", html: null });
    });

    it("sends on either stream, with or without a provider tenant", async () => {
      const h = makeHarness();
      for (const context of [
        { stream: "transactional", providerTenant: null, providerRegion: null },
        { stream: "marketing", providerTenant: "wsp_contract", providerRegion: null },
      ] satisfies SendContext[]) {
        expect(await h.provider.send(h.arrange("accepted"), tags, context)).toMatchObject({
          status: "accepted",
        });
      }
      expect(h.providerCalls()).toBe(2);
    });
  });
}
