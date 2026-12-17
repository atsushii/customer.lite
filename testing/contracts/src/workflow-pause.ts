// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError, type WorkflowDefinition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient, type CallAs } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// The user's pause of one workflow (ADR 0044, row P3), on every executor: claimSend holds a
// message that would otherwise be sent as waiting:paused, after the final skips (ADR 0062, step 6);
// a resume, confirmed with the held count (ADR 0050), releases it through the wake, where
// claimSend checks it again in full; 72 hours after it first waited it is skipped as
// skipped:paused, and that time is never restarted.

const HOUR_MS = 60 * 60 * 1000;

const sending: WorkflowDefinition = {
  trigger: { type: "event", event: "signup" },
  steps: [
    { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hello" },
  ],
};

interface WorkflowOutput {
  status: string;
  liveVersion: number | null;
  paused: { at: number; by: Record<string, unknown> } | null;
}

interface ResumeOutput {
  status: "confirmation_required" | "done";
  preview?: Record<string, unknown> & { held?: { messages: number } };
  confirmation?: { token: string };
  result?: WorkflowOutput;
}

export function describeWorkflowPause(harness: () => ProjectExecutorHarness): void {
  describe("workflow pause", () => {
    const setUp = async () => {
      const h = harness();
      // Ahead of the platform's own time, so a wake registered for now never fires by itself
      // between two steps of a test (a Durable Object's alarm runs on the platform's clock).
      h.clock.advance(HOUR_MS);
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const client = approvalClient(h, scope);
      const exec = h.executor.execute.bind(h.executor);
      const pause = async (id = "welcome", as?: CallAs) =>
        (await client.call("workflows.pause", { id }, as)) as WorkflowOutput;
      const resume = async (id = "welcome", confirmation?: string) =>
        (await client.call("workflows.resume", {
          id,
          ...(confirmation === undefined ? {} : { confirmation }),
        })) as ResumeOutput;
      /** Both calls of a resume (ADR 0050): the preview, then its confirmation when it asks for one. */
      const confirmResume = async (id = "welcome") => {
        const first = await resume(id);
        return first.status === "done" ? first : resume(id, first.confirmation!.token);
      };
      const workflow = async (id = "welcome") =>
        (await client.call("workflows.get", { id })) as WorkflowOutput;
      /** Starts a run for a new customer, whose send step queues its message at once. */
      const queue = async (customerId: string) => {
        await exec(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await exec(scope, "ingestEvent", { customerId, name: "signup" });
        const [message] = (await exec(scope, "listMessages", { customerId, limit: 10 })).items;
        expect(message).toMatchObject({ state: "queued" });
        return message!.id;
      };
      const claim = (messageId: string) =>
        exec(scope, "claimSend", { messageId, provider: "fake" });
      const message = (id: string) => exec(scope, "getMessage", { id });
      const changes = async () =>
        (
          (await client.call("changes.list", {})) as {
            changes: { kind: string; by: unknown; workflowId?: string }[];
          }
        ).changes;
      await client.save("welcome", sending);
      await client.activate("welcome");
      // Later than the setup's changes, so this test's are listed first.
      h.clock.advance(1_000);
      return {
        h,
        scope,
        client,
        exec,
        pause,
        resume,
        confirmResume,
        workflow,
        queue,
        claim,
        message,
        changes,
      };
    };

    it("holds a paused workflow's message as waiting:paused, with no attempt, and records the pause", async () => {
      const t = await setUp();
      const paused = await t.pause("welcome", { userId: "usr_ann" });
      const now = t.h.clock.now();
      expect(paused).toMatchObject({
        status: "active",
        paused: { at: now, by: { kind: "user", id: "usr_ann" } },
      });
      const id = await t.queue("ada");

      expect(await t.claim(id)).toEqual({ status: "not_claimable", state: "waiting" });
      expect(await t.message(id)).toMatchObject({
        state: "waiting",
        reason: "paused",
        attemptId: null,
        attemptCount: 0,
        firstAttemptedAt: null,
        firstWaitingAt: now,
        deadlineAt: now + 72 * HOUR_MS,
      });
      const logs = await t.exec(t.scope, "listStepLogs", { runId: (await t.message(id))!.runId });
      expect(logs.map((l) => l.outcome)).toContain("waiting:paused");
      // A job for it again holds it as it is, and claims nothing.
      expect(await t.claim(id)).toEqual({ status: "not_claimable", state: "waiting" });

      expect((await t.workflow()).paused).toEqual({ at: now, by: { kind: "user", id: "usr_ann" } });
      expect((await t.changes())[0]).toMatchObject({
        kind: "paused",
        workflowId: "welcome",
        activationEpoch: 1,
        by: { kind: "user", id: "usr_ann" },
      });
    });

    it("previews the held count before a resume, then releases the message to be claimed once", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      await t.claim(id);

      const preview = await t.resume();
      expect(preview).toMatchObject({
        status: "confirmation_required",
        preview: {
          action: "workflows.resume",
          held: { messages: 1 },
          sends: [],
          approvalRequired: false,
        },
      });
      expect((await t.workflow()).paused).not.toBeNull();
      expect(await t.message(id)).toMatchObject({ state: "waiting", reason: "paused" });

      t.h.clock.advance(1_000);
      const done = await t.resume("welcome", preview.confirmation!.token);
      expect(done).toMatchObject({ status: "done", result: { paused: null } });
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "queued", reason: null });
      expect((await t.h.deliveredJobs()).filter((j) => j.messageId === id).length).toBeGreaterThan(
        0,
      );

      expect(await t.claim(id)).toMatchObject({ status: "claimed" });
      expect(await t.claim(id)).toEqual({ status: "not_claimable", state: "sending" });
      expect((await t.changes()).map((c) => c.kind).slice(0, 2)).toEqual(["resumed", "paused"]);
    });

    it("refuses a resume whose token was previewed for another held count, and releases nothing", async () => {
      const t = await setUp();
      await t.pause();
      await t.claim(await t.queue("ada"));
      const preview = await t.resume();
      const late = await t.queue("bob");
      await t.claim(late);

      const refused = await t.resume("welcome", preview.confirmation!.token).then(
        () => null,
        (e: unknown) => e,
      );
      expect(refused).toBeInstanceOf(ActionError);
      expect(refused).toMatchObject({
        code: "confirmation_invalid",
        sendConfirmation: { preview: { held: { messages: 2 } } },
      });
      expect((await t.workflow()).paused).not.toBeNull();
      await t.h.fireWake(t.scope);
      expect(await t.message(late)).toMatchObject({ state: "waiting", reason: "paused" });
    });

    it("resumes at once, without a token, when the pause holds nothing", async () => {
      const t = await setUp();
      await t.pause();
      expect(await t.resume()).toMatchObject({ status: "done", result: { paused: null } });
      const id = await t.queue("ada");
      expect(await t.claim(id)).toMatchObject({ status: "claimed" });
    });

    it("skips a released message whose customer unsubscribed during the pause", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      await t.claim(id);
      await t.exec(t.scope, "unsubscribeCustomer", { id: "ada" });
      await t.confirmResume();
      await t.h.fireWake(t.scope);
      expect(await t.claim(id)).toEqual({ status: "not_claimable", state: "skipped" });
      expect(await t.message(id)).toMatchObject({ state: "skipped", reason: "unsubscribed" });
    });

    it("skips, rather than holds, a paused message of an unsubscribed customer or an unverified sender", async () => {
      const t = await setUp();
      await t.pause();
      const unsubscribed = await t.queue("ada");
      await t.exec(t.scope, "unsubscribeCustomer", { id: "ada" });
      await t.claim(unsubscribed);
      expect(await t.message(unsubscribed)).toMatchObject({
        state: "skipped",
        reason: "unsubscribed",
      });

      const unverified = await t.queue("bob");
      await t.exec(t.scope, "replaceSenderReplica", {
        ...verifiedExampleTest,
        version: 2,
        verifiedDomains: [],
      });
      await t.claim(unverified);
      expect(await t.message(unverified)).toMatchObject({
        state: "skipped",
        reason: "sender_not_verified",
      });
    });

    it("skips a held message 72 hours after it first waited, and waiting again does not restart that time", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      const firstWaited = t.h.clock.now();
      await t.claim(id);

      t.h.clock.advance(10 * HOUR_MS);
      await t.confirmResume();
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "queued" });
      await t.pause();
      t.h.clock.advance(HOUR_MS);
      await t.claim(id);
      expect(await t.message(id)).toMatchObject({
        state: "waiting",
        reason: "paused",
        firstWaitingAt: firstWaited,
        deadlineAt: firstWaited + 72 * HOUR_MS,
      });

      t.h.clock.set(firstWaited + 72 * HOUR_MS - 1);
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "waiting", reason: "paused" });
      t.h.clock.set(firstWaited + 72 * HOUR_MS);
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({
        state: "skipped",
        reason: "paused",
        deadlineAt: null,
      });
      const logs = await t.exec(t.scope, "listStepLogs", { runId: (await t.message(id))!.runId });
      expect(logs.map((l) => l.outcome)).toContain("skipped:paused");
    });

    it("skips, rather than releases, a held message whose 72 hours ended before the resume's release", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      await t.claim(id);
      t.h.clock.advance(72 * HOUR_MS);
      // The release item runs before the deadline's own pass does.
      await t.confirmResume();
      await t.exec(t.scope, "processDueItem", { item: { kind: "release", id } });
      expect(await t.message(id)).toMatchObject({ state: "skipped", reason: "paused" });
    });

    it("leaves held messages waiting when the workflow is paused again before their release", async () => {
      const t = await setUp();
      await t.pause();
      const first = await t.queue("ada");
      const second = await t.queue("bob");
      await t.claim(first);
      await t.claim(second);
      await t.confirmResume();
      // One release, then a pause, before the rest is released.
      await t.exec(t.scope, "processDueItem", { item: { kind: "release", id: first } });
      await t.pause();
      await t.exec(t.scope, "processDueItem", { item: { kind: "release", id: second } });
      await t.h.fireWake(t.scope);
      expect(await t.message(first)).toMatchObject({ state: "queued" });
      expect(await t.message(second)).toMatchObject({ state: "waiting", reason: "paused" });
      const { items } = await t.exec(t.scope, "listDueWork", {});
      expect(items.filter((i) => i.kind === "release")).toEqual([]);
    });

    it("waits out a failed release's back-off, then releases the message at its retry time", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      await t.claim(id);
      await t.confirmResume();
      // The release failed once: the wake backs it off rather than retrying it in its next round.
      await t.exec(t.scope, "deferDueItem", { item: { kind: "release", id } });
      const retryAt = t.h.clock.now() + 60_000;
      expect(await t.message(id)).toMatchObject({ state: "waiting", deadlineAt: retryAt });
      const { items } = await t.exec(t.scope, "listDueWork", {});
      expect(items.filter((i) => i.id === id)).toEqual([]);

      t.h.clock.set(retryAt);
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "queued", reason: null });
    });

    it("releases a held message whose wake failed once while it was queued", async () => {
      const t = await setUp();
      const id = await t.queue("ada");
      // A failed wake of the queued message, before the pause.
      await t.exec(t.scope, "deferDueItem", { item: { kind: "message", id } });
      await t.pause();
      await t.claim(id);
      expect(await t.message(id)).toMatchObject({ state: "waiting", reason: "paused" });

      await t.confirmResume();
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "queued", reason: null });
    });

    // 51 messages, one more than the wake's batch, through the executor are slow on a loaded
    // machine, so not the default 5 s timeout.
    it("releases a held backlog larger than one batch of the wake, the first to wait first", async () => {
      const t = await setUp();
      await t.pause();
      const ids: string[] = [];
      for (let i = 0; i < 51; i += 1) {
        const id = await t.queue(`c${i}`);
        await t.claim(id);
        ids.push(id);
        t.h.clock.advance(1);
      }
      expect((await t.resume()).preview?.held).toEqual({ messages: 51 });
      await t.confirmResume();
      const { items } = await t.exec(t.scope, "listDueWork", {});
      const releases = items.filter((i) => i.kind === "release").map((i) => i.id);
      expect(releases).toEqual(ids.slice(0, 50));

      await t.h.fireWake(t.scope);
      for (const id of ids) expect(await t.message(id)).toMatchObject({ state: "queued" });
    }, 30_000);

    it("neither counts nor releases a held message the wake quarantined", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      await t.claim(id);
      for (let i = 0; i < 5; i += 1) {
        await t.exec(t.scope, "deferDueItem", { item: { kind: "release", id } });
      }
      expect(await t.message(id)).toMatchObject({
        state: "waiting",
        quarantinedAt: expect.any(Number),
      });
      // Nothing held is left to confirm, and nothing is released.
      expect(await t.resume()).toMatchObject({ status: "done", result: { paused: null } });
      const { items } = await t.exec(t.scope, "listDueWork", {});
      expect(items.filter((i) => i.id === id)).toEqual([]);
    });

    it("keeps a backed-off message held until the end of its 72 hours when paused again", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      const firstWaited = t.h.clock.now();
      await t.claim(id);
      await t.confirmResume();
      await t.exec(t.scope, "deferDueItem", { item: { kind: "release", id } });
      await t.pause();

      t.h.clock.advance(60_000);
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({
        state: "waiting",
        reason: "paused",
        deadlineAt: firstWaited + 72 * HOUR_MS,
      });
    });

    it("answers a retry of a confirmed resume with the workflow, and refuses its token once paused again", async () => {
      const t = await setUp();
      await t.pause();
      await t.claim(await t.queue("ada"));
      const preview = await t.resume();
      const token = preview.confirmation!.token;
      await t.resume("welcome", token);

      expect(await t.resume("welcome", token)).toMatchObject({
        status: "done",
        result: { paused: null },
      });

      // Paused again, holding nothing yet: the old token does not end the new pause.
      await t.pause();
      await expect(t.resume("welcome", token)).rejects.toMatchObject({
        code: "confirmation_invalid",
      });
      expect((await t.workflow()).paused).not.toBeNull();

      // Ada's message, not yet released when the pause came back, is held again with Bob's.
      await t.claim(await t.queue("bob"));
      await expect(t.resume("welcome", token)).rejects.toMatchObject({
        code: "confirmation_invalid",
        sendConfirmation: { preview: { held: { messages: 2 } } },
      });
      expect((await t.workflow()).paused).not.toBeNull();
    });

    it("keeps a draft paused through its activation", async () => {
      const t = await setUp();
      await t.client.save("draft", sending);
      await t.pause("draft");
      await t.client.activate("draft");
      expect(await t.workflow("draft")).toMatchObject({
        status: "active",
        paused: { at: expect.any(Number) },
      });
    });

    it("pauses and resumes idempotently, recording one change for each", async () => {
      const t = await setUp();
      const first = await t.pause();
      t.h.clock.advance(1_000);
      expect((await t.pause("welcome", { keyId: "key_other" })).paused).toEqual(first.paused);
      await t.confirmResume();
      await t.confirmResume();
      const kinds = (await t.changes()).map((c) => c.kind);
      expect(kinds.filter((k) => k === "paused" || k === "resumed")).toEqual(["resumed", "paused"]);
    });

    it("leaves a message already claimed as it is", async () => {
      const t = await setUp();
      const id = await t.queue("ada");
      const claimed = await t.claim(id);
      expect(claimed).toMatchObject({ status: "claimed" });
      await t.pause();
      expect(await t.message(id)).toMatchObject({ state: "sending" });
      await t.exec(t.scope, "recordOutcome", {
        messageId: id,
        attemptId: (await t.message(id))!.attemptId!,
        tracked: { clicks: false, opens: false },
        result: { status: "accepted", providerMessageId: "prv_1" },
      });
      expect(await t.message(id)).toMatchObject({ state: "accepted" });
    });

    it("answers not_found for a workflow the project does not have", async () => {
      const t = await setUp();
      const missing = (call: Promise<unknown>) =>
        expect(call).rejects.toMatchObject({ code: "not_found" });
      await missing(t.client.call("workflows.pause", { id: "nope" }));
      await missing(t.client.call("workflows.resume", { id: "nope" }));
    });
  });
}
