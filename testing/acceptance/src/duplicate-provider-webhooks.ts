// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, vi } from "vitest";
import { checkRegistrar, type ExpectedFailures } from "./expected-failures";
import { acceptanceFixture, DAY_MS } from "./fixture";
import type { AcceptanceHarness } from "./harness";

/** The check's title, by which a root lists it as expected to fail. */
export const CHECK = "walking skeleton: duplicate provider webhooks do not inflate metrics";

/** Milestone check 4: duplicate provider webhooks do not inflate metrics. */
export function describeDuplicateProviderWebhooks(
  harness: AcceptanceHarness,
  expected: ExpectedFailures | null = null,
): void {
  const { it, end } = checkRegistrar(CHECK, expected);
  const {
    api,
    messagesOf,
    passTime,
    postFakeWebhook,
    seedIsolationFixture,
    setUpSignupFlow,
    waitForDelivery,
  } = acceptanceFixture(harness);

  describe(CHECK, () => {
    it("counts one billable email and one delivery however often the provider repeats its events", async () => {
      const { p1 } = await seedIsolationFixture();
      await setUpSignupFlow(p1, "linus");
      await api(p1, "POST", "/api/events", { customerId: "linus", name: "signup" });
      await passTime(p1, DAY_MS + 1_000);

      // The roots run the fake provider delivering every webhook twice (FAKE_EMAIL_DUPLICATE_WEBHOOKS).
      await waitForDelivery(p1, "linus");
      const expected = {
        billableEmails: 1,
        delivered: 1,
        bounced: 0,
        complained: 0,
        timezone: "UTC",
        report: null,
      };
      await vi.waitFor(async () =>
        expect((await api(p1, "GET", "/api/metrics")).body).toEqual(expected),
      );

      // Replay the provider's events again, as an at-least-once provider may.
      const [message] = await messagesOf(p1, "linus");
      const tags = {
        projectId: p1.projectId,
        messageId: message!.id as string,
        attemptId: message!.attemptId as string,
      };
      const webhook = await harness.fakeProvider.webhook([
        { type: "send", tags },
        { type: "delivered", tags },
      ]);
      for (let i = 0; i < 3; i += 1) {
        expect(await postFakeWebhook(webhook)).toEqual({
          status: 200,
          body: { applied: 0, duplicates: 2, unmatched: 0 },
        });
      }
      expect((await api(p1, "GET", "/api/metrics")).body).toEqual(expected);
    });

    it("rejects provider webhooks with a bad signature before reading them", async () => {
      const webhook = await harness.fakeProvider.webhook([], { signedWith: "not-the-secret" });
      expect((await postFakeWebhook(webhook)).status).toBe(401);
    });
    end();
  });
}
