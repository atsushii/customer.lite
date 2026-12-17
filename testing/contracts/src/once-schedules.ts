// SPDX-License-Identifier: AGPL-3.0-only
import type { MessageListItem, Page, PagePosition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient, linkInMail } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

export function describeOnceSchedules(harness: () => ProjectExecutorHarness): void {
  describe("a scheduled audience email", () => {
    it("refuses a definition that exceeds its stored size limit after pinning", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope);
      await h.executor.execute(scope, "upsertCustomer", { id: "a" });
      const steps = Array.from({ length: 10 }, (_, index) => ({
        id: "mail" + index,
        type: "send_email",
        from: "team@example.test",
        subject: "Hi",
        body: "x".repeat(99_500),
      }));
      const definition = {
        trigger: {
          type: "once",
          at: "2027-01-01T09:00",
          timezone: "UTC",
          recipients: { customers: ["a"] },
        },
        steps,
      };
      const padding = 1_000_000 - JSON.stringify(definition).length;
      for (const step of steps) step.body += "x".repeat(Math.floor(padding / steps.length));
      await expect(api.save("huge", definition)).rejects.toMatchObject({
        code: "validation_error",
      });
    });

    it("round-trips an explicit list privately and replays a version save without another version", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope);
      const run = h.executor.execute.bind(h.executor);
      await run(scope, "upsertCustomer", { id: "private_external_id" });
      const definition = {
        trigger: {
          type: "once",
          at: "2027-01-01T09:00",
          timezone: "UTC",
          recipients: { customers: ["private_external_id"] },
        },
        steps: [{ type: "exit", id: "done" }],
      };
      const saved = await api.save("future", definition);
      expect(saved.definition.trigger).toEqual({
        ...definition.trigger,
        recipients: { customerCount: 1 },
      });
      const edit = {
        id: "future",
        name: "Welcome",
        expectedLatestVersion: 1,
        definition: { ...saved.definition, steps: [{ type: "exit", id: "finished" }] },
      };
      const next = await api.call("workflows.upsert", edit);
      expect(next).toMatchObject({ latestVersion: 2 });
      expect(await api.call("workflows.upsert", edit)).toEqual(next);
      await expect(
        api.call("workflows.upsert", { ...edit, id: "other", expectedLatestVersion: 0 }),
      ).rejects.toMatchObject({ code: "validation_error" });
    });

    it("arms a scheduled send only after the workspace approver sees its audience and approves", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope, {
          approvalRequired: true,
          approvers: [{ id: "admin", email: "admin@example.test" }],
        });
      const run = h.executor.execute.bind(h.executor),
        fireAt = Math.ceil(h.clock.now() / 60_000) * 60_000 + 60_000;
      const at = new Date(fireAt).toISOString().slice(0, 16);
      await run(scope, "upsertCustomer", { id: "listed", email: "listed@example.test" });
      await run(scope, "replaceSenderReplica", verifiedExampleTest);
      await api.save("once", {
        trigger: { type: "once", at, timezone: "UTC", recipients: { customers: ["listed"] } },
        steps: [
          {
            id: "mail",
            type: "send_email",
            from: "team@example.test",
            subject: "Hi",
            body: "Hello",
          },
        ],
      });
      await api.activate("once");
      expect(api.mails[0]?.text).toContain("Audience: 1 selected customer");
      expect(api.mails[0]?.text).toContain("Scheduled: " + at + " (UTC)");
      expect(api.mails[0]?.text).not.toContain("listed@example.test");
      expect(JSON.stringify((await api.view(linkInMail(api.mails[0]!))).body)).not.toContain(
        "customerKeys",
      );
      h.clock.set(fireAt);
      expect((await run(scope, "listDueWork", {})).items).toEqual([]);
      await api.decide(linkInMail(api.mails[0]!));
      expect((await run(scope, "listDueWork", {})).items).toEqual([
        { kind: "once", id: expect.any(String) },
      ]);
    });
    it("dispatches every eligible member above 1,000 exactly once after selection finishes", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope),
        run = h.executor.execute.bind(h.executor);
      const fireAt = Math.ceil(h.clock.now() / 60_000) * 60_000 + 60_000,
        at = new Date(fireAt).toISOString().slice(0, 16);
      const audience = await run(scope, "createAudience", {
        name: "All eligible",
        idempotencyKey: "large-audience",
        condition: { attribute: "member", operator: "exists" },
      });
      if ("error" in audience) throw new Error("fixture audience was refused");
      for (let start = 0; start < 1001; start += 100)
        await run(scope, "contractScheduleMembers", { start, count: Math.min(100, 1001 - start) });
      await run(scope, "replaceSenderReplica", verifiedExampleTest);
      await api.save("once", {
        trigger: { type: "once", at, timezone: "UTC", recipients: { inAudience: audience.id } },
        steps: [
          {
            id: "mail",
            type: "send_email",
            from: "team@example.test",
            subject: "Hi",
            body: "Hello",
          },
        ],
      });
      await api.activate("once");
      h.clock.set(fireAt);
      const due = await run(scope, "listDueWork", {});
      const item = due.items.find((dueItem) => dueItem.kind === "once")!;
      for (let page = 0; page < 11; page++) await run(scope, "processDueItem", { item });
      expect(await api.call("workflows.get", { id: "once" })).toMatchObject({
        schedule: { status: "sending", selected: 1001 },
      });
      expect((await run(scope, "listRuns", { workflowId: "once", limit: 1 })).items).toEqual([]);
      for (let batch = 0; batch < 102; batch++) await run(scope, "processDueItem", { item });
      expect(await api.call("workflows.get", { id: "once" })).toMatchObject({
        schedule: { status: "completed", selected: 1001 },
      });
      const members = new Set<string>();
      let after: PagePosition | null = null;
      do {
        const page: Page<MessageListItem> = await run(scope, "listMessages", { limit: 100, after });
        for (const message of page.items) {
          expect(members.has(message.customerId)).toBe(false);
          members.add(message.customerId);
        }
        after = page.next;
      } while (after);
      expect(members.size).toBe(1001);
      expect(await api.call("workflows.listScheduleFailures", {})).toEqual({
        failures: [],
        nextCursor: null,
      });
    }, 30_000);
    it("shows a saved audience and time before activation, and reports a missed one-time fire", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope, {
          approvalRequired: true,
          approvers: [{ id: "admin", email: "admin@example.test" }],
        });
      const run = h.executor.execute.bind(h.executor);
      const audience = await run(scope, "createAudience", {
        name: "Japan",
        idempotencyKey: "japan",
        condition: { attribute: "location", operator: "equals", value: "japan" },
      });
      if ("error" in audience) throw new Error("fixture audience was refused");
      await run(scope, "replaceSenderReplica", verifiedExampleTest);
      const at = new Date(h.clock.now() + 60_000).toISOString().slice(0, 16);
      await api.save("once", {
        trigger: { type: "once", at, timezone: "UTC", recipients: { inAudience: audience.id } },
        steps: [
          {
            id: "mail",
            type: "send_email",
            from: "team@example.test",
            subject: "Hi",
            body: "Hello",
          },
        ],
      });
      const activation = await api.call("workflows.activate", { id: "once" });
      expect(activation).not.toHaveProperty("preview.recipients.recipientCap");
      expect(activation).toMatchObject({
        preview: {
          recipients: {
            localTime: at,
            timezone: "UTC",
            audience: "Japan (" + audience.id + ")",
          },
        },
      });
      await api.activate("once");
      expect(api.mails[0]?.text).toContain("> Audience: Japan (" + audience.id + ")");
      expect(api.mails[0]?.text).toContain("Eligibility is checked at the scheduled time.");
      expect(api.mails[0]?.text).not.toContain("nobody receives this email");
      const view = await api.view(linkInMail(api.mails[0]!));
      expect(view.body).toMatchObject({ schedule: { audience: "Japan (" + audience.id + ")" } });
      expect(view.body).not.toHaveProperty("schedule.recipientCap");
      await api.decide(linkInMail(api.mails[0]!));
      h.clock.advance(7 * 3_600_000);
      const due = await run(scope, "listDueWork", {});
      await run(scope, "processDueItem", { item: due.items[0]! });
      expect(await api.call("workflows.get", { id: "once" })).toMatchObject({
        schedule: { status: "missed_window", version: 1 },
      });
      expect((await run(scope, "listMessages", { limit: 10 })).items).toEqual([]);
      h.clock.advance(60_000);
      // One store transaction, not 100 saves: on workerd each save is a Durable Object round trip.
      await run(scope, "contractSaveWorkflows", { prefix: "newer_", count: 100 });
      expect(await api.call("workflows.list", {})).not.toMatchObject({
        workflows: expect.arrayContaining([expect.objectContaining({ id: "once" })]),
      });
      expect(await api.call("workflows.listScheduleFailures", {})).toMatchObject({
        failures: [
          {
            workflowId: "once",
            name: "Welcome",
            version: 1,
            status: "missed_window",
            fireAt: expect.any(Number),
          },
        ],
        nextCursor: null,
      });
      const other = approvalClient(h, h.newProject());
      expect(await other.call("workflows.listScheduleFailures", {})).toEqual({
        failures: [],
        nextCursor: null,
      });
    });

    it("cancels a stopped workflow before selecting recipients and never replays a cancelled fire", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope);
      const run = h.executor.execute.bind(h.executor),
        fireAt = Math.ceil(h.clock.now() / 60_000) * 60_000 + 60_000;
      const at = new Date(fireAt).toISOString().slice(0, 16);
      await run(scope, "upsertCustomer", { id: "c", email: "c@example.test" });
      await run(scope, "replaceSenderReplica", verifiedExampleTest);
      await api.save("once", {
        trigger: { type: "once", at, timezone: "UTC", recipients: { customers: ["c"] } },
        steps: [
          {
            id: "mail",
            type: "send_email",
            from: "team@example.test",
            subject: "Hi",
            body: "Hello",
          },
        ],
      });
      await api.activate("once");
      expect(await api.call("workflows.cancelSchedule", { id: "once", version: 1 })).toEqual({
        status: "cancelled",
      });
      h.clock.set(fireAt);
      expect(await api.call("workflows.get", { id: "once" })).toMatchObject({
        schedule: { status: "cancelled" },
      });
      await api.activate("once");
      expect((await run(scope, "listDueWork", {})).items).toEqual([]);
      expect((await run(scope, "listMessages", { limit: 10 })).items).toEqual([]);
    });

    it("resumes cancellation when a single run has more unclaimed messages than one batch", async () => {
      const h = harness();
      const scope = h.newProject();
      const api = approvalClient(h, scope);
      const run = h.executor.execute.bind(h.executor);
      const fireAt = Math.ceil(h.clock.now() / 60000) * 60000 + 60000;
      await run(scope, "upsertCustomer", { id: "member", email: "member@example.test" });
      await run(scope, "replaceSenderReplica", verifiedExampleTest);
      await api.save("mail", {
        trigger: {
          type: "once",
          at: new Date(fireAt).toISOString().slice(0, 16),
          timezone: "UTC",
          recipients: { customers: ["member"] },
        },
        steps: Array.from({ length: 12 }, (_, i) => ({
          type: "send_email",
          id: "mail" + i,
          from: "team@example.test",
          subject: "Hello",
          body: "Hello",
        })),
      });
      await api.activate("mail");
      h.clock.set(fireAt);
      const slot = (await run(scope, "listDueWork", {})).items[0]!;
      await run(scope, "processDueItem", { item: slot });
      await run(scope, "processDueItem", { item: slot });
      await api.call("workflows.cancelSchedule", { id: "mail", version: 1 });
      const pending = (await run(scope, "listMessages", { state: "queued", limit: 20 })).items;
      expect(pending.length).toBeGreaterThan(0);
      expect(pending.length).toBeLessThan(12);
      expect((await run(scope, "listDueWork", {})).items).toContainEqual(slot);
      await h.fireWake(scope);
      const messages = (await run(scope, "listMessages", { limit: 20 })).items;
      expect(messages).toHaveLength(12);
      for (const message of messages)
        expect(message).toMatchObject({ state: "skipped", reason: "workflow_stopped" });
    });

    it("drains stopped waiting runs and unclaimed mail across reactivation without changing provider outcomes", async () => {
      const h = harness();
      const scope = h.newProject();
      const api = approvalClient(h, scope);
      const run = h.executor.execute.bind(h.executor);
      const customers = Array.from({ length: 14 }, (_, i) => "member" + i);
      const fireAt = Math.ceil(h.clock.now() / 60000) * 60000 + 60000;
      const nominal = (instant: number) => new Date(instant).toISOString().slice(0, 16);
      const workflow = (instant: number) => ({
        trigger: {
          type: "once" as const,
          at: nominal(instant),
          timezone: "UTC",
          recipients: { customers },
        },
        steps: [
          {
            type: "send_email" as const,
            id: "mail",
            from: "team@example.test",
            subject: "Hello",
            body: "Hello",
          },
          { type: "delay" as const, id: "later", seconds: 86400 },
          { type: "exit" as const, id: "finish" },
        ],
      });
      await run(scope, "replaceSenderReplica", verifiedExampleTest);
      for (const id of customers)
        await run(scope, "upsertCustomer", { id, email: id + "@example.test" });
      await api.save("mail", workflow(fireAt));
      await api.activate("mail");
      h.clock.set(fireAt);
      const slot = (await run(scope, "listDueWork", {})).items[0]!;
      for (let i = 0; i < 3; i++) await run(scope, "processDueItem", { item: slot });
      const messages = (await run(scope, "listMessages", { limit: 20 })).items;
      expect(messages).toHaveLength(customers.length);
      const claim = (index: number) =>
        run(scope, "claimSend", { messageId: messages[index]!.id, provider: "fake" });
      expect((await claim(0)).status).toBe("claimed");
      for (const [index, result] of [
        [1, { status: "unknown", providerReason: "timeout" }],
        [2, { status: "accepted", providerMessageId: "provider-id" }],
      ] as const) {
        const claimed = await claim(index);
        if (claimed.status !== "claimed") throw new Error("expected a provider attempt");
        await run(scope, "recordOutcome", {
          messageId: messages[index]!.id,
          attemptId: claimed.tags.attemptId,
          tracked: { clicks: false, opens: false },
          result,
        });
      }
      const budget = { messageId: messages[3]!.id, provider: "fake", reserveBudget: true };
      const needed = await run(scope, "claimSend", budget);
      if (needed.status !== "budget_needed") throw new Error("expected a budget hold");
      await run(scope, "claimSend", { ...budget, exhaustedLeaseKey: needed.leaseKey });
      await api.call("workflows.pause", { id: "mail" });
      await claim(4);
      expect(await run(scope, "getMessage", { id: messages[3]!.id })).toMatchObject({
        state: "waiting",
        reason: "plan_limit",
      });
      expect(await run(scope, "getMessage", { id: messages[4]!.id })).toMatchObject({
        state: "waiting",
        reason: "paused",
      });
      await api.call("workflows.cancelSchedule", { id: "mail", version: 1 });
      await api.call("workflows.cancelSchedule", { id: "mail", version: 1 });
      await api.save("mail", workflow(fireAt + 60000));
      await api.activate("mail");
      h.clock.set(fireAt + 60000);
      const replacement = (await run(scope, "listDueWork", {})).items.find(
        (item) => item.kind === "once" && item.id !== slot.id,
      )!;
      // Deliberately run the new activation before the cancelled activation drains its remaining entries.
      for (let i = 0; i < 3; i++) await run(scope, "processDueItem", { item: replacement });
      const messagesAfterRestart = (await run(scope, "listMessages", { limit: 40 })).items;
      expect(messagesAfterRestart.filter((m) => m.workflowVersion === 2)).toHaveLength(
        customers.length,
      );
      for (let i = 0; i < 8; i++) await run(scope, "processDueItem", { item: slot });
      for (const [index, msg] of messages.entries()) {
        const outcome =
          index < 3
            ? { state: ["sending", "unknown", "accepted"][index] }
            : { state: "skipped", reason: "workflow_stopped" };
        expect(await run(scope, "getMessage", { id: msg.id })).toMatchObject(outcome);
      }
      const allRuns = (await run(scope, "listRuns", { workflowId: "mail", limit: 40 })).items;
      const runs = allRuns.filter((r) => r.version === 1);
      expect(allRuns.filter((r) => r.version === 2 && r.status === "waiting")).toHaveLength(
        customers.length,
      );
      expect(runs).toHaveLength(customers.length);
      for (const record of runs)
        expect(record).toMatchObject({ status: "exited", reason: "workflow_stopped" });
      expect(
        (await run(scope, "listDueWork", {})).items.filter((item) => item.kind === "once"),
      ).toEqual([]);
      expect(await api.call("workflows.get", { id: "mail" })).toMatchObject({
        status: "active",
        schedule: { version: 2, status: "completed" },
      });
    });

    it("keeps the frozen recipients and version when the same occurrence is republished mid-batch", async () => {
      const h = harness(),
        scope = h.newProject(),
        api = approvalClient(h, scope);
      const fireAt = Math.ceil(h.clock.now() / 60_000) * 60_000 + 60_000;
      const at = new Date(fireAt).toISOString().slice(0, 16);
      const exec = h.executor.execute.bind(h.executor);
      await exec(scope, "replaceSenderReplica", verifiedExampleTest);
      const customers = Array.from({ length: 12 }, (_, i) => "person" + i);
      for (const id of customers)
        await exec(scope, "upsertCustomer", { id, email: id + "@example.test" });
      async function save(ids: string[], subject: string) {
        return api.call("workflows.upsert", {
          id: "announcement",
          name: "Announcement",
          definition: {
            trigger: { type: "once", at, timezone: "UTC", recipients: { customers: ids } },
            steps: [
              { id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hi" },
            ],
          },
        });
      }
      const first = await save(customers.slice(0, 11), "Original");
      expect(JSON.stringify(first)).not.toContain('"person0"');
      await api.activate("announcement");
      h.clock.set(fireAt);
      const slot = (await exec(scope, "listDueWork", {})).items.find((i) => i.kind === "once")!;
      await exec(scope, "processDueItem", { item: slot });
      await exec(scope, "processDueItem", { item: slot });
      await save(customers.slice(11), "Replacement");
      await api.activate("announcement");
      await exec(scope, "processDueItem", { item: slot });
      await exec(scope, "processDueItem", { item: slot });
      expect((await exec(scope, "listMessages", { limit: 100 })).items).toHaveLength(11);
      expect(
        (await exec(scope, "listMessages", { customerId: "person11", limit: 10 })).items,
      ).toEqual([]);
    });
    it("requires activation, sends at the occurrence, and rechecks unsubscribe before claiming", async () => {
      const h = harness();
      const scope = h.newProject();
      const api = approvalClient(h, scope);
      const exec = h.executor.execute.bind(h.executor);
      h.clock.advance(3_600_000);
      const fireAt = Math.ceil(h.clock.now() / 60_000) * 60_000 + 60_000;
      const at = new Date(fireAt).toISOString().slice(0, 16);
      await exec(scope, "replaceSenderReplica", verifiedExampleTest);
      await exec(scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
      await api.call("workflows.upsert", {
        id: "announcement",
        name: "Announcement",
        definition: {
          trigger: { type: "once", at, timezone: "UTC", recipients: { customers: ["ada"] } },
          steps: [
            {
              type: "send_email",
              id: "mail",
              from: "team@example.test",
              subject: "Announcement",
              body: "Hello",
            },
          ],
        },
      });
      expect(await exec(scope, "listDueWork", {})).toMatchObject({ items: [] });
      await api.activate("announcement");
      expect(await exec(scope, "listDueWork", {})).toMatchObject({ items: [] });
      h.clock.set(fireAt);
      const due = await exec(scope, "listDueWork", {});
      expect(due.items).toHaveLength(1);
      const fire = due.items[0]!;
      for (let attempt = 0; attempt < 4; attempt++)
        await exec(scope, "processDueItem", { item: fire });
      const { items } = await exec(scope, "listMessages", { customerId: "ada", limit: 10 });
      expect(items).toHaveLength(1);
      await exec(scope, "unsubscribeCustomer", { id: "ada" });
      expect(
        await exec(scope, "claimSend", { messageId: items[0]!.id, provider: "fake" }),
      ).toMatchObject({ status: "not_claimable", state: "skipped" });
    });
  });
}
