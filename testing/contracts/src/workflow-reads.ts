// SPDX-License-Identifier: AGPL-3.0-only
import { SEND_APPROVAL_LIFETIME_MS, type WorkflowDefinition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// The workflow read actions (workflows.list, workflows.get, workflows.listVersions,
// workflows.getVersion) through the registry, on every executor: each reads only
// the project of its scope, and reports the approval the latest version awaits
// as sendApprovals.get reports it.

function sending(subject: string, event = "signup"): WorkflowDefinition {
  return {
    trigger: { type: "event", event },
    steps: [{ id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hello" }],
  };
}

const notSending = (event = "signup"): WorkflowDefinition => ({
  trigger: { type: "event", event },
  steps: [{ id: "end", type: "exit" }],
});

interface Summary {
  id: string;
  latestVersion: number;
  liveVersion: number | null;
  trigger: { type: string; event: string };
  sendsEmail: boolean;
  pendingApproval: { id: string; status: string; version: number } | null;
}

export function describeWorkflowReads(harness: () => ProjectExecutorHarness): void {
  describe("workflow reads", () => {
    const setUp = async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const client = approvalClient(h, scope, { approvalRequired: true });
      const save = (id: string, definition: WorkflowDefinition, name = "Welcome") =>
        client.call("workflows.upsert", { id, name, definition });
      const list = async (input: Record<string, unknown> = {}) =>
        ((await client.call("workflows.list", input)) as { workflows: Summary[] }).workflows;
      const get = (id: string) =>
        client.call("workflows.get", { id }) as Promise<{
          latestVersion: number;
          definition: WorkflowDefinition;
          pendingApproval: Record<string, unknown> | null;
        }>;
      return { h, scope, client, save, list, get };
    };

    it("searches literal name fragments within the project before limiting results", async () => {
      const { client, save } = await setUp();
      await save("one", notSending(), "Sale_20%!");
      await save("two", notSending(), "SALE_20%!");
      await save("similar", notSending(), "SaleX20 big");
      expect(await client.call("workflows.search", { query: "_20%!", limit: 1 })).toMatchObject({
        workflows: [{ id: expect.stringMatching(/^(one|two)$/) }],
        hasMore: true,
      });
      expect(await client.call("workflows.search", { query: "sale_20%!" })).toMatchObject({
        workflows: [expect.any(Object), expect.any(Object)],
        hasMore: false,
      });
    });

    it("pages workflows across tied creation times without crossing project scope", async () => {
      const t = await setUp();
      for (const id of ["alpha", "beta", "gamma"]) await t.save(id, notSending());
      const first = (await t.client.call("workflows.list", { limit: 2, order: "created" })) as {
        workflows: Summary[];
        nextCursor: string;
      };
      expect(first.workflows.map((w) => w.id)).toEqual(["gamma", "beta"]);
      expect(typeof first.nextCursor).toBe("string");
      t.h.clock.advance(1000);
      await t.save("alpha", notSending("updated"));
      const other = approvalClient(t.h, t.h.newProject(), { approvalRequired: true });
      expect(
        await other.call("workflows.list", {
          limit: 2,
          order: "created",
          cursor: first.nextCursor,
        }),
      ).toEqual({
        workflows: [],
        nextCursor: null,
      });
      const last = (await t.client.call("workflows.list", {
        limit: 2,
        order: "created",
        cursor: first.nextCursor,
      })) as { workflows: Summary[]; nextCursor: null };
      expect(last.workflows.map((w) => w.id)).toEqual(["alpha"]);
      expect(last.nextCursor).toBeNull();
    });

    it("lists the project's workflows, the most recently updated first, up to the limit", async () => {
      const t = await setUp();
      await t.save("first", notSending("a"));
      t.h.clock.advance(1_000);
      await t.save("second", notSending("b"));
      t.h.clock.advance(1_000);
      await t.save("third", notSending("c"));
      t.h.clock.advance(1_000);
      // A new version updates the workflow, so it moves to the top, with the new version's trigger.
      await t.save("first", notSending("a2"));

      expect((await t.list()).map((w) => [w.id, w.trigger.event, w.latestVersion])).toEqual([
        ["first", "a2", 2],
        ["third", "c", 1],
        ["second", "b", 1],
      ]);
      expect((await t.list({ limit: 2 })).map((w) => w.id)).toEqual(["first", "third"]);
      expect(await t.list()).toEqual([
        expect.objectContaining({ id: "first", status: "draft", liveVersion: null }),
        expect.anything(),
        expect.anything(),
      ]);
    });

    it("lists workflows updated at the same time by ID, descending, also across the limit", async () => {
      const t = await setUp();
      for (const id of ["b", "c", "a"]) await t.save(id, notSending());
      expect((await t.list()).map((w) => w.id)).toEqual(["c", "b", "a"]);
      expect((await t.list({ limit: 2 })).map((w) => w.id)).toEqual(["c", "b"]);
    });

    it("tells whether the latest version sends email", async () => {
      const t = await setUp();
      await t.save("quiet", notSending());
      t.h.clock.advance(1_000);
      await t.save("mailer", sending("v1"));
      expect((await t.list()).map((w) => [w.id, w.sendsEmail])).toEqual([
        ["mailer", true],
        ["quiet", false],
      ]);
      // Of the latest version only: a mailer whose v2 sends nothing reads as not sending.
      t.h.clock.advance(1_000);
      await t.save("mailer", notSending());
      expect((await t.list())[0]).toMatchObject({ id: "mailer", sendsEmail: false });
    });

    it("lists nothing of another project, and gets none of its workflows or versions", async () => {
      const t = await setUp();
      await t.save("welcome", notSending());
      const other = approvalClient(t.h, t.h.newProject());
      expect(await other.call("workflows.list", {})).toEqual({ workflows: [] });
      for (const [name, input] of [
        ["workflows.get", { id: "welcome" }],
        ["workflows.listVersions", { id: "welcome" }],
        ["workflows.getVersion", { id: "welcome", version: 1 }],
      ] as const) {
        await expect(other.call(name, input), name).rejects.toMatchObject({ code: "not_found" });
      }
    });

    it("gets the latest definition, and not_found for an unknown workflow", async () => {
      const t = await setUp();
      await t.save("welcome", notSending());
      await t.save("welcome", sending("v2"));
      expect(await t.get("welcome")).toMatchObject({
        id: "welcome",
        latestVersion: 2,
        liveVersion: null,
        definition: sending("v2"),
        pendingApproval: null,
      });
      await expect(t.get("unknown")).rejects.toMatchObject({ code: "not_found" });
    });

    it("reports the approval the latest version awaits as sendApprovals.get does, and none once it is not pending", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      expect((await t.list())[0]!.pendingApproval).toBeNull();

      const requested = await t.client.activate("welcome");
      const approval = await t.client.get(requested.sendApproval.id);
      expect(approval).toMatchObject({ status: "pending", version: 1 });
      expect((await t.get("welcome")).pendingApproval).toEqual(approval);
      expect((await t.list())[0]!.pendingApproval).toEqual(approval);

      // Expired: no longer pending, so none is reported.
      t.h.clock.advance(SEND_APPROVAL_LIFETIME_MS);
      expect(await t.client.get(requested.sendApproval.id)).toMatchObject({ status: "expired" });
      expect((await t.get("welcome")).pendingApproval).toBeNull();
      expect((await t.list())[0]!.pendingApproval).toBeNull();

      // Superseded: a pending approval of v2 reads as none once v3 is saved.
      await t.save("welcome", sending("v2"));
      const second = await t.client.activate("welcome");
      expect((await t.get("welcome")).pendingApproval).toMatchObject({ version: 2 });
      await t.save("welcome", sending("v3"));
      expect(await t.client.get(second.sendApproval.id)).toMatchObject({ status: "superseded" });
      expect((await t.get("welcome")).pendingApproval).toBeNull();
      expect((await t.list())[0]!.pendingApproval).toBeNull();

      // Approved: v3 is live and awaits nothing.
      const third = await t.client.activate("welcome");
      await t.client.decide(third.approvalLink!);
      expect(await t.get("welcome")).toMatchObject({ liveVersion: 3, pendingApproval: null });
      expect((await t.list())[0]).toMatchObject({ liveVersion: 3, pendingApproval: null });
    });

    it("lists a workflow's versions, the newest first, up to the limit, and not_found for an unknown workflow", async () => {
      const t = await setUp();
      await t.save("welcome", notSending());
      t.h.clock.advance(1_000);
      await t.save("welcome", sending("v2"));
      t.h.clock.advance(1_000);
      await t.save("welcome", sending("v3"));
      const v1 = await t.client.call("workflows.getVersion", { id: "welcome", version: 1 });

      const { versions } = (await t.client.call("workflows.listVersions", { id: "welcome" })) as {
        versions: Array<Record<string, unknown>>;
      };
      expect(versions.map((v) => [v.version, v.sendsEmail])).toEqual([
        [3, true],
        [2, true],
        [1, false],
      ]);
      const { definition: _, ...v1Summary } = v1 as Record<string, unknown>;
      expect(versions[2]).toEqual(v1Summary);
      expect(versions[0]!.createdAt).toBe((versions[2]!.createdAt as number) + 2_000);
      expect(versions[0]!.definitionHash).toMatch(/^[0-9a-f]{64}$/);
      expect(versions[0]!.definitionHash).not.toBe(versions[1]!.definitionHash);

      const limited = await t.client.call("workflows.listVersions", { id: "welcome", limit: 1 });
      expect(limited).toEqual({ versions: [versions[0]] });
      await expect(
        t.client.call("workflows.listVersions", { id: "unknown" }),
      ).rejects.toMatchObject({ code: "not_found" });
    });

    it("gets a version's definition, and not_found for an unknown version or workflow", async () => {
      const t = await setUp();
      await t.save("welcome", notSending());
      await t.save("welcome", sending("v2"));
      expect(await t.client.call("workflows.getVersion", { id: "welcome", version: 1 })).toEqual({
        workflowId: "welcome",
        version: 1,
        definitionHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        sendsEmail: false,
        definition: notSending(),
        createdAt: t.h.clock.now(),
      });
      expect(
        await t.client.call("workflows.getVersion", { id: "welcome", version: 2 }),
      ).toMatchObject({ version: 2, sendsEmail: true, definition: sending("v2") });
      for (const input of [
        { id: "welcome", version: 3 },
        { id: "unknown", version: 1 },
      ]) {
        await expect(t.client.call("workflows.getVersion", input)).rejects.toMatchObject({
          code: "not_found",
        });
      }
    });
  });
}
