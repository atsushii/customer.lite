// SPDX-License-Identifier: AGPL-3.0-only
import { createDurableObjectProjectExecutor } from "@customer-lite/adapter-cloudflare";
import type { ProjectCommands } from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  callAction,
  makeLive,
  messagesOf,
  passTime,
  seedIsolationFixture,
  waitForDelivery,
  type Surface,
} from "./fixture";
import { clock } from "./worker";

describe.each<Surface>(["rest", "mcp"])("one-time saved audience over %s", (surface) => {
  it.each(["scheduled", "sending", "completed"])(
    "cancels a %s occurrence without delivering mail",
    async (stage) => {
      const { p1 } = await seedIsolationFixture();
      const call = (name: string, input: Record<string, unknown>) =>
        callAction(surface, p1, name, input);
      const id = "cancel-once";
      const fireAt = Math.ceil(clock.now() / 60000) * 60000 + 120000;
      const at = new Date(fireAt).toISOString().slice(0, 16);
      await call("customers.upsert", { id: "member", email: "member@example.test" });
      expect(
        await call("workflows.upsert", {
          id,
          name: "Cancel me",
          definition: {
            trigger: { type: "once", at, timezone: "UTC", recipients: { customers: ["member"] } },
            steps: [
              ...(stage === "completed" ? [{ id: "later", type: "delay", seconds: 60 }] : []),
              {
                id: "mail",
                type: "send_email",
                from: "team@example.test",
                subject: "Hello",
                body: "Hello",
              },
            ],
          },
        }),
      ).toMatchObject({ ok: true });
      await makeLive(p1, id, surface);
      if (stage !== "scheduled") {
        clock.set(fireAt);
        // Run just the selection transaction, leaving the next alarm for the sending batch.
        const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);
        const scope = scopeForTest(p1.workspaceId, p1.projectId);
        const due = await executor.execute(scope, "listDueWork", {});
        const occurrence = due.items.find((item) => item.kind === "once");
        expect(occurrence).toBeDefined();
        await executor.execute(scope, "processDueItem", { item: occurrence! });
      }
      if (stage === "completed") await passTime(p1, 0);
      expect(await call("workflows.get", { id })).toMatchObject({
        body: { schedule: { status: stage } },
      });
      expect(await call("workflows.cancelSchedule", { id, version: 2 })).toMatchObject({
        ok: false,
        body: { error: { code: "conflict" } },
      });
      for (let retry = 0; retry < 2; retry++) {
        expect(await call("workflows.cancelSchedule", { id, version: 1 })).toMatchObject({
          ok: true,
          body: { status: "cancelled" },
        });
      }
      const history = await call("changes.list", { limit: 100 });
      expect(
        history.body.changes.filter((change: { kind: string }) => change.kind === "stopped"),
      ).toHaveLength(1);
      await passTime(p1, fireAt + 60000 - clock.now());
      for (let i = 0; i < 3; i++) await passTime(p1, 0);
      expect(await call("workflows.get", { id })).toMatchObject({
        body: { status: "stopped", schedule: { status: "cancelled" } },
      });
      expect(await messagesOf(p1, "member")).toEqual([]);
    },
    30000,
  );

  it("uses typed customer attributes, shows exclusions, and delivers once at the chosen time", async () => {
    const { p1 } = await seedIsolationFixture();
    const call = (name: string, input: Record<string, unknown>) =>
      callAction(surface, p1, name, input);
    for (const [id, location, count] of [
      ["eligible", "japan", 3],
      ["unsub", "japan", 7],
      ["small", "japan", 1],
      ["elsewhere", "nz", 8],
      ["text", "japan", "3"],
    ] as const) {
      expect(
        await call("customers.upsert", {
          id,
          email: id + "@example.test",
          attributes: { location, count },
        }),
      ).toMatchObject({ ok: true });
    }
    await call("customers.unsubscribe", { id: "unsub" });
    const a = await call("audiences.create", {
      name: "Japanese repeat customers",
      idempotencyKey: "jp",
      condition: {
        all: [
          { attribute: "location", operator: "equals", value: "japan" },
          { attribute: "count", operator: "gte", value: 3 },
        ],
      },
    });
    expect(a).toMatchObject({ ok: true });
    const recipients = { inAudience: a.body.id };
    expect(await call("audiences.preview", { recipients })).toMatchObject({
      ok: true,
      body: {
        matching: 2,
        eligible: 1,
        matches: expect.arrayContaining([
          { id: "eligible", exclusions: [] },
          { id: "unsub", exclusions: ["unsubscribed"] },
        ]),
      },
    });
    const fireAt = Math.ceil(clock.now() / 60000) * 60000 + 120000;
    const at = new Date(fireAt + 9 * 3600000).toISOString().slice(0, 16);
    const id = "scheduled-mail";
    expect(
      await call("workflows.upsert", {
        id,
        name: "Scheduled mail",
        definition: {
          trigger: { type: "once", at, timezone: "Asia/Tokyo", recipients },
          steps: [
            {
              id: "mail",
              type: "send_email",
              from: "team@example.test",
              subject: "Welcome",
              body: "Hello",
            },
          ],
        },
      }),
    ).toMatchObject({ ok: true });
    const activation = await call("workflows.activate", { id });
    expect(activation).toMatchObject({
      ok: true,
      body: { preview: { recipients: { localTime: at, timezone: "Asia/Tokyo" } } },
    });
    expect(activation.body.preview.recipients).not.toHaveProperty("recipientCap");
    await makeLive(p1, id, surface);
    expect(await messagesOf(p1, "eligible")).toEqual([]);
    await passTime(p1, fireAt - clock.now());
    for (let i = 0; i < 4; i++) await passTime(p1, 0);
    await waitForDelivery(p1, "eligible");
    expect(await messagesOf(p1, "eligible")).toHaveLength(1);
    for (const skipped of ["unsub", "small", "elsewhere", "text"])
      expect(await messagesOf(p1, skipped)).toEqual([]);
  }, 30000);
});
