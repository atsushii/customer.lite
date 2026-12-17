// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError, type WorkflowDefinition } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient, type CallAs } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// The user's pause of all sending of a project (ADR 0044, row P3), on every executor: claimSend
// holds a message of any workflow as waiting:paused while the project is paused, at the same step
// as the workflow's pause (ADR 0062, step 6); sending.resume, confirmed with the count it releases
// (ADR 0050), releases the messages of the workflows that are not paused themselves, and a message
// still paused by the other level waits.

const HOUR_MS = 60 * 60 * 1000;

const sendingVia = (event: string): WorkflowDefinition => ({
  trigger: { type: "event", event },
  steps: [
    { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hello" },
  ],
});

interface SendingOutput {
  projectId: string;
  paused: { at: number; by: Record<string, unknown> } | null;
  sendApprovalRequired: boolean;
}

interface ResumeOutput<T> {
  status: "confirmation_required" | "done";
  preview?: Record<string, unknown> & { held?: { messages: number } };
  confirmation?: { token: string };
  result?: T;
}

interface WorkflowOutput {
  paused: { at: number } | null;
}

export function describeSendingPause(harness: () => ProjectExecutorHarness): void {
  describe("project sending pause", () => {
    const setUp = async (options: { approvalRequired?: boolean } = {}) => {
      const h = harness();
      // Ahead of the platform's own time, so a wake registered for now never fires by itself
      // between two steps of a test (a Durable Object's alarm runs on the platform's clock).
      h.clock.advance(HOUR_MS);
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const client = approvalClient(h, scope, options);
      const exec = h.executor.execute.bind(h.executor);
      const pause = async (as?: CallAs) =>
        (await client.call("sending.pause", {}, as)) as SendingOutput;
      const resume = async (confirmation?: string) =>
        (await client.call(
          "sending.resume",
          confirmation === undefined ? {} : { confirmation },
        )) as ResumeOutput<SendingOutput>;
      /** Both calls of a resume (ADR 0050): the preview, then its confirmation when it asks for one. */
      const confirmResume = async () => {
        const first = await resume();
        return first.status === "done" ? first : resume(first.confirmation!.token);
      };
      const get = async () => (await client.call("sending.get", {})) as SendingOutput;
      const pauseWorkflow = (id: string) => client.call("workflows.pause", { id });
      const resumeWorkflow = async (id: string, confirmation?: string) =>
        (await client.call("workflows.resume", {
          id,
          ...(confirmation === undefined ? {} : { confirmation }),
        })) as ResumeOutput<WorkflowOutput>;
      /** Starts a run of the workflow triggered by `event` for a new customer; its message queues at once. */
      const queue = async (customerId: string, event = "signup") => {
        await exec(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await exec(scope, "ingestEvent", { customerId, name: event });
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
            changes: { kind: string; by: unknown; workflowId?: string | null }[];
          }
        ).changes;
      await client.save("welcome", sendingVia("signup"));
      await client.activate("welcome");
      await client.save("receipt", sendingVia("purchase"));
      await client.activate("receipt");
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
        get,
        pauseWorkflow,
        resumeWorkflow,
        queue,
        claim,
        message,
        changes,
      };
    };

    it("reports the project's sending as not paused, with the workspace's send approval setting", async () => {
      const t = await setUp();
      expect(await t.get()).toEqual({
        projectId: t.scope.projectId,
        paused: null,
        sendApprovalRequired: false,
      });
      const required = await setUp({ approvalRequired: true });
      expect(await required.get()).toMatchObject({ paused: null, sendApprovalRequired: true });
    });

    it("holds every workflow's message as waiting:paused, with no attempt, and records the pause with no workflow", async () => {
      const t = await setUp();
      const paused = await t.pause({ userId: "usr_ann" });
      const now = t.h.clock.now();
      expect(paused).toEqual({
        projectId: t.scope.projectId,
        paused: { at: now, by: { kind: "user", id: "usr_ann" } },
        sendApprovalRequired: false,
      });
      expect(await t.get()).toEqual(paused);

      for (const id of [await t.queue("ada"), await t.queue("bob", "purchase")]) {
        expect(await t.claim(id)).toEqual({ status: "not_claimable", state: "waiting" });
        expect(await t.message(id)).toMatchObject({
          state: "waiting",
          reason: "paused",
          attemptId: null,
          attemptCount: 0,
          firstWaitingAt: now,
          deadlineAt: now + 72 * HOUR_MS,
        });
      }
      expect((await t.changes())[0]).toEqual({
        id: expect.any(String),
        createdAt: now,
        kind: "paused",
        workflowId: null,
        activationEpoch: null,
        by: { kind: "user", id: "usr_ann" },
      });
    });

    it("previews the count it releases, then releases the held messages to be claimed once", async () => {
      const t = await setUp();
      await t.pause();
      const ids = [await t.queue("ada"), await t.queue("bob", "purchase")];
      for (const id of ids) await t.claim(id);

      const preview = await t.resume();
      expect(preview).toMatchObject({
        status: "confirmation_required",
        preview: {
          action: "sending.resume",
          held: { messages: 2 },
          sends: [],
          approvalRequired: false,
        },
      });
      expect(preview.preview).not.toHaveProperty("workflow");
      expect((await t.get()).paused).not.toBeNull();

      t.h.clock.advance(1_000);
      const done = await t.resume(preview.confirmation!.token);
      expect(done).toMatchObject({ status: "done", result: { paused: null } });
      expect((await t.get()).paused).toBeNull();
      await t.h.fireWake(t.scope);
      for (const id of ids) {
        expect(await t.message(id)).toMatchObject({ state: "queued", reason: null });
        expect(await t.claim(id)).toMatchObject({ status: "claimed" });
      }
      const [resumed] = await t.changes();
      expect(resumed).toMatchObject({ kind: "resumed", workflowId: null, activationEpoch: null });
    });

    it("keeps a resumed workflow's message waiting while the project is paused, and resumes that workflow without a token", async () => {
      const t = await setUp();
      await t.pauseWorkflow("welcome");
      const id = await t.queue("ada");
      await t.claim(id);
      await t.pause();

      // The workflow's resume releases nothing while the project is paused: no sends start.
      expect(await t.resumeWorkflow("welcome")).toMatchObject({
        status: "done",
        result: { paused: null },
      });
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "waiting", reason: "paused" });
      expect(await t.claim(id)).toEqual({ status: "not_claimable", state: "waiting" });
      const { items } = await t.exec(t.scope, "listDueWork", {});
      expect(items.filter((i) => i.kind === "release")).toEqual([]);

      // The project's resume releases it, and counts it.
      expect((await t.resume()).preview?.held).toEqual({ messages: 1 });
      await t.confirmResume();
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "queued" });
    });

    it("keeps a paused workflow's messages waiting through the project's resume, and leaves them out of its count", async () => {
      const t = await setUp();
      await t.pause();
      await t.pauseWorkflow("welcome");
      const held = await t.queue("ada");
      const released = await t.queue("bob", "purchase");
      await t.claim(held);
      await t.claim(released);

      expect((await t.resume()).preview?.held).toEqual({ messages: 1 });
      await t.confirmResume();
      await t.h.fireWake(t.scope);
      expect(await t.message(held)).toMatchObject({ state: "waiting", reason: "paused" });
      expect(await t.message(released)).toMatchObject({ state: "queued" });

      // The workflow's own resume now releases its message, with its count confirmed.
      expect((await t.resumeWorkflow("welcome")).preview?.held).toEqual({ messages: 1 });
    });

    it("resumes at once, without a token, when the pause holds nothing", async () => {
      const t = await setUp();
      await t.pause();
      expect(await t.resume()).toMatchObject({ status: "done", result: { paused: null } });
      const id = await t.queue("ada");
      expect(await t.claim(id)).toMatchObject({ status: "claimed" });
    });

    it("refuses a resume whose token was previewed for another held count, and releases nothing", async () => {
      const t = await setUp();
      await t.pause();
      await t.claim(await t.queue("ada"));
      const preview = await t.resume();
      const late = await t.queue("bob", "purchase");
      await t.claim(late);

      const refused = await t.resume(preview.confirmation!.token).then(
        () => null,
        (e: unknown) => e,
      );
      expect(refused).toBeInstanceOf(ActionError);
      expect(refused).toMatchObject({
        code: "confirmation_invalid",
        sendConfirmation: { preview: { held: { messages: 2 } } },
      });
      expect((await t.get()).paused).not.toBeNull();
      await t.h.fireWake(t.scope);
      expect(await t.message(late)).toMatchObject({ state: "waiting", reason: "paused" });
    });

    it("refuses a workflow resume's token for the project's resume", async () => {
      const t = await setUp();
      await t.pauseWorkflow("welcome");
      await t.claim(await t.queue("ada"));
      const workflowPreview = await t.resumeWorkflow("welcome");
      await t.pause();
      await expect(t.resume(workflowPreview.confirmation!.token)).rejects.toMatchObject({
        code: "confirmation_invalid",
      });
      expect((await t.get()).paused).not.toBeNull();
    });

    it("refuses a workflow resume's token once the project is paused, then resumes that workflow without one and releases nothing", async () => {
      const t = await setUp();
      await t.pauseWorkflow("welcome");
      const id = await t.queue("ada");
      await t.claim(id);
      const token = (await t.resumeWorkflow("welcome")).confirmation!.token;
      await t.pause();

      // The token bound one held message; with the project paused the workflow's resume binds none.
      await expect(t.resumeWorkflow("welcome", token)).rejects.toMatchObject({
        code: "confirmation_invalid",
      });
      expect(await t.resumeWorkflow("welcome")).toMatchObject({
        status: "done",
        result: { paused: null },
      });
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "waiting", reason: "paused" });
    });

    it("leaves a workflow's held message waiting when the project, not paused, is resumed", async () => {
      const t = await setUp();
      await t.pauseWorkflow("welcome");
      const id = await t.queue("ada");
      await t.claim(id);
      expect(await t.resume()).toMatchObject({ status: "done", result: { paused: null } });
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "waiting", reason: "paused" });
    });

    it("counts a message whose release failed and is backing off, but not one quarantined", async () => {
      const t = await setUp();
      await t.pause();
      const backingOff = await t.queue("ada");
      const quarantined = await t.queue("bob", "purchase");
      await t.claim(backingOff);
      await t.claim(quarantined);
      await t.confirmResume();
      await t.exec(t.scope, "deferDueItem", { item: { kind: "release", id: backingOff } });
      for (let failure = 0; failure < 5; failure += 1) {
        await t.exec(t.scope, "deferDueItem", { item: { kind: "release", id: quarantined } });
      }
      await t.pause();

      expect((await t.resume()).preview?.held).toEqual({ messages: 1 });
    });

    it("skips a message held by both pauses once its 72 hours end", async () => {
      const t = await setUp();
      await t.pauseWorkflow("welcome");
      const id = await t.queue("ada");
      const firstWaited = t.h.clock.now();
      await t.claim(id);
      await t.pause();
      t.h.clock.set(firstWaited + 72 * HOUR_MS);
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "skipped", reason: "paused" });
    });

    it("answers a retry of a confirmed resume as it is, and refuses its token once paused again", async () => {
      const t = await setUp();
      await t.pause();
      await t.claim(await t.queue("ada"));
      const token = (await t.resume()).confirmation!.token;
      await t.resume(token);

      expect(await t.resume(token)).toMatchObject({ status: "done", result: { paused: null } });

      // Paused again: the old token does not end the new pause.
      await t.pause();
      await expect(t.resume(token)).rejects.toMatchObject({ code: "confirmation_invalid" });
      expect((await t.get()).paused).not.toBeNull();
    });

    it("leaves held messages waiting when the project is paused again before their release", async () => {
      const t = await setUp();
      await t.pause();
      const first = await t.queue("ada");
      const second = await t.queue("bob", "purchase");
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

    it("keeps a backed-off message held until the end of its 72 hours while the project is paused, then skips it", async () => {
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
      t.h.clock.set(firstWaited + 72 * HOUR_MS);
      await t.h.fireWake(t.scope);
      expect(await t.message(id)).toMatchObject({ state: "skipped", reason: "paused" });
    });

    it("skips, rather than holds, a message of an unsubscribed customer while the project is paused", async () => {
      const t = await setUp();
      await t.pause();
      const id = await t.queue("ada");
      await t.exec(t.scope, "unsubscribeCustomer", { id: "ada" });
      await t.claim(id);
      expect(await t.message(id)).toMatchObject({ state: "skipped", reason: "unsubscribed" });
    });

    it("pauses and resumes idempotently, recording one change for each", async () => {
      const t = await setUp();
      const first = await t.pause();
      t.h.clock.advance(1_000);
      expect((await t.pause({ keyId: "key_other" })).paused).toEqual(first.paused);
      await t.confirmResume();
      await t.confirmResume();
      const kinds = (await t.changes()).map((c) => c.kind);
      expect(kinds.filter((k) => k === "paused" || k === "resumed")).toEqual(["resumed", "paused"]);
    });

    it("leaves a message already claimed as it is", async () => {
      const t = await setUp();
      const id = await t.queue("ada");
      expect(await t.claim(id)).toMatchObject({ status: "claimed" });
      await t.pause();
      expect(await t.message(id)).toMatchObject({ state: "sending" });
    });
  });
}
