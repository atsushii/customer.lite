// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, vi } from "vitest";
import { checkRegistrar, type ExpectedFailures } from "./expected-failures";
import { acceptanceFixture, DAY_MS } from "./fixture";
import type { AcceptanceHarness } from "./harness";

/** The check's title, by which a root lists it as expected to fail. */
export const CHECK = "walking skeleton: replaying an event does not send twice";

/** Milestone check 1: replaying an event (same idempotency key) does not send twice. */
export function describeReplay(
  harness: AcceptanceHarness,
  expected: ExpectedFailures | null = null,
): void {
  const { it, end } = checkRegistrar(CHECK, expected);
  const {
    api,
    messagesOf,
    passTime,
    seedIsolationFixture,
    sentMailOf,
    setUpSignupFlow,
    waitForDelivery,
  } = acceptanceFixture(harness);

  describe(CHECK, () => {
    it("signup → delay → condition → email → delivery result, once, however often the event is replayed", async () => {
      const { p1 } = await seedIsolationFixture();
      await setUpSignupFlow(p1, "ada");
      const signup = { customerId: "ada", name: "signup", idempotencyKey: "signup-ada" };

      const first = await api(p1, "POST", "/api/events", signup);
      expect(first).toMatchObject({ status: 200, body: { duplicate: false } });
      // Replays, including concurrent ones, resolve to the original event.
      const replays = await Promise.all(
        [1, 2, 3].map(() => api(p1, "POST", "/api/events", signup)),
      );
      for (const replay of replays) {
        expect(replay).toMatchObject({
          status: 200,
          body: { eventId: first.body.eventId, duplicate: true },
        });
      }
      expect(await messagesOf(p1, "ada")).toEqual([]);

      await passTime(p1, DAY_MS + 1_000);
      await waitForDelivery(p1, "ada");

      // A replay after the send changes nothing either.
      expect((await api(p1, "POST", "/api/events", signup)).body.duplicate).toBe(true);
      await passTime(p1, DAY_MS + 1_000);

      const messages = await messagesOf(p1, "ada");
      expect(messages).toHaveLength(1);
      // The provider was asked once.
      expect(sentMailOf(p1).map((m) => m.email.to)).toEqual(["ada@example.test"]);
      expect(messages[0]).toMatchObject({
        state: "accepted",
        deliveryStatus: "delivered",
        attemptCount: 1,
      });
      await vi.waitFor(async () =>
        expect((await api(p1, "GET", "/api/metrics")).body).toMatchObject({
          billableEmails: 1,
          delivered: 1,
        }),
      );

      const detail = await api(p1, "GET", `/api/messages/${messages[0]!.id as string}`);
      expect(detail.body.runLog.map((e: { outcome: string }) => e.outcome)).toEqual([
        "started",
        "waiting:delay",
        "completed",
        "completed:condition_met",
        "queued",
        "completed",
        "sending",
        "accepted",
      ]);
    });
    end();
  });
}
