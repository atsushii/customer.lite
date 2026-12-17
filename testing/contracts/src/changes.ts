// SPDX-License-Identifier: AGPL-3.0-only
import { CALLER_APPROVER, type WorkflowDefinition } from "@customer-lite/core";
import { encodeCursor } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { approvalClient, type CallAs } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// The project's changes (ADR 0057) through the registry, on every executor: each call that
// changes state records one change, with who made it, in its own transaction; a call that
// changes nothing records none; changes.list pages them newest first, of its project only.

const sending = (subject: string): WorkflowDefinition => ({
  trigger: { type: "event", event: "signup" },
  steps: [{ id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hello" }],
});
const notSending = (event: string): WorkflowDefinition => ({
  trigger: { type: "event", event },
  steps: [{ id: "end", type: "exit" }],
});

interface ChangeView extends Record<string, unknown> {
  id: string;
  kind: string;
  createdAt: number;
  by: Record<string, unknown>;
}

export function describeChanges(harness: () => ProjectExecutorHarness): void {
  describe("changes", () => {
    const setUp = async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      // Approval is on, so its requests and decisions are recorded too.
      const client = approvalClient(h, scope, { approvalRequired: true });
      const save = (id: string, definition: WorkflowDefinition, as?: CallAs, name = "Welcome") =>
        client.call("workflows.upsert", { id, name, definition }, as);
      const changes = async (input: Record<string, unknown> = {}, as?: CallAs) =>
        (await client.call("changes.list", input, as)) as {
          changes: ChangeView[];
          nextCursor: string | null;
        };
      const kinds = async () => (await changes()).changes.map((c) => c.kind);
      return { h, scope, client, save, changes, kinds };
    };

    it("records each saved version with the key that saved it, and nothing for a rename or a repeat", async () => {
      const t = await setUp();
      await t.save("welcome", notSending("signup"));
      t.h.clock.advance(1_000);
      await t.save("welcome", notSending("signup"));
      await t.save("welcome", notSending("signup"), undefined, "Renamed");
      t.h.clock.advance(1_000);
      await t.save("welcome", notSending("signed_up"), { keyId: "key_other" });

      const { changes } = await t.changes();
      expect(changes).toEqual([
        expect.objectContaining({
          kind: "version_saved",
          workflowId: "welcome",
          version: 2,
          by: { kind: "project_key", id: "key_other" },
        }),
        expect.objectContaining({
          kind: "version_saved",
          workflowId: "welcome",
          version: 1,
          by: { kind: "project_key", id: "key_contract" },
        }),
      ]);
      expect(changes[0]!.id).toMatch(/^chg_/);
      expect(changes[0]!.createdAt).toBe(changes[1]!.createdAt + 2_000);
    });

    it("records a version saved by a session as its user, and by an MCP grant as the grant and its user", async () => {
      const t = await setUp();
      await t.save("by-user", notSending("a"), { userId: "usr_ann" });
      await t.save("by-grant", notSending("b"), { grantId: "grt_1", userId: "usr_ann" });
      const by = (await t.changes()).changes.map((c) => [c.workflowId, c.by]);
      expect(by).toEqual(
        expect.arrayContaining([
          ["by-user", { kind: "user", id: "usr_ann" }],
          ["by-grant", { kind: "grant", id: "grt_1", userId: "usr_ann" }],
        ]),
      );
    });

    it("records an activation and then a publication of a version that sends nothing", async () => {
      const t = await setUp();
      const step = async (call: () => Promise<unknown>) => {
        await call();
        t.h.clock.advance(1_000);
      };
      await step(() => t.save("welcome", notSending("signup")));
      await step(() => t.client.activate("welcome"));
      await step(() => t.client.activate("welcome"));
      await step(() => t.save("welcome", notSending("signed_up")));
      await step(() => t.client.activate("welcome"));

      const { changes } = await t.changes();
      expect(changes.map((c) => c.kind)).toEqual([
        "published",
        "version_saved",
        "activated",
        "version_saved",
      ]);
      expect(changes[0]).toMatchObject({
        workflowId: "welcome",
        liveVersionBefore: 1,
        liveVersionAfter: 2,
        activationEpoch: 1,
        sendApprovalId: null,
        by: { kind: "project_key", id: "key_contract" },
      });
      expect(changes[2]).toMatchObject({
        liveVersionBefore: null,
        liveVersionAfter: 1,
        activationEpoch: 1,
      });
    });

    it("records an approval request once, and its approval by the approver who decided", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      t.h.clock.advance(1_000);
      const first = await t.client.activate("welcome");
      t.h.clock.advance(1_000);
      // Calling again reuses the pending approval and sends new links: nothing changed.
      const again = await t.client.activate("welcome");
      expect(again.sendApproval.id).toBe(first.sendApproval.id);
      expect(await t.kinds()).toEqual(["approval_requested", "version_saved"]);

      t.h.clock.advance(1_000);
      expect((await t.client.decide(again.approvalLink!)).status).toBe(200);
      const { changes } = await t.changes();
      expect(changes[0]).toMatchObject({
        kind: "activated",
        workflowId: "welcome",
        liveVersionBefore: null,
        liveVersionAfter: 1,
        sendApprovalId: first.sendApproval.id,
        by: { kind: "approver", id: CALLER_APPROVER },
      });
      expect(changes[1]).toMatchObject({
        kind: "approval_requested",
        workflowId: "welcome",
        version: 1,
        sendApprovalId: first.sendApproval.id,
        by: { kind: "project_key", id: "key_contract" },
      });
    });

    it("records a declined approval by its approver, and leaves nothing live", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      t.h.clock.advance(1_000);
      const output = await t.client.activate("welcome");
      t.h.clock.advance(1_000);
      expect((await t.client.decide(output.approvalLink!, "decline")).status).toBe(200);
      const { changes } = await t.changes();
      expect(changes[0]).toMatchObject({
        kind: "approval_declined",
        workflowId: "welcome",
        version: 1,
        sendApprovalId: output.sendApproval.id,
        by: { kind: "approver", id: CALLER_APPROVER },
      });
      expect(changes.map((c) => c.kind)).not.toContain("activated");
    });

    it("records a declined new version on an active workflow, and leaves the live one live", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      t.h.clock.advance(1_000);
      const first = await t.client.activate("welcome");
      t.h.clock.advance(1_000);
      await t.client.decide(first.approvalLink!);
      t.h.clock.advance(1_000);
      await t.save("welcome", sending("v2"));
      t.h.clock.advance(1_000);
      const second = await t.client.activate("welcome");
      t.h.clock.advance(1_000);
      expect((await t.client.decide(second.approvalLink!, "decline")).status).toBe(200);
      expect(await t.kinds()).toEqual([
        "approval_declined",
        "approval_requested",
        "version_saved",
        "activated",
        "approval_requested",
        "version_saved",
      ]);
      expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
        status: "active",
        liveVersion: 1,
        activationEpoch: 1,
      });
    });

    it("records the approval of a new version on an active workflow as a publication", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      await t.client.decide((await t.client.activate("welcome")).approvalLink!);
      t.h.clock.advance(1_000);
      await t.save("welcome", sending("v2"));
      t.h.clock.advance(1_000);
      const second = await t.client.activate("welcome");
      t.h.clock.advance(1_000);
      expect((await t.client.decide(second.approvalLink!)).status).toBe(200);
      expect((await t.changes()).changes[0]).toMatchObject({
        kind: "published",
        workflowId: "welcome",
        liveVersionBefore: 1,
        liveVersionAfter: 2,
        activationEpoch: 1,
        sendApprovalId: second.sendApproval.id,
        by: { kind: "approver", id: CALLER_APPROVER },
      });
    });

    it("records nothing for an approval refused when it is decided, or a link used twice", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      t.h.clock.advance(1_000);
      const output = await t.client.activate("welcome");
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        ...verifiedExampleTest,
        version: 2,
        verifiedDomains: [],
        workspaceState: "open",
      });
      expect(await t.client.decide(output.approvalLink!)).toMatchObject({
        status: 409,
        body: { error: { code: "conflict", reason: "sender_not_verified" } },
      });
      expect(await t.kinds()).toEqual(["approval_requested", "version_saved"]);

      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        ...verifiedExampleTest,
        version: 3,
        workspaceState: "open",
      });
      t.h.clock.advance(1_000);
      const again = await t.client.activate("welcome");
      await t.client.decide(again.approvalLink!, "decline");
      await t.client.decide(again.approvalLink!, "decline");
      expect((await t.kinds()).filter((k) => k === "approval_declined")).toHaveLength(1);
    });

    it("leaves out a change this build cannot read, and pages on past it", async () => {
      const t = await setUp();
      await t.save("first", notSending("a"));
      t.h.clock.advance(1_000);
      await t.h.executor.execute(t.scope, "contractInsertChange", { kind: "rolled_back" });
      t.h.clock.advance(1_000);
      await t.h.executor.execute(t.scope, "contractInsertChange", {
        by: { kind: "someone_new", id: "x" },
      });
      t.h.clock.advance(1_000);
      await t.h.executor.execute(t.scope, "contractInsertChange", {
        by: { kind: "grant", id: "grt_x" },
      });
      t.h.clock.advance(1_000);
      // A known kind whose fields drifted: one missing, one of the wrong type.
      await t.h.executor.execute(t.scope, "contractInsertChange", { version: undefined });
      t.h.clock.advance(1_000);
      await t.h.executor.execute(t.scope, "contractInsertChange", { version: "2" });
      t.h.clock.advance(1_000);
      await t.save("last", notSending("b"));

      expect((await t.changes()).changes.map((c) => c.workflowId)).toEqual(["last", "first"]);
      const first = await t.changes({ limit: 1 });
      expect(first.changes.map((c) => c.workflowId)).toEqual(["last"]);
      // Two rows read, the second unreadable: an empty page that still goes on.
      const second = await t.changes({ limit: 1, cursor: first.nextCursor });
      expect(second.changes).toEqual([]);
      expect(second.nextCursor).not.toBeNull();
      const walked = [...first.changes, ...second.changes];
      let cursor = second.nextCursor;
      while (cursor !== null) {
        const page = await t.changes({ limit: 1, cursor });
        walked.push(...page.changes);
        cursor = page.nextCursor;
      }
      expect(walked.map((c) => c.workflowId)).toEqual(["last", "first"]);
    });

    it("records nothing when the command that made the change fails", async () => {
      const t = await setUp();
      await expect(
        t.h.executor.execute(t.scope, "contractRecordChangeThenThrow", {}),
      ).rejects.toThrow();
      expect(await t.kinds()).toEqual([]);
    });

    it("records nothing for a refused call", async () => {
      const t = await setUp();
      await t.save("welcome", notSending("signup"));
      await expect(
        t.client.call("workflows.upsert", {
          id: "welcome",
          name: "Welcome",
          definition: notSending("other"),
          expectedLatestVersion: 5,
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      t.h.clock.advance(1_000);
      await t.save("elsewhere", {
        trigger: { type: "event", event: "signup" },
        steps: [
          { id: "mail", type: "send_email", from: "team@elsewhere.test", subject: "Hi", body: "x" },
        ],
      });
      await expect(t.client.activate("elsewhere")).rejects.toMatchObject({
        code: "sender_not_verified",
      });
      expect(await t.kinds()).toEqual(["version_saved", "version_saved"]);
    });

    it("records a change of the project's tracking, and nothing when it is set to what it is", async () => {
      const t = await setUp();
      await t.client.call(
        "projects.setTracking",
        { opens: true, clicks: true },
        { userId: "usr_ann" },
      );
      // Choosing the defaults records no change, but is stored, so the choice outlives them.
      expect(await t.h.executor.execute(t.scope, "contractStoredTracking", {})).toEqual({
        opens: true,
        clicks: true,
      });
      expect(await t.kinds()).toEqual([]);
      await t.client.call(
        "projects.setTracking",
        { opens: false, clicks: true },
        { userId: "usr_ann" },
      );
      await t.client.call(
        "projects.setTracking",
        { opens: false, clicks: true },
        { userId: "usr_ann" },
      );
      expect((await t.changes()).changes).toEqual([
        expect.objectContaining({
          kind: "tracking_changed",
          workflowId: null,
          tracking: { opens: false, clicks: true },
          by: { kind: "user", id: "usr_ann" },
        }),
      ]);
    });

    it("records a change of a workflow's tracking, and nothing when it is set to what it is", async () => {
      const t = await setUp();
      await t.save("welcome", notSending("welcome"));
      // Later than the save, so newest first puts the tracking change first.
      t.h.clock.advance(1_000);
      await t.client.call(
        "workflows.setTracking",
        { id: "welcome", opens: true, clicks: true },
        { userId: "usr_ann" },
      );
      expect(await t.kinds()).toEqual(["version_saved"]);
      for (let i = 0; i < 2; i++) {
        await t.client.call(
          "workflows.setTracking",
          { id: "welcome", opens: true, clicks: false },
          { userId: "usr_ann" },
        );
      }
      expect((await t.changes()).changes[0]).toEqual(
        expect.objectContaining({
          kind: "tracking_changed",
          workflowId: "welcome",
          tracking: { opens: true, clicks: false },
          by: { kind: "user", id: "usr_ann" },
        }),
      );
      expect(await t.kinds()).toEqual(["tracking_changed", "version_saved"]);
    });

    it("pages newest first, ties by ID, and a change added meanwhile neither repeats nor skips one", async () => {
      const t = await setUp();
      for (const id of ["a", "b", "c"]) await t.save(id, notSending(id));
      const first = await t.changes({ limit: 2 });
      expect(first.changes).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      t.h.clock.advance(1_000);
      await t.save("d", notSending("d"));
      const second = await t.changes({ limit: 2, cursor: first.nextCursor });
      expect(second.nextCursor).toBeNull();
      const ids = [...first.changes, ...second.changes].map((c) => c.id);
      expect(new Set(ids).size).toBe(3);
      expect(ids).toEqual([...ids].sort().reverse());
      expect((await t.changes()).changes.map((c) => c.workflowId)).toEqual(
        expect.arrayContaining(["a", "b", "c", "d"]),
      );
      expect((await t.changes()).changes[0]).toMatchObject({ workflowId: "d" });
    });

    it("refuses another list's cursor, and lists only its own project's changes", async () => {
      const t = await setUp();
      await t.save("welcome", sending("v1"));
      await expect(
        t.changes({ cursor: encodeCursor("events", { at: 0, id: "x" }) }),
      ).rejects.toMatchObject({ code: "validation_error" });

      const other = approvalClient(t.h, t.h.newProject());
      const page = (await other.call("changes.list", {})) as { changes: unknown[] };
      expect(page.changes).toEqual([]);
      const cursor = (await t.changes({ limit: 1 })).changes[0]!;
      const after = (await other.call("changes.list", {
        cursor: encodeCursor("changes", { at: cursor.createdAt + 1, id: "chg_~" }),
      })) as { changes: unknown[] };
      expect(after.changes).toEqual([]);
    });

    it("holds no address, secret, or definition", async () => {
      const t = await setUp();
      await t.save("welcome", sending("A subject"));
      const output = await t.client.activate("welcome");
      await t.client.decide(output.approvalLink!);
      const text = JSON.stringify(await t.changes());
      expect(text).not.toContain("@");
      expect(text).not.toContain("A subject");
      expect(text).not.toContain(output.approvalLink!.split("#")[1]!);
    });
  });
}
