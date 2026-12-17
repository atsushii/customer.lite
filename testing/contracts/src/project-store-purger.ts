// SPDX-License-Identifier: AGPL-3.0-only
import {
  PROJECT_STORE_PURGED,
  PROJECT_STORE_SCOPE_MISMATCH,
  WEBHOOK_BATCH_WAIT_MS,
  type ProjectStorePurger,
} from "@customer-lite/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import { expectNoMixedSends } from "./faults";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";
import { attempt, contractAlertFaults, queuedMessages } from "./operator-alerts";

/** The executor's harness, with the target's purger of the same stores. */
export type ProjectStorePurgerHarness = ProjectExecutorHarness & { purger: ProjectStorePurger };

const ALERT_CONDITION = "queued:provider_unavailable";

const replica = {
  version: 9,
  providerTenant: null,
  providerRegion: null,
  verifiedDomains: [],
  workspaceState: "open" as const,
};

// A project store purged by ADR 0064's step 1: everything goes, and the store keeps only its
// tombstone, which every later entry checks before it runs or writes anything. A sender replica is
// answered as applied, so the operator's clearing of the domains is not refused; every other
// command is refused, and a wake does nothing.

export function describeProjectStorePurger(
  name: string,
  harness: () => ProjectStorePurgerHarness,
): void {
  describe(`ProjectStorePurger contract: ${name}`, () => {
    afterEach(expectNoMixedSends);
    // A send after the last test, from an alarm or a drain no test waited for.
    afterAll(expectNoMixedSends);

    async function purgedStore() {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
      await h.executor.execute(scope, "contractScheduleWake", { at: h.clock.now() });
      expect(await h.storedText(scope)).toContain("c1@example.test");
      await h.purger.purge(scope, 1_000);
      return { h, scope };
    }

    it("deletes everything the store held", async () => {
      const { h, scope } = await purgedStore();
      const stored = await h.storedText(scope);
      expect(stored).not.toContain("c1@example.test");
      expect(stored).not.toContain('"c1"');
    });

    it("purges a project while its scheduled recipients are frozen for delivery", async () => {
      const h = harness();
      const scope = h.newProject();
      h.clock.advance(3_600_000);
      const fireAt = Math.ceil(h.clock.now() / 60000) * 60000 + 60000;
      const api = approvalClient(h, scope);
      await h.executor.execute(scope, "upsertCustomer", {
        id: "frozen_member",
        email: "member@example.test",
      });
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      await api.save("one_time", {
        trigger: {
          type: "once",
          at: new Date(fireAt).toISOString().slice(0, 16),
          timezone: "UTC",
          recipients: { customers: ["frozen_member"] },
        },
        steps: [
          {
            id: "mail",
            type: "send_email",
            from: "team@example.test",
            subject: "Hello",
            body: "Hello",
          },
        ],
      });
      await api.activate("one_time");
      h.clock.set(fireAt);
      const { items } = await h.executor.execute(scope, "listDueWork", {});
      await h.executor.execute(scope, "processDueItem", { item: items[0]! });
      expect(await api.call("workflows.get", { id: "one_time" })).toMatchObject({
        schedule: { status: "sending", selected: 1 },
      });
      await h.purger.purge(scope, fireAt);
      expect(await h.storedText(scope)).not.toContain("frozen_member");
      await h.fireWake(scope);
      expect((await h.deliveredJobs()).filter((job) => job.projectId === scope.projectId)).toEqual(
        [],
      );
      await expect(
        h.executor.execute(scope, "getCustomer", { id: "frozen_member" }),
      ).rejects.toThrow(PROJECT_STORE_PURGED);
    });

    it("answers a sender replica as applied and refuses every other command, storing nothing", async () => {
      const { h, scope } = await purgedStore();
      const before = await h.storedText(scope);
      expect(await h.executor.execute(scope, "replaceSenderReplica", replica)).toEqual({
        applied: true,
      });
      await expect(h.executor.execute(scope, "getCustomer", { id: "c1" })).rejects.toThrow(
        PROJECT_STORE_PURGED,
      );
      await expect(
        h.executor.execute(scope, "upsertCustomer", { id: "c2", email: "c2@example.test" }),
      ).rejects.toThrow(PROJECT_STORE_PURGED);
      expect(await h.storedText(scope)).toBe(before);
    });

    it("does nothing at a wake, even one that was due before the purge", async () => {
      const { h, scope } = await purgedStore();
      const before = await h.storedText(scope);
      const delivered = (await h.deliveredJobs()).length;
      await h.fireWake(scope);
      expect(await h.storedText(scope)).toBe(before);
      // A purged store's wake sends nothing at all, of any project. Read unfiltered: on the
      // Durable Object target the sink is shared, but by this suite the shared clock is far past
      // real time, so the executor suite's early alarms (#522) have fired and none comes due.
      expect((await h.deliveredJobs()).slice(delivered)).toEqual([]);
    });

    it("deletes a webhook row and an alert occurrence pending at the purge, and its wake hands neither over", async () => {
      const h = harness();
      const scope = h.newProject();
      const [messageId] = await queuedMessages(h, scope);
      const eventId = "mev_pending_at_purge";
      // The alerts fail until the purge, so the occurrence is still in the store when it runs.
      contractAlertFaults.set(scope.projectId, 100);
      try {
        await attempt(h, scope, messageId!, {
          status: "unavailable",
          providerReason: "sending_paused",
        });
        // Written now, the row is not due before the batch wait, so no wake hands it over yet.
        await h.executor.execute(scope, "contractWebhookRows", {
          endpointId: "whk_pending_at_purge",
          count: 1,
          event: {
            id: eventId,
            type: "message.delivered",
            at: h.clock.now(),
            messageId: messageId!,
            engagement: null,
            linkIndex: null,
            reason: null,
          },
        });
        const pending = await h.storedText(scope);
        expect(pending).toContain(eventId);
        // The occurrence's condition: no other row holds it.
        expect(pending).toContain(ALERT_CONDITION);
        await h.purger.purge(scope, h.clock.now());
      } finally {
        contractAlertFaults.delete(scope.projectId);
      }
      const stored = await h.storedText(scope);
      expect(stored).not.toContain(eventId);
      expect(stored).not.toContain(ALERT_CONDITION);
      // Without the purge this wake hands both over: the batch wait has passed and the alerts no
      // longer fail. On every target it stops at the purged store, so the checks above, not these,
      // are what show the purge deleted them.
      h.clock.advance(WEBHOOK_BATCH_WAIT_MS);
      await h.fireWake(scope);
      const ofProject = <T extends { projectId: string }>(items: T[]) =>
        items.filter((item) => item.projectId === scope.projectId);
      expect(ofProject((await h.webhookSends()).flat())).toEqual([]);
      expect(ofProject(await h.raisedAlerts())).toEqual([]);
    });

    it("changes nothing when repeated", async () => {
      const { h, scope } = await purgedStore();
      const once = await h.storedText(scope);
      await h.purger.purge(scope, 2_000);
      expect(await h.storedText(scope)).toBe(once);
    });

    it("purges a store that never ran a command, which then takes a replica and refuses the rest", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.purger.purge(scope, 1_000);
      // The operator's clearing in step 2 reaches a project that never ran anything this way.
      expect(await h.executor.execute(scope, "replaceSenderReplica", replica)).toEqual({
        applied: true,
      });
      await expect(h.executor.execute(scope, "getCustomer", { id: "c1" })).rejects.toThrow(
        PROJECT_STORE_PURGED,
      );
    });

    it("refuses a scope that pairs the project with another workspace, and purges nothing", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
      const before = await h.storedText(scope);
      await expect(
        h.purger.purge({ ...scope, workspaceId: `${scope.workspaceId}_other` }, 1_000),
      ).rejects.toMatchObject({ message: PROJECT_STORE_SCOPE_MISMATCH });
      expect(await h.storedText(scope)).toBe(before);
    });

    it("leaves another project's store as it was", async () => {
      const h = harness();
      const purged = h.newProject();
      const kept = h.newProject();
      for (const scope of [purged, kept]) {
        await h.executor.execute(scope, "upsertCustomer", { id: "c1", email: "c1@example.test" });
      }
      const before = await h.storedText(kept);
      await h.purger.purge(purged, 1_000);
      expect(await h.storedText(kept)).toBe(before);
      expect((await h.executor.execute(kept, "getCustomer", { id: "c1" }))?.email).toBe(
        "c1@example.test",
      );
    });
  });
}
