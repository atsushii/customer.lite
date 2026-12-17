// SPDX-License-Identifier: AGPL-3.0-only
import {
  ActionError,
  actions,
  hashSendConfirmationToken,
  sendRequestHash,
  sha256Hex,
  type ActionDeps,
  type ApiAction,
  type ProjectScope,
  type WorkflowDefinition,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient, type ActivateOutput, type CallAs } from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// Preview-then-confirm of every action that can start sends (ADR 0050): a call
// without a token commits nothing and returns a preview with a `cl_conf_`
// token; only a call with a valid token commits. Runs on every executor, so the
// token is checked and consumed in each store's commit transaction.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const TTL_MS = 15 * MINUTE_MS;

function sending(subject: string, from = "team@example.test"): WorkflowDefinition {
  return {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "wait", type: "delay", seconds: 60 },
      { id: "mail", type: "send_email", from, subject, body: "Hello" },
    ],
  };
}

const notSending: WorkflowDefinition = {
  trigger: { type: "event", event: "signup" },
  steps: [{ id: "end", type: "exit" }],
};

interface Required {
  status: "confirmation_required";
  preview: Record<string, unknown>;
  confirmation: { token: string; expiresAt: number };
}

interface Done {
  status: "done";
  result: ActivateOutput;
}

/** `workflows.activate` under another name: a second action that can start sends, with the same input. */
const otherSendingAction: ApiAction = {
  ...(actions.find((a) => a.name === "workflows.activate") as ApiAction),
  name: "probes.activate",
};

export function describeSendConfirmations(harness: () => ProjectExecutorHarness): void {
  describe("send confirmations", () => {
    const setUp = async (options: Parameters<typeof approvalClient>[2] = {}) => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      // Counts the preview's costly query in each command that could run it.
      const queries = { countCustomersSince: 0 };
      const counted = new Set(["previewWorkflowActivation", "activateWorkflow"]);
      const executor = {
        execute: async (s: ProjectScope, command: string, input: unknown) => {
          if (!counted.has(command)) {
            return (h.executor.execute as (...a: unknown[]) => Promise<unknown>)(s, command, input);
          }
          const run = await h.executor.execute(s, "contractCountingQueries", { command, input });
          queries.countCustomersSince += run.countCustomersSince;
          return run.output;
        },
      } as unknown as ActionDeps["executor"];
      // Approval is on here: most cases check the approval request the confirmed call makes.
      const client = approvalClient({ executor, ids: h.ids }, scope, {
        approvalRequired: true,
        ...options,
      });
      const save = (definition: WorkflowDefinition, id = "welcome") =>
        h.executor.execute(scope, "upsertWorkflow", {
          by: { kind: "project_key", id: "key_test" },
          id,
          name: "Welcome",
          definition,
        });
      const preview = async (id = "welcome") =>
        (await client.call("workflows.activate", { id })) as Required;
      const confirm = async (token: string, id = "welcome", as?: CallAs) =>
        (await client.call("workflows.activate", { id, confirmation: token }, as)) as Done;
      const pendingApproval = (workflowId = "welcome", version = 1) =>
        h.executor.execute(scope, "contractLatestPendingApproval", { workflowId, version });
      return { h, scope, client, save, preview, confirm, pendingApproval, queries };
    };

    /** The refusal of a confirming call, which must be `confirmation_invalid`. */
    const refusal = async (call: Promise<unknown>) => {
      const error = await call.then(
        () => {
          throw new Error("the call was not refused");
        },
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ActionError);
      expect(error).toMatchObject({ code: "confirmation_invalid" });
      return error as ActionError;
    };

    it("previews a sending activation and commits nothing", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      for (const customerId of ["ann", "bob"]) {
        await t.h.executor.execute(t.scope, "upsertCustomer", { id: customerId });
        await t.h.executor.execute(t.scope, "ingestEvent", { customerId, name: "signup" });
      }
      // An old signup is outside the estimate's 30 days.
      t.h.clock.advance(31 * 24 * HOUR_MS);
      await t.h.executor.execute(t.scope, "ingestEvent", { customerId: "ann", name: "signup" });
      await t.h.executor.execute(t.scope, "upsertCustomer", { id: "cat" });
      await t.h.executor.execute(t.scope, "ingestEvent", { customerId: "cat", name: "other" });

      const output = await t.preview();
      expect(output).toEqual({
        status: "confirmation_required",
        preview: {
          action: "workflows.activate",
          workflow: { id: "welcome", name: "Welcome", version: 1, liveVersion: null },
          recipients: {
            exact: false,
            triggerEvent: "signup",
            customersWithTriggerEventLast30Days: 1,
          },
          // A text-only step while tracking is on (ADR 0054, amendment of 2026-11-24).
          sends: [
            {
              stepId: "mail",
              from: "team@example.test",
              subject: "Hi",
              body: "Hello",
              warnings: ["tracking_needs_html"],
            },
          ],
          approvalRequired: true,
          warnings: ["tracking_needs_html"],
        },
        confirmation: {
          token: expect.stringMatching(/^cl_conf_[A-Za-z0-9_-]{43}$/),
          expiresAt: t.h.clock.now() + TTL_MS,
        },
      });
      expect(await t.pendingApproval()).toBeNull();
    });

    it("shows a send step's html in the preview as written, and none for a text-only step", async () => {
      const t = await setUp();
      const html = '<p>Hello <a href="https://shop.example.test">shop</a></p>';
      await t.save({
        trigger: { type: "event", event: "signup" },
        steps: [
          {
            id: "mail",
            type: "send_email",
            from: "team@example.test",
            subject: "Hi",
            body: "Hi",
            html,
          },
          { id: "text", type: "send_email", from: "team@example.test", subject: "T", body: "T" },
        ],
      });
      const { sends } = (await t.preview()).preview as { sends: object[] };
      expect(sends).toEqual([
        {
          stepId: "mail",
          from: "team@example.test",
          subject: "Hi",
          body: "Hi",
          html,
          warnings: [],
        },
        {
          stepId: "text",
          from: "team@example.test",
          subject: "T",
          body: "T",
          warnings: ["tracking_needs_html"],
        },
      ]);
      expect(Object.keys(sends[1]!)).not.toContain("html");
    });

    it("warns in the preview when a sender is not verified", async () => {
      const t = await setUp();
      await t.save(sending("Hi", "team@unverified.test"));
      const { preview } = await t.preview();
      expect(preview?.warnings).toContain("sender_not_verified");
    });

    it("commits on the call with the token, in the same transaction that uses it", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const done = await t.confirm(confirmation.token);
      expect(done).toMatchObject({
        status: "done",
        result: { id: "welcome", status: "draft", sendApproval: { version: 1, status: "pending" } },
      });
      expect(await t.pendingApproval()).toMatchObject({ id: done.result.sendApproval.id });
    });

    it("runs at once, without a token, when the call starts no sends", async () => {
      const t = await setUp();
      await t.save(notSending);
      expect(await t.client.call("workflows.activate", { id: "welcome" })).toMatchObject({
        status: "done",
        result: { status: "active", liveVersion: 1, sendApproval: null },
      });
      // Already live: nothing to send, so again no token.
      expect(await t.client.call("workflows.activate", { id: "welcome" })).toMatchObject({
        status: "done",
        result: { status: "active", liveVersion: 1 },
      });
    });

    it("answers not_found for an unknown workflow, without a token", async () => {
      const t = await setUp();
      await expect(t.client.call("workflows.activate", { id: "nope" })).rejects.toMatchObject({
        code: "not_found",
      });
    });

    it.each([true, false])(
      "never commits sends without a token, even when a handler passes none (approval required: %s)",
      async (approvalRequired) => {
        const t = await setUp();
        await t.save(sending("Hi"));
        expect(
          await t.h.executor.execute(t.scope, "activateWorkflow", {
            by: { kind: "project_key", id: "key_test" },
            id: "welcome",
            approval: approvalRequired
              ? { links: [{ approverId: "caller", secretHash: "0".repeat(64) }], dailyLinkCap: 10 }
              : null,
            confirmation: null,
          }),
        ).toEqual({ status: "confirmation_invalid" });
        expect(await t.pendingApproval()).toBeNull();
        expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
          liveVersion: null,
        });
      },
    );

    it("refuses a token previewed for another input, with a fresh preview and token", async () => {
      const t = await setUp();
      await t.save(sending("Welcome"));
      await t.save(sending("Other"), "other");
      const { confirmation } = await t.preview("welcome");
      const error = await refusal(t.confirm(confirmation.token, "other"));
      expect(error.sendConfirmation).toMatchObject({
        preview: { workflow: { id: "other" }, sends: [{ subject: "Other" }] },
        confirmation: { token: expect.stringMatching(/^cl_conf_/) },
      });
      expect(error.sendConfirmation?.confirmation?.token).not.toBe(confirmation.token);
      expect(await t.pendingApproval("other")).toBeNull();
      // The refused call did not use the token up.
      expect(await t.confirm(confirmation.token, "welcome")).toMatchObject({ status: "done" });
    });

    it("refuses a token previewed by another credential", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      await refusal(t.confirm(confirmation.token, "welcome", { keyId: "key_other" }));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("refuses a token previewed for another action with the same input", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = (await t.client.callAction(otherSendingAction, {
        id: "welcome",
      })) as Required;
      await refusal(t.confirm(confirmation.token));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("refuses a token once what it previewed has changed", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const { confirmation } = await t.preview();
      await t.save(sending("v2"));
      const error = await refusal(t.confirm(confirmation.token));
      expect(error.sendConfirmation?.preview).toMatchObject({
        workflow: { version: 2 },
        sends: [{ subject: "v2" }],
      });
      expect(await t.pendingApproval("welcome", 2)).toBeNull();
    });

    it("refuses a token once the re-entry policy it previewed has changed", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const { confirmation } = await t.preview();
      await t.h.executor.execute(t.scope, "contractSetReentryPolicy", {
        workflowId: "welcome",
        policy: "always",
      });
      await refusal(t.confirm(confirmation.token));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("refuses an expired token", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      t.h.clock.advance(TTL_MS);
      await refusal(t.confirm(confirmation.token));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("refuses a token that was never issued, or is not a token", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      await refusal(t.confirm(`cl_conf_${"A".repeat(43)}`));
      await refusal(t.confirm("not-a-token"));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("uses a token once: a retry returns the first result and commits nothing again", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const first = await t.confirm(confirmation.token);
      const links = await t.h.executor.execute(t.scope, "contractApprovalLinks", {
        approvalId: first.result.sendApproval.id,
      });
      const retried = await t.confirm(confirmation.token);
      const { approvalLink: _secret, ...replayable } = first.result;
      expect(retried).toEqual({ status: "done", result: replayable });
      // The retry minted no new link secret, so the first response's link still works.
      expect(
        await t.h.executor.execute(t.scope, "contractApprovalLinks", {
          approvalId: first.result.sendApproval.id,
        }),
      ).toEqual(links);
      expect((await t.client.decide(first.result.approvalLink!)).status).toBe(200);
    });

    describe("with send approval off", () => {
      const off = () => setUp({ approvalRequired: false });
      const activations = async (t: Awaited<ReturnType<typeof setUp>>) =>
        (
          await t.h.executor.execute(t.scope, "listChanges", { limit: 10, after: null })
        ).rows.filter((c) => c.kind === "activated");

      it("uses a token once: a retry finds the version live and makes it live once", async () => {
        const t = await off();
        await t.save(sending("Hi"));
        const { confirmation } = await t.preview();
        const first = await t.confirm(confirmation.token);
        expect(first.result).toMatchObject({
          status: "active",
          liveVersion: 1,
          sendApproval: null,
        });
        expect(await t.confirm(confirmation.token)).toEqual(first);
        expect(await activations(t)).toHaveLength(1);
      });

      it("refuses a used token once a newer version is saved, and leaves that version not live", async () => {
        const t = await off();
        await t.save(sending("v1"));
        const { confirmation } = await t.preview();
        await t.confirm(confirmation.token);
        await t.save(sending("v2"));
        await refusal(t.confirm(confirmation.token));
        expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
          liveVersion: 1,
          latestVersion: 2,
        });
        expect(await activations(t)).toHaveLength(1);
      });

      it("lets one of two concurrent confirms with the same token make the version live", async () => {
        const t = await off();
        await t.save(sending("Hi"));
        const { confirmation } = await t.preview();
        const outcomes = await Promise.allSettled([
          t.confirm(confirmation.token),
          t.confirm(confirmation.token),
        ]);
        for (const outcome of outcomes) {
          if (outcome.status === "fulfilled") {
            expect(outcome.value.result).toMatchObject({ liveVersion: 1, sendApproval: null });
          } else {
            expect(outcome.reason).toMatchObject({ code: "confirmation_invalid" });
          }
        }
        expect(outcomes.some((o) => o.status === "fulfilled")).toBe(true);
        expect(await activations(t)).toHaveLength(1);
      });
    });

    it("refuses a used token with another input or credential", async () => {
      const t = await setUp();
      await t.save(sending("Welcome"));
      await t.save(sending("Other"), "other");
      const { confirmation } = await t.preview();
      await t.confirm(confirmation.token);
      await refusal(t.confirm(confirmation.token, "other"));
      await refusal(t.confirm(confirmation.token, "welcome", { keyId: "key_other" }));
      expect(await t.pendingApproval("other")).toBeNull();
    });

    it("refuses a token its committing command used, when no result was recorded, and mints no new link", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const commit = () =>
        t.h.executor.execute(t.scope, "activateWorkflow", {
          by: { kind: "project_key", id: "key_test" },
          id: "welcome",
          approval: {
            links: [{ approverId: "caller", secretHash: "0".repeat(64) }],
            dailyLinkCap: 10,
          },
          confirmation: {
            tokenHash: hashSendConfirmationToken(confirmation.token),
            requestHash: sendRequestHash("api_key:key_contract", "workflows.activate", {
              id: "welcome",
            }),
          },
        });
      const first = await commit();
      expect(first.status).toBe("approval_pending");
      const approval = (await t.pendingApproval())!;
      const links = await t.h.executor.execute(t.scope, "contractApprovalLinks", {
        approvalId: approval.id,
      });
      expect(await commit()).toEqual({ status: "confirmation_invalid" });
      const refused = await refusal(t.confirm(confirmation.token));
      expect(refused.sendConfirmation?.confirmation.token).toMatch(/^cl_conf_/);
      expect(
        await t.h.executor.execute(t.scope, "contractApprovalLinks", { approvalId: approval.id }),
      ).toEqual(links);
    });

    it("after approval_delivery_failed, refuses the used token and delivers on a fresh confirmation", async () => {
      const ada = { id: "apv_ada", email: "ada@approvers.test" };
      const rejectMailTo = [ada.email];
      const t = await setUp({ approvers: [ada], rejectMailTo });
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      await expect(t.confirm(confirmation.token)).rejects.toMatchObject({
        code: "approval_delivery_failed",
      });
      const approval = (await t.pendingApproval())!;
      const links = await t.h.executor.execute(t.scope, "contractApprovalLinks", {
        approvalId: approval.id,
      });

      // The token was used by the commit, but no result was recorded: the retry is refused,
      // mints nothing, and gets a fresh preview to confirm.
      const refused = await refusal(t.confirm(confirmation.token));
      expect(
        await t.h.executor.execute(t.scope, "contractApprovalLinks", { approvalId: approval.id }),
      ).toEqual(links);
      expect(t.client.mails).toEqual([]);

      rejectMailTo.length = 0;
      const delivered = await t.confirm(refused.sendConfirmation!.confirmation.token);
      expect(delivered.result.sendApproval.id).toBe(approval.id);
      expect(t.client.mails.map((m) => m.to)).toEqual([ada.email]);
    });

    it("lets one of two concurrent confirms with the same token commit; the other replays or is refused", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const outcomes = await Promise.allSettled([
        t.confirm(confirmation.token),
        t.confirm(confirmation.token),
      ]);
      const approval = (await t.pendingApproval())!;
      expect(
        await t.h.executor.execute(t.scope, "contractApprovalLinks", { approvalId: approval.id }),
      ).toHaveLength(1);
      const committed = outcomes.filter(
        (o) => o.status === "fulfilled" && o.value.result.approvalLink !== undefined,
      );
      expect(committed).toHaveLength(1);
      for (const outcome of outcomes) {
        if (outcome.status === "fulfilled") {
          expect(outcome.value.result.sendApproval.id).toBe(approval.id);
        } else {
          expect(outcome.reason).toMatchObject({ code: "confirmation_invalid" });
        }
      }
    });

    it("marks a token used only once, so a token another transaction used is refused", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const markUsed = () =>
        t.h.executor.execute(t.scope, "contractMarkSendConfirmationUsed", {
          tokenHash: hashSendConfirmationToken(confirmation.token),
        });
      expect(await markUsed()).toBe(true);
      expect(await markUsed()).toBe(false);
      expect(
        await t.h.executor.execute(t.scope, "contractMarkSendConfirmationUsed", {
          tokenHash: "0".repeat(64),
        }),
      ).toBe(false);
      await refusal(t.confirm(confirmation.token));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("answers each status with its own fields", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const required = await t.preview();
      expect(Object.keys(required).sort()).toEqual(["confirmation", "preview", "status"]);
      expect(required.status).toBe("confirmation_required");
      const done = await t.confirm(required.confirmation.token);
      expect(Object.keys(done).sort()).toEqual(["result", "status"]);
      expect(done.status).toBe("done");
      const replayed = await t.confirm(required.confirmation.token);
      expect(Object.keys(replayed).sort()).toEqual(["result", "status"]);
      await t.save(notSending, "quiet");
      const atOnce = await t.client.call("workflows.activate", { id: "quiet" });
      expect(Object.keys(atOnce as object).sort()).toEqual(["result", "status"]);
      expect(atOnce).toMatchObject({ status: "done" });
    });

    it("counts the preview's recipients only in the preview, never in the commit", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      expect(t.queries.countCustomersSince).toBe(1);
      await t.confirm(confirmation.token);
      expect(t.queries.countCustomersSince).toBe(1);
    });

    it("previews and confirms for a signed-in user's session, bound to that session", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const ann = { userId: "usr_ann" };
      const required = (await t.client.call(
        "workflows.activate",
        { id: "welcome" },
        ann,
      )) as Required;
      expect(required.status).toBe("confirmation_required");
      const done = await t.confirm(required.confirmation.token, "welcome", ann);
      expect(done.result.sendApproval).toMatchObject({ status: "pending" });
      // A session never gets the link (ADR 0041), on the confirm or on its retry.
      expect(done.result.approvalLink).toBeUndefined();
      const retried = await t.confirm(required.confirmation.token, "welcome", ann);
      expect(retried.result.sendApproval.id).toBe(done.result.sendApproval.id);
      expect(retried.result.approvalLink).toBeUndefined();
      expect(retried).toEqual(done);
    });

    it("refuses a session's token for a key, a key's token for a session, and one user's for another", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const ann = { userId: "usr_ann" };
      const bySession = (await t.client.call(
        "workflows.activate",
        { id: "welcome" },
        ann,
      )) as Required;
      await refusal(t.confirm(bySession.confirmation.token));
      await refusal(t.confirm(bySession.confirmation.token, "welcome", { userId: "usr_bob" }));
      const byKey = await t.preview();
      await refusal(t.confirm(byKey.confirmation.token, "welcome", ann));
      expect(await t.pendingApproval()).toBeNull();
    });

    it("keeps the token usable when the daily link cap refuses the approval request", async () => {
      const t = await setUp({ dailyLinkCap: 0 });
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      await expect(t.confirm(confirmation.token)).rejects.toMatchObject({ code: "rate_limited" });
      expect(await t.pendingApproval()).toBeNull();
      const raised = approvalClient(t.h, t.scope, { dailyLinkCap: 10, approvalRequired: true });
      const done = (await raised.call("workflows.activate", {
        id: "welcome",
        confirmation: confirmation.token,
      })) as Done;
      expect(done.result.sendApproval).toMatchObject({ status: "pending" });
    });

    it("stores only the token's hash", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const stored = await t.h.storedText(t.scope);
      expect(stored).not.toContain(confirmation.token);
      expect(stored).toContain(sha256Hex(confirmation.token));
    });

    it("limits the tokens a project is issued per hour", async () => {
      const t = await setUp({ confirmationsPerHour: 2 });
      await t.save(sending("Hi"));
      await t.preview();
      await t.preview();
      await expect(t.preview()).rejects.toMatchObject({ code: "rate_limited" });
      t.h.clock.advance(HOUR_MS);
      expect(await t.preview()).toMatchObject({ status: "confirmation_required" });
    });

    it("over the limit, computes no preview: a call that starts no sends runs, one that would is refused", async () => {
      const t = await setUp({ confirmationsPerHour: 1 });
      await t.save(sending("Hi"));
      await t.save(notSending, "quiet");
      await t.save(sending("Other"), "other");
      const { confirmation } = await t.preview();
      const counted = t.queries.countCustomersSince;
      await expect(t.preview()).rejects.toMatchObject({ code: "rate_limited" });
      expect(t.queries.countCustomersSince).toBe(counted);
      expect(await t.client.call("workflows.activate", { id: "quiet" })).toMatchObject({
        status: "done",
        result: { liveVersion: 1 },
      });
      // A refused token gets no fresh preview or token while the project is over its limit.
      const refused = await refusal(t.confirm(confirmation.token, "other"));
      expect(refused.sendConfirmation).toBeUndefined();
      expect(t.queries.countCustomersSince).toBe(counted);
      expect(await t.pendingApproval()).toBeNull();
      // The token issued before the limit was reached still confirms.
      expect((await t.confirm(confirmation.token)).status).toBe("done");
    });

    it("keeps a used token through its grace period, so a retry still replays after a sweep", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const { confirmation } = await t.preview();
      const first = await t.confirm(confirmation.token);
      t.h.clock.advance(TTL_MS + HOUR_MS / 2);
      // A new issuance sweeps what expired more than the grace period ago, which this token has not.
      await t.preview();
      expect(await t.h.storedText(t.scope)).toContain(sha256Hex(confirmation.token));
      const retried = await t.confirm(confirmation.token);
      expect(retried.result.sendApproval.id).toBe(first.result.sendApproval.id);
    });

    it("deletes expired and used tokens after a grace period", async () => {
      const t = await setUp();
      await t.save(sending("Hi"));
      const used = (await t.preview()).confirmation.token;
      await t.confirm(used);
      const expired = (await t.preview()).confirmation.token;
      t.h.clock.advance(TTL_MS + HOUR_MS);
      await t.preview();
      const stored = await t.h.storedText(t.scope);
      expect(stored).not.toContain(sha256Hex(used));
      expect(stored).not.toContain(sha256Hex(expired));
    });
  });
}
