// SPDX-License-Identifier: AGPL-3.0-only
import { SEND_EVENT_WINDOW_MS } from "@customer-lite/core";
import { describe, expect, it, vi } from "vitest";
import {
  api,
  DAY_MS,
  messagesOf,
  passTime,
  seedIsolationFixture,
  setUpSignupFlow,
  waitForDelivery,
} from "./fixture";
import { raisedAlerts } from "./worker";

// Operator alerts through the Worker (ADR 0038): the ProjectDO hands the alert
// occurrences of real delivery outcomes to the `operatorAlerts` the composition
// root was given, and only an accepted message whose Send event never arrives
// through the provider webhook alerts. Alerts are handed over from the alarm.

describe("operator alerts through the Worker", () => {
  it("raises an unavailable provider's outcome, and a missing Send event only for the send without one", async () => {
    const { p1 } = await seedIsolationFixture();
    await setUpSignupFlow(p1, "ada");
    const paused = await api(p1, "PUT", "/api/customers/bob", {
      email: "unavailable+bob@example.test",
      attributes: { plan: "trial" },
    });
    expect(paused.status).toBe(200);
    const silent = await api(p1, "PUT", "/api/customers/carol", {
      email: "silent+carol@example.test",
      attributes: { plan: "trial" },
    });
    expect(silent.status).toBe(200);
    for (const customerId of ["ada", "bob", "carol"]) {
      const event = await api(p1, "POST", "/api/events", { customerId, name: "signup" });
      expect(event.status).toBe(200);
    }
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    // Carol's send is recorded before the clock moves past her Send event window below.
    await vi.waitFor(
      async () => {
        const [message] = await messagesOf(p1, "bob");
        expect(message).toMatchObject({ state: "queued", reason: "unavailable" });
        expect((await messagesOf(p1, "carol"))[0]).toMatchObject({ state: "accepted" });
      },
      { timeout: 10_000, interval: 50 },
    );
    const [bob] = await messagesOf(p1, "bob");
    const [carol] = await messagesOf(p1, "carol");
    const ofProject = () => raisedAlerts.filter((a) => a.projectId === p1.projectId);
    await vi.waitFor(async () => {
      // The alarm hands the occurrences over; the test clock does not fire it by itself.
      await passTime(p1, 0);
      expect(ofProject().map((a) => [a.messageId, a.incident])).toEqual([
        [
          bob!.id,
          expect.objectContaining({
            provider: "fake",
            condition: "queued:provider_unavailable",
            providerReason: "fake_sending_paused",
          }),
        ],
      ]);
    });

    // Past the Send event window, only carol's message raises: ada's Send event arrived.
    await passTime(p1, SEND_EVENT_WINDOW_MS);
    await passTime(p1, 0);
    const missing = ofProject().filter(
      (a) => a.incident.condition === "accepted:send_event_missing",
    );
    expect(missing.map((a) => a.messageId)).toEqual([carol!.id]);
  });
});
