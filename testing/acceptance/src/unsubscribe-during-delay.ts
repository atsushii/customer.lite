// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect } from "vitest";
import { checkRegistrar, type ExpectedFailures } from "./expected-failures";
import { acceptanceFixture, DAY_MS } from "./fixture";
import type { AcceptanceHarness } from "./harness";

/** The check's title, by which a root lists it as expected to fail. */
export const CHECK = "walking skeleton: unsubscribing during a delay prevents the send";

/** Milestone check 2: unsubscribing during a delay prevents the send. */
export function describeUnsubscribeDuringDelay(
  harness: AcceptanceHarness,
  expected: ExpectedFailures | null = null,
): void {
  const { it, end } = checkRegistrar(CHECK, expected);
  const { api, messagesOf, passTime, seedIsolationFixture, sentMailOf, setUpSignupFlow } =
    acceptanceFixture(harness);

  describe(CHECK, () => {
    it("rechecks the subscription when the delay ends and records why nothing was sent", async () => {
      const { p1 } = await seedIsolationFixture();
      await setUpSignupFlow(p1, "grace");
      expect(
        (await api(p1, "POST", "/api/events", { customerId: "grace", name: "signup" })).status,
      ).toBe(200);

      // The run is waiting in its delay.
      await passTime(p1, DAY_MS / 2);
      expect(await messagesOf(p1, "grace")).toEqual([]);

      const unsubscribed = await api(p1, "POST", "/api/customers/grace/unsubscribe");
      expect(unsubscribed).toMatchObject({ status: 200, body: { unsubscribed: true } });

      await passTime(p1, DAY_MS);
      const messages = await messagesOf(p1, "grace");
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        state: "skipped",
        reason: "unsubscribed",
        attemptCount: 0,
        attemptId: null,
      });

      await harness.driver.finishStartedDeliveries();
      expect(sentMailOf(p1)).toEqual([]);

      const detail = await api(p1, "GET", `/api/messages/${messages[0]!.id as string}`);
      expect(detail.body.runLog.map((e: { outcome: string }) => e.outcome)).toContain(
        "skipped:unsubscribed",
      );
      expect((await api(p1, "GET", "/api/metrics")).body).toMatchObject({
        billableEmails: 0,
        delivered: 0,
      });
    });
    end();
  });
}
