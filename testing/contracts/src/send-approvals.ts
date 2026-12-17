// SPDX-License-Identifier: AGPL-3.0-only
import {
  hashSendConfirmationToken,
  SEND_APPROVAL_LIFETIME_MS,
  sendRequestHash,
  type Approver,
  type WorkflowDefinition,
} from "@customer-lite/core";
import { approveLatestVersion } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import {
  approvalClient,
  CONTRACT_APP_ORIGIN,
  linkInMail,
  type ActivateOutput,
} from "./approval-client";
import { verifiedExampleTest, type ProjectExecutorHarness } from "./harness";

// Send approval by a human (ADR 0033): where the workspace requires it (ADR 0044), a
// sending version goes live only through a decision posted with the secret of an approval
// link; elsewhere, on the confirming call. Runs on every executor.

const HOUR_MS = 60 * 60 * 1000;

function sending(subject: string): WorkflowDefinition {
  return {
    trigger: { type: "event", event: "signup" },
    steps: [{ id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hello" }],
  };
}

const notSending: WorkflowDefinition = {
  trigger: { type: "event", event: "signup" },
  steps: [{ id: "end", type: "exit" }],
};

/** The approval link of a pending activation; fails the test if there is none. */
function linkOf(output: ActivateOutput): string {
  expect(output.sendApproval).toMatchObject({ status: "pending" });
  expect(output.approvalLink).toEqual(expect.stringMatching(/^https:\/\//));
  return output.approvalLink!;
}

export function describeSendApprovals(harness: () => ProjectExecutorHarness): void {
  describe("send approvals", () => {
    const setUp = async (options: Parameters<typeof approvalClient>[2] = {}) => {
      const h = harness();
      const scope = h.newProject();
      // The workflows here send from team@example.test (ADR 0034).
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const client = approvalClient(h, scope, { approvalRequired: true, ...options });
      const save = (definition: WorkflowDefinition) =>
        h.executor.execute(scope, "upsertWorkflow", {
          by: { kind: "project_key", id: "key_test" },
          id: "welcome",
          name: "Welcome",
          definition,
        });
      const signUp = async (customerId: string) => {
        await h.executor.execute(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
      };
      const subjectsOf = async (customerId: string) =>
        (await h.executor.execute(scope, "listMessages", { customerId, limit: 10 })).items.map(
          (m) => m.subject,
        );
      return { h, scope, client, save, signUp, subjectsOf };
    };

    it("activates a version that sends nothing at once, without an approval", async () => {
      const t = await setUp();
      await t.save(notSending);
      const output = await t.client.activate("welcome");
      expect(output).toMatchObject({ status: "active", liveVersion: 1, sendApproval: null });
      expect(output.approvalLink).toBeUndefined();
    });

    it("leaves a sending workflow unchanged and returns the same pending approval each time", async () => {
      const t = await setUp();
      const saved = await t.save(sending("v1"));
      const first = await t.client.activate("welcome");
      expect(first).toMatchObject({ status: "draft", liveVersion: null, activationEpoch: 0 });
      expect(first.sendApproval).toMatchObject({
        workflowId: "welcome",
        version: 1,
        definitionHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        reentryPolicy: "no-while-active",
        status: "pending",
        decidedBy: null,
        decidedAt: null,
      });
      expect(first.sendApproval.expiresAt).toBe(
        (first.sendApproval.requestedAt as number) + SEND_APPROVAL_LIFETIME_MS,
      );
      const again = await t.client.activate("welcome");
      expect(again.sendApproval).toEqual(first.sendApproval);
      expect(await t.client.get(first.sendApproval.id)).toEqual(first.sendApproval);
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual([]);
      expect(saved).toMatchObject({ status: "saved", workflow: { status: "draft" } });
    });

    it("approving a draft activates exactly the approved version and records the decider", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const pending = await t.client.activate("welcome");
      t.h.clock.advance(1_000);
      const decided = await t.client.decide(linkOf(pending));
      expect(decided).toMatchObject({
        status: 200,
        body: {
          sendApproval: {
            id: pending.sendApproval.id,
            status: "approved",
            decidedBy: "caller",
            decidedAt: t.h.clock.now(),
          },
        },
      });
      expect(await t.client.activate("welcome")).toMatchObject({
        status: "active",
        latestVersion: 1,
        liveVersion: 1,
        activationEpoch: 1,
        sendApproval: null,
      });
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual(["v1"]);
    });

    it("while v2 awaits approval, events keep starting runs on live v1; approving publishes v2", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      await approveLatestVersion({
        activate: () => t.client.activate("welcome"),
        post: t.client.post,
      });
      await t.save(sending("v2"));
      const pending = await t.client.activate("welcome");
      expect(pending).toMatchObject({ status: "active", latestVersion: 2, liveVersion: 1 });
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual(["v1"]);

      expect((await t.client.decide(linkOf(pending))).status).toBe(200);
      const published = await t.client.activate("welcome");
      expect(published).toMatchObject({ liveVersion: 2, activationEpoch: 1, sendApproval: null });
      await t.signUp("bob");
      expect(await t.subjectsOf("bob")).toEqual(["v2"]);
    });

    it("a declined approval does not activate, and the next request needs a new one", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const pending = await t.client.activate("welcome");
      const link = linkOf(pending);
      expect(await t.client.decide(link, "decline")).toMatchObject({
        status: 200,
        body: { sendApproval: { status: "declined", decidedBy: "caller" } },
      });
      expect(await t.client.decide(link, "approve")).toMatchObject({
        status: 409,
        body: { error: { code: "conflict" } },
      });
      const next = await t.client.activate("welcome");
      expect(next).toMatchObject({ status: "draft", liveVersion: null });
      expect(next.sendApproval.id).not.toBe(pending.sendApproval.id);
    });

    it("a link is single-use: once decided, it cannot decide again", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const link = linkOf(await t.client.activate("welcome"));
      expect((await t.client.decide(link)).status).toBe(200);
      for (const decision of ["approve", "decline"] as const) {
        expect(await t.client.decide(link, decision)).toMatchObject({
          status: 409,
          body: { error: { code: "conflict", reason: "approved" } },
        });
      }
    });

    it("an expired approval cannot activate, and reads as expired", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const pending = await t.client.activate("welcome");
      t.h.clock.advance(SEND_APPROVAL_LIFETIME_MS);
      expect(await t.client.get(pending.sendApproval.id)).toMatchObject({ status: "expired" });
      expect(await t.client.decide(linkOf(pending))).toMatchObject({
        status: 409,
        body: { error: { code: "conflict", reason: "expired" } },
      });
      // A new request after expiry gets a new approval, and the next request reuses that one.
      const next = await t.client.activate("welcome");
      expect(next.sendApproval.id).not.toBe(pending.sendApproval.id);
      expect(next).toMatchObject({ status: "draft", liveVersion: null });
      t.h.clock.advance(1_000);
      expect((await t.client.activate("welcome")).sendApproval.id).toBe(next.sendApproval.id);
    });

    it("records a link's delivery time after its delivery, not for a link re-minted meanwhile", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      t.h.clock.advance(1_000);
      const delivered = await t.client.activate("welcome");
      const links = () =>
        t.h.executor.execute(t.scope, "contractApprovalLinks", {
          approvalId: delivered.sendApproval.id,
        });
      expect(await links()).toEqual([
        expect.objectContaining({ approverId: "caller", mailedAt: t.h.clock.now() }),
      ]);

      // Another request re-mints the link while this one is delivering its old secret.
      let remint = true;
      const racing = approvalClient(t.h, t.scope, {
        approvalRequired: true,
        duringDelivery: async ({ links: [link] }) => {
          if (!remint) return;
          remint = false;
          await t.h.executor.execute(t.scope, "contractRemintLink", { linkId: link!.linkId });
        },
      });
      t.h.clock.advance(1_000);
      await racing.activate("welcome");
      expect(await links()).toEqual([expect.objectContaining({ mailedAt: null })]);
    });

    it("a wrong secret, another link's ID, or a malformed body decides nothing", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const link = linkOf(await t.client.activate("welcome"));
      const [path, secret] = link.slice(CONTRACT_APP_ORIGIN.length).split("#") as [string, string];
      const wrong = `${secret.slice(0, -1)}${secret.endsWith("A") ? "B" : "A"}`;
      expect(
        await t.client.post(`${path}/decision`, { secret: wrong, decision: "approve" }),
      ).toEqual({
        status: 404,
        body: { error: { code: "not_found", message: "approval link not found" } },
      });
      const otherLink = path.replace(/[^/]+$/, "apl_unknown");
      expect(
        (await t.client.post(`${otherLink}/decision`, { secret, decision: "approve" })).status,
      ).toBe(404);
      expect((await t.client.post(`${path}/decision`, { secret })).status).toBe(400);
      expect(await t.client.activate("welcome")).toMatchObject({
        status: "draft",
        liveVersion: null,
      });
    });

    it("re-requesting re-mints the secret: the old link stops working and the new one decides", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const first = await t.client.activate("welcome");
      const second = await t.client.activate("welcome");
      expect(second.sendApproval.id).toBe(first.sendApproval.id);
      const [oldPath, oldSecret] = linkOf(first).split("#");
      const [newPath, newSecret] = linkOf(second).split("#");
      // The same link, re-minted: an older mail's link stops working.
      expect(newPath).toBe(oldPath);
      expect(newSecret).not.toBe(oldSecret);
      expect((await t.client.decide(linkOf(first))).status).toBe(404);
      expect((await t.client.decide(linkOf(second))).status).toBe(200);
    });

    it("saving v3 while v2 is pending and activating creates one new approval; v2 reads as superseded", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      await approveLatestVersion({
        activate: () => t.client.activate("welcome"),
        post: t.client.post,
      });
      await t.save(sending("v2"));
      const v2 = await t.client.activate("welcome");
      await t.save(sending("v3"));
      expect(await t.client.get(v2.sendApproval.id)).toMatchObject({
        status: "superseded",
        version: 2,
      });
      expect(await t.client.decide(linkOf(v2))).toMatchObject({
        status: 409,
        body: { error: { message: expect.stringContaining("superseded") } },
      });
      const v3 = await t.client.activate("welcome");
      expect(v3.sendApproval).toMatchObject({ version: 3, status: "pending" });
      expect(v3.sendApproval.id).not.toBe(v2.sendApproval.id);
      expect((await t.client.activate("welcome")).sendApproval.id).toBe(v3.sendApproval.id);
      expect(await t.client.activate("welcome")).toMatchObject({ liveVersion: 1 });
    });

    it("every edit needs a new approval, even back to a definition approved before", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      await approveLatestVersion({
        activate: () => t.client.activate("welcome"),
        post: t.client.post,
      });
      await t.save(sending("v2"));
      // v3 has v1's definition and so v1's definition hash; v1's approval does not carry over.
      await t.save(sending("v1"));
      const v3 = await t.client.activate("welcome");
      expect(v3).toMatchObject({ latestVersion: 3, liveVersion: 1 });
      expect(v3.sendApproval).toMatchObject({ version: 3, status: "pending" });
    });

    it("reactivating a stopped workflow needs a new approval, even for the version that was live", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      await approveLatestVersion({
        activate: () => t.client.activate("welcome"),
        post: t.client.post,
      });
      await t.h.executor.execute(t.scope, "contractStopWorkflow", { workflowId: "welcome" });
      const reactivation = await t.client.activate("welcome");
      expect(reactivation).toMatchObject({ status: "stopped", liveVersion: 1, activationEpoch: 1 });
      expect(reactivation.sendApproval).toMatchObject({ version: 1, status: "pending" });
      expect((await t.client.decide(linkOf(reactivation))).status).toBe(200);
      expect(await t.client.activate("welcome")).toMatchObject({
        status: "active",
        activationEpoch: 2,
      });
    });

    it("an approval is bound to the definition hash it was requested for", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const pending = await t.client.activate("welcome");
      await t.h.executor.execute(t.scope, "contractRebindApproval", {
        approvalId: pending.sendApproval.id,
        definitionHash: "0".repeat(64),
      });
      expect(await t.client.decide(linkOf(pending))).toMatchObject({
        status: 409,
        body: { error: { message: expect.stringContaining("superseded") } },
      });
      expect(await t.client.activate("welcome")).toMatchObject({ status: "draft" });
    });

    it("a change of re-entry policy refuses the decision", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const pending = await t.client.activate("welcome");
      await t.h.executor.execute(t.scope, "contractSetReentryPolicy", {
        workflowId: "welcome",
        policy: "always",
      });
      expect(await t.client.decide(linkOf(pending))).toMatchObject({
        status: 409,
        body: { error: { code: "conflict", reason: "reentry_policy_changed" } },
      });
      expect(await t.client.get(pending.sendApproval.id)).toMatchObject({ status: "pending" });
      // The pending approval binds the old policy, so a new request gets a new approval. The
      // command is run directly, with the token of a preview through the API: the API view
      // cannot show a policy that does not exist yet.
      const preview = (await t.client.call("workflows.activate", { id: "welcome" })) as {
        confirmation: { token: string };
      };
      const next = await t.h.executor.execute(t.scope, "activateWorkflow", {
        by: { kind: "project_key", id: "key_test" },
        id: "welcome",
        approval: {
          links: [{ approverId: "caller", secretHash: "0".repeat(64) }],
          dailyLinkCap: 10,
        },
        confirmation: {
          tokenHash: hashSendConfirmationToken(preview.confirmation.token),
          requestHash: sendRequestHash("api_key:key_contract", "workflows.activate", {
            id: "welcome",
          }),
        },
      });
      expect(next).toMatchObject({
        status: "approval_pending",
        approval: { reentryPolicy: "always" },
      });
      expect(next.status === "approval_pending" && next.approval.id).not.toBe(
        pending.sendApproval.id,
      );
    });

    it("a link of one project cannot decide another project's approval", async () => {
      const t = await setUp();
      const other = await setUp();
      await t.save(sending("v1"));
      await other.save(sending("v1"));
      const mine = linkOf(await t.client.activate("welcome"));
      const theirs = linkOf(await other.client.activate("welcome"));
      // The other project's link ID and secret, sent to this project's path.
      const [, secret] = theirs.split("#");
      const linkId = theirs.split("#")[0]!.split("/").pop();
      const path = mine
        .split("#")[0]!
        .slice(CONTRACT_APP_ORIGIN.length)
        .replace(/[^/]+$/, linkId!);
      expect(
        (await t.client.post(`${path}/decision`, { secret, decision: "approve" })).status,
      ).toBe(404);
      // The other project's path is unknown to this project's control store.
      expect((await t.client.decide(theirs)).status).toBe(404);
      expect(await other.client.activate("welcome")).toMatchObject({ status: "draft" });
    });

    it("over the daily link cap, refuses with rate_limited and creates nothing", async () => {
      const t = await setUp({ dailyLinkCap: 2 });
      await t.save(sending("v1"));
      await t.client.activate("welcome");
      const second = await t.client.activate("welcome");
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "rate_limited" });
      await t.save(sending("v2"));
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "rate_limited" });
      // The refused request for v2 created no approval.
      expect(
        await t.h.executor.execute(t.scope, "contractLatestPendingApproval", {
          workflowId: "welcome",
          version: 2,
        }),
      ).toBeNull();
      expect(await t.client.get(second.sendApproval.id)).toMatchObject({ status: "superseded" });
      // The cap counts per UTC day.
      t.h.clock.advance(24 * HOUR_MS);
      expect((await t.client.activate("welcome")).sendApproval).toMatchObject({ version: 2 });
    });

    it("the view returns the approval's content for the link's secret and decides nothing", async () => {
      const t = await setUp();
      const definition = sending("v1");
      await t.save(definition);
      const pending = await t.client.activate("welcome");
      const viewed = await t.client.view(linkOf(pending));
      expect(viewed).toEqual({
        status: 200,
        body: {
          sendApproval: pending.sendApproval,
          workflow: { id: "welcome", name: "Welcome" },
          definition,
        },
      });
      expect(await t.client.get(pending.sendApproval.id)).toEqual(pending.sendApproval);
      // Viewing again works, and the link still decides afterwards.
      expect((await t.client.view(linkOf(pending))).status).toBe(200);
      expect((await t.client.decide(linkOf(pending))).status).toBe(200);
    });

    it("the view needs the link's secret: a wrong one, another link, or another project gets 404", async () => {
      const t = await setUp();
      const other = await setUp();
      await t.save(sending("v1"));
      await other.save(sending("v1"));
      const link = linkOf(await t.client.activate("welcome"));
      const theirs = linkOf(await other.client.activate("welcome"));
      const [path, secret] = link.slice(CONTRACT_APP_ORIGIN.length).split("#") as [string, string];
      const wrong = `${secret.slice(0, -1)}${secret.endsWith("A") ? "B" : "A"}`;
      const notFound = {
        status: 404,
        body: { error: { code: "not_found", message: "approval link not found" } },
      };
      expect(await t.client.post(`${path}/view`, { secret: wrong })).toEqual(notFound);
      const [, theirSecret] = theirs.split("#");
      const theirLinkId = theirs.split("#")[0]!.split("/").pop()!;
      expect(
        await t.client.post(`${path.replace(/[^/]+$/, theirLinkId)}/view`, { secret: theirSecret }),
      ).toEqual(notFound);
      expect(await t.client.view(theirs)).toEqual(notFound);
      for (const body of [{}, { secret: "" }, { secret, extra: 1 }, "not an object"]) {
        expect(await t.client.post(`${path}/view`, body)).toMatchObject({
          status: 400,
          body: { error: { code: "validation_error" } },
        });
      }
    });

    it("the view refuses what a decision refuses, with the reason", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const decided = await t.client.activate("welcome");
      await t.client.decide(linkOf(decided), "decline");
      const refusal = (reason: string) => ({
        status: 409,
        body: {
          error: {
            code: "conflict",
            message: `the send approval cannot be decided: ${reason}`,
            reason,
          },
        },
      });
      expect(await t.client.view(linkOf(decided))).toEqual(refusal("declined"));

      const superseded = await t.client.activate("welcome");
      await t.save(sending("v2"));
      expect(await t.client.view(linkOf(superseded))).toEqual(refusal("superseded"));

      const expired = await t.client.activate("welcome");
      t.h.clock.advance(SEND_APPROVAL_LIFETIME_MS);
      expect(await t.client.view(linkOf(expired))).toEqual(refusal("expired"));
    });

    it("stores the link secret only as its hash", async () => {
      const t = await setUp();
      await t.save(sending("v1"));
      const link = linkOf(await t.client.activate("welcome"));
      const secret = link.split("#")[1]!;
      const stored = await t.h.storedText(t.scope);
      expect(stored).toContain(link.split("#")[0]!.split("/").pop());
      expect(stored).not.toContain(secret);
      expect(stored).not.toContain(secret.slice(-32));
    });
  });

  // Approval links by mail (ADR 0033, plan row A4b): the workspace's approvers
  // come from the control plane, and each gets their own link through the
  // `email` delivery, which mails them through the SystemMailer.
  describe("approval mail", () => {
    const ada = { id: "apv_ada", email: "ada@approvers.test" };
    const bob = { id: "apv_bob", email: "bob@approvers.test" };

    const setUp = async (
      approvers: Approver[],
      rejectMailTo: string[] = [],
      dailyLinkCap?: number,
    ) => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const client = approvalClient(h, scope, {
        approvers,
        rejectMailTo,
        approvalRequired: true,
        ...(dailyLinkCap === undefined ? {} : { dailyLinkCap }),
      });
      await h.executor.execute(scope, "upsertWorkflow", {
        by: { kind: "project_key", id: "key_test" },
        id: "welcome",
        name: "Welcome",
        definition: sending("v1"),
      });
      const linksOf = async (approvalId: string) =>
        (await h.executor.execute(scope, "contractApprovalLinks", { approvalId })).sort((a, b) =>
          a.approverId.localeCompare(b.approverId),
        );
      const linkTo = (address: string, from = 0) => {
        const mail = client.mails.slice(from).find((m) => m.to === address);
        expect(mail).toBeDefined();
        return linkInMail(mail!);
      };
      return { h, scope, client, linksOf, linkTo };
    };

    it("mails each approver one mail with their own link and no customer data, and returns no link", async () => {
      const t = await setUp([ada, bob]);
      await t.h.executor.execute(t.scope, "upsertCustomer", {
        id: "carol",
        email: "carol@customers.test",
        attributes: { plan: "secret-plan" },
      });
      const output = await t.client.activate("welcome");
      expect(output.sendApproval).toMatchObject({ status: "pending", version: 1 });
      expect(output.approvalLink).toBeUndefined();
      expect(t.client.mails.map((m) => m.to)).toEqual([ada.email, bob.email]);
      const [toAda, toBob] = [t.linkTo(ada.email), t.linkTo(bob.email)];
      expect(toAda).not.toBe(toBob);
      for (const mail of t.client.mails) {
        expect(mail.text.match(/\/approvals\//g)).toHaveLength(1);
        expect(mail.text).not.toContain("carol");
        expect(mail.text).not.toContain("secret-plan");
      }
      const response =
        JSON.stringify(output) + JSON.stringify(await t.client.get(output.sendApproval.id));
      for (const link of [toAda, toBob]) expect(response).not.toContain(link.split("#")[1]);

      expect((await t.client.decide(toBob)).body).toMatchObject({
        sendApproval: { status: "approved", decidedBy: bob.id },
      });
    });

    it("records a link's mailed time only after its mail was accepted", async () => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      let during: unknown;
      const client = approvalClient(h, scope, {
        approvers: [ada],
        approvalRequired: true,
        duringDelivery: async ({ approval }) => {
          during = await h.executor.execute(scope, "contractApprovalLinks", {
            approvalId: approval.id,
          });
        },
      });
      await client.save("welcome", sending("v1"));
      h.clock.advance(1_000);
      const output = await client.activate("welcome");
      expect(during).toEqual([expect.objectContaining({ approverId: ada.id, mailedAt: null })]);
      expect(
        await h.executor.execute(scope, "contractApprovalLinks", {
          approvalId: output.sendApproval.id,
        }),
      ).toEqual([expect.objectContaining({ approverId: ada.id, mailedAt: h.clock.now() })]);
    });

    const approverRemoved = {
      status: 409,
      body: { error: { code: "conflict", reason: "approver_removed" } },
    };

    it("reads the recipients for a view or decision only after the link's secret matched", async () => {
      const t = await setUp([ada]);
      await t.client.activate("welcome");
      const link = t.linkTo(ada.email);
      const [path, secret] = link.slice(CONTRACT_APP_ORIGIN.length).split("#") as [string, string];
      const wrong = `${secret.slice(0, -1)}${secret.endsWith("A") ? "B" : "A"}`;
      const reads = t.client.recipientReads();
      expect((await t.client.post(`${path}/view`, { secret: wrong })).status).toBe(404);
      expect(
        (await t.client.post(`${path}/decision`, { secret: wrong, decision: "approve" })).status,
      ).toBe(404);
      expect(t.client.recipientReads()).toBe(reads);
      expect((await t.client.view(link)).status).toBe(200);
      expect(t.client.recipientReads()).toBe(reads + 1);
    });

    it("refuses to show or decide on the link of an approver removed after it was minted, while another approver's link works", async () => {
      const approvers = [ada, bob];
      const t = await setUp(approvers);
      const pending = await t.client.activate("welcome");
      approvers.splice(1, 1);
      expect(await t.client.view(t.linkTo(bob.email))).toMatchObject(approverRemoved);
      expect(await t.client.decide(t.linkTo(bob.email))).toMatchObject(approverRemoved);
      expect(await t.client.get(pending.sendApproval.id)).toMatchObject({ status: "pending" });
      expect((await t.client.view(t.linkTo(ada.email))).status).toBe(200);
      expect((await t.client.decide(t.linkTo(ada.email))).body).toMatchObject({
        sendApproval: { status: "approved", decidedBy: ada.id },
      });
    });

    it("refuses a removed approver's link whatever its approval became", async () => {
      const approvers = [ada, bob];
      const t = await setUp(approvers);
      const ends: Record<string, (link: string) => unknown> = {
        expired: () => t.h.clock.advance(SEND_APPROVAL_LIFETIME_MS),
        declined: (link) => t.client.decide(link, "decline"),
        superseded: () => t.client.save("welcome", sending("v2")),
        approved: (link) => t.client.decide(link),
      };
      for (const end of Object.values(ends)) {
        const mailed = t.client.mails.length;
        await t.client.activate("welcome");
        const theirs = t.linkTo(bob.email, mailed);
        await end(t.linkTo(ada.email, mailed));
        approvers.splice(1, 1);
        expect(await t.client.view(theirs)).toMatchObject(approverRemoved);
        expect(await t.client.decide(theirs)).toMatchObject(approverRemoved);
        approvers.push(bob);
      }
    });

    it("lets only the current delivery's recipients view or decide: a caller's link under email, an approver's under response", async () => {
      // Minted with `response`, decided after a switch to `email`.
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const byResponse = approvalClient(h, scope, { approvalRequired: true });
      const byEmail = approvalClient(h, scope, { approvers: [ada], approvalRequired: true });
      await byResponse.save("welcome", sending("v1"));
      const callerLink = linkOf(await byResponse.activate("welcome"));
      expect(await byEmail.view(callerLink)).toMatchObject(approverRemoved);
      expect(await byEmail.decide(callerLink)).toMatchObject(approverRemoved);

      // Minted with `email`, decided after a switch to `response`.
      await byResponse.save("welcome", sending("v2"));
      await byEmail.activate("welcome");
      const adaLink = linkInMail(byEmail.mails.at(-1)!);
      expect(await byResponse.view(adaLink)).toMatchObject(approverRemoved);
      expect(await byResponse.decide(adaLink)).toMatchObject(approverRemoved);
      expect((await byEmail.view(adaLink)).status).toBe(200);
      expect((await byEmail.decide(adaLink)).status).toBe(200);
    });

    it("after a re-request, the earlier link of every approver, removed ones included, cannot decide", async () => {
      const approvers = [ada, bob];
      const t = await setUp(approvers);
      const pending = await t.client.activate("welcome");
      const [adaFirst, bobFirst] = [t.linkTo(ada.email), t.linkTo(bob.email)];

      // Bob is removed, the approval is requested again, and then Bob is an approver again.
      approvers.splice(1, 1);
      const mailed = t.client.mails.length;
      await t.client.activate("welcome");
      expect(t.client.mails.slice(mailed).map((m) => m.to)).toEqual([ada.email]);
      // The removed approver's link is gone.
      expect(await t.linksOf(pending.sendApproval.id)).toEqual([
        expect.objectContaining({ approverId: ada.id, mailedAt: expect.any(Number) }),
      ]);
      approvers.push(bob);

      expect((await t.client.decide(adaFirst)).status).toBe(404);
      expect((await t.client.decide(bobFirst)).status).toBe(404);
      expect((await t.client.decide(t.linkTo(ada.email, mailed))).status).toBe(200);
    });

    it("on a partial failure, answers approval_delivery_failed with counts, and a retry mails only the approvers who got none", async () => {
      const rejectMailTo = [bob.email];
      const t = await setUp([ada, bob], rejectMailTo);
      const failure = await t.client.activate("welcome").catch((error: unknown) => error);
      expect(failure).toMatchObject({
        code: "approval_delivery_failed",
        delivery: { delivered: 1, total: 2 },
      });
      expect(JSON.stringify(failure)).not.toContain("approvers.test");
      expect(t.client.mails.map((m) => m.to)).toEqual([ada.email]);
      const adaFirst = t.linkTo(ada.email);
      const approval = await t.h.executor.execute(t.scope, "contractLatestPendingApproval", {
        workflowId: "welcome",
        version: 1,
      });
      expect(await t.linksOf(approval!.id)).toEqual([
        expect.objectContaining({ approverId: ada.id, mailedAt: expect.any(Number) }),
        expect.objectContaining({ approverId: bob.id, mailedAt: null }),
      ]);

      // Still refused: only Bob is tried again, and Ada's link keeps working.
      await expect(t.client.activate("welcome")).rejects.toMatchObject({
        delivery: { delivered: 0, total: 1 },
      });
      rejectMailTo.length = 0;
      const retried = await t.client.activate("welcome");
      expect(retried.sendApproval.id).toBe(approval!.id);
      expect(t.client.mails.slice(1).map((m) => m.to)).toEqual([bob.email]);
      expect(await t.linksOf(approval!.id)).toEqual([
        expect.objectContaining({ approverId: ada.id, mailedAt: expect.any(Number) }),
        expect.objectContaining({ approverId: bob.id, mailedAt: expect.any(Number) }),
      ]);
      // One request, however many tries it took to mail its links (ADR 0057).
      const listed = (await t.client.call("changes.list", {})) as { changes: { kind: string }[] };
      expect(listed.changes.map((c) => c.kind).sort()).toEqual([
        "approval_requested",
        "version_saved",
      ]);
      // Ada's first link was never replaced.
      expect((await t.client.decide(adaFirst)).body).toMatchObject({
        sendApproval: { status: "approved", decidedBy: ada.id },
      });
    });

    it("keeps a delivered approver's link through a retry, until every link was delivered once", async () => {
      const rejectMailTo = [bob.email];
      const t = await setUp([ada, bob], rejectMailTo);
      await t.client.activate("welcome").catch(() => {});
      const adaFirst = t.linkTo(ada.email);
      rejectMailTo.length = 0;
      await t.client.activate("welcome");
      // Every link is delivered now, so the next request is a resend to everyone.
      const mailed = t.client.mails.length;
      await t.client.activate("welcome");
      expect(t.client.mails.slice(mailed).map((m) => m.to)).toEqual([ada.email, bob.email]);
      expect((await t.client.decide(adaFirst)).status).toBe(404);
    });

    it("mails every approver in a request started under the daily link cap, then refuses until the next UTC day", async () => {
      const cy = { id: "apv_cy", email: "cy@approvers.test" };
      const approvers = [ada, bob];
      const t = await setUp(approvers, [], 3);
      await t.client.activate("welcome");
      // Two of three used: the request goes past the cap rather than leave an approver out.
      await t.client.activate("welcome");
      expect(t.client.mails).toHaveLength(4);
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "rate_limited" });
      expect(t.client.mails).toHaveLength(4);

      // More approvers than the cap are still mailed, once a day.
      t.h.clock.advance(24 * HOUR_MS);
      approvers.push(cy, { id: "apv_dee", email: "dee@approvers.test" });
      await t.client.activate("welcome");
      expect(t.client.mails.slice(4).map((m) => m.to)).toEqual(approvers.map((a) => a.email));
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "rate_limited" });
      expect((await t.client.decide(t.linkTo(cy.email))).status).toBe(200);
    });

    it("refuses a retry once the daily link cap is reached, and keeps the delivered links deciding", async () => {
      const rejectMailTo = [bob.email];
      const approvers = [ada, bob];
      const t = await setUp(approvers, rejectMailTo, 2);
      // Start at 01:00 UTC so the link is still valid when the daily cap resets 23 hours later.
      const day = 24 * HOUR_MS;
      t.h.clock.advance(day - (t.h.clock.now() % day) + HOUR_MS);
      await expect(t.client.activate("welcome")).rejects.toMatchObject({
        code: "approval_delivery_failed",
      });
      rejectMailTo.length = 0;
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "rate_limited" });
      expect((await t.client.view(t.linkTo(ada.email))).status).toBe(200);
      // A refused request writes nothing: it deletes no link either.
      approvers.shift();
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "rate_limited" });
      approvers.unshift(ada);
      expect((await t.client.view(t.linkTo(ada.email))).status).toBe(200);

      t.h.clock.advance(23 * HOUR_MS);
      await t.client.activate("welcome");
      expect(t.client.mails.map((m) => m.to)).toEqual([ada.email, bob.email]);
      expect((await t.client.decide(t.linkTo(ada.email))).status).toBe(200);
    });

    it("refuses a sending version with no_approvers when the workspace has none, and creates nothing", async () => {
      const t = await setUp([]);
      await expect(t.client.activate("welcome")).rejects.toMatchObject({ code: "no_approvers" });
      expect(
        await t.h.executor.execute(t.scope, "contractLatestPendingApproval", {
          workflowId: "welcome",
          version: 1,
        }),
      ).toBeNull();
      expect(t.client.mails).toEqual([]);

      // A version that sends nothing needs no approver.
      await t.client.save("welcome", notSending);
      expect(await t.client.activate("welcome")).toMatchObject({ status: "active" });
    });
  });

  // The sender check when an approval is requested (ADR 0034): the version's
  // `from` domains, normalized when the version is saved and again in the check,
  // must be verified in the project store's replica, before anything is created.
  describe("sender check at approval", () => {
    const sendingFrom = (...froms: string[]): WorkflowDefinition => ({
      trigger: { type: "event", event: "signup" },
      steps: froms.map((from, i) => ({
        id: `mail-${i}`,
        type: "send_email" as const,
        from,
        subject: "Hi",
        body: "Hello",
      })),
    });

    const setUp = async (verifiedDomains: string[] | null) => {
      const h = harness();
      const scope = h.newProject();
      if (verifiedDomains !== null) {
        await h.executor.execute(scope, "replaceSenderReplica", {
          version: 1,
          providerTenant: null,
          providerRegion: null,
          verifiedDomains,
          workspaceState: "open",
        });
      }
      // A cap of one link: a refused request must not have counted one.
      const client = approvalClient(h, scope, { dailyLinkCap: 1, approvalRequired: true });
      return { h, scope, client };
    };

    /** Expects activation to be refused with nothing created, nothing changed, and no mail. */
    const expectRefused = async (t: Awaited<ReturnType<typeof setUp>>, version = 1) => {
      await expect(t.client.activate("welcome")).rejects.toMatchObject({
        code: "sender_not_verified",
        message: expect.stringContaining("mail-"),
      });
      expect(
        await t.h.executor.execute(t.scope, "contractLatestPendingApproval", {
          workflowId: "welcome",
          version,
        }),
      ).toBeNull();
      await t.h.executor.execute(t.scope, "upsertCustomer", {
        id: "ada",
        email: "ada@example.test",
      });
      await t.h.executor.execute(t.scope, "ingestEvent", { customerId: "ada", name: "signup" });
      expect(
        (await t.h.executor.execute(t.scope, "listMessages", { customerId: "ada", limit: 10 }))
          .items,
      ).toEqual([]);
    };

    it("refuses a version whose from domain is not verified, and creates no approval", async () => {
      const t = await setUp(["other.test", "mail.example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      await expectRefused(t);
      expect(await t.client.save("welcome", sendingFrom("team@example.test"))).toMatchObject({
        latestVersion: 1,
      });
      // Once the domain is verified the same version gets its approval: the refusal used no link.
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test"],
        workspaceState: "open",
      });
      expect((await t.client.activate("welcome")).sendApproval).toMatchObject({
        version: 1,
        status: "pending",
      });
    });

    it("refuses when the project store has no replica", async () => {
      const t = await setUp(null);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      await expectRefused(t);
    });

    it("refuses when any send step's from domain is not verified", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test", "team@other.test"));
      await expect(t.client.activate("welcome")).rejects.toMatchObject({
        code: "sender_not_verified",
        message: expect.stringContaining('"mail-1"'),
      });
    });

    it("refuses a published workflow's new version from an unverified domain, and keeps the live one", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      const client = approvalClient(t.h, t.scope, { approvalRequired: true });
      await approveLatestVersion({ activate: () => client.activate("welcome"), post: client.post });
      await t.client.save("welcome", sendingFrom("team@other.test"));
      await expect(client.activate("welcome")).rejects.toMatchObject({
        code: "sender_not_verified",
      });
      const v2 = await t.h.executor.execute(t.scope, "contractLatestPendingApproval", {
        workflowId: "welcome",
        version: 2,
      });
      expect(v2).toBeNull();
      // Saving the same definition again reads the workflow back unchanged.
      expect(await t.client.save("welcome", sendingFrom("team@other.test"))).toMatchObject({
        status: "active",
        liveVersion: 1,
        latestVersion: 2,
      });
    });

    it("refuses to reactivate a stopped workflow whose domain was removed since its approval", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      const client = approvalClient(t.h, t.scope, { approvalRequired: true });
      await approveLatestVersion({ activate: () => client.activate("welcome"), post: client.post });
      await t.h.executor.execute(t.scope, "contractStopWorkflow", { workflowId: "welcome" });
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      await expect(client.activate("welcome")).rejects.toMatchObject({
        code: "sender_not_verified",
      });
    });

    it("refuses to approve a pending approval once its domain is removed, and changes nothing", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      const client = approvalClient(t.h, t.scope, { approvalRequired: true });
      const pending = await client.activate("welcome");
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      expect(await client.decide(linkOf(pending))).toMatchObject({
        status: 409,
        body: {
          error: { code: "conflict", reason: "sender_not_verified" },
        },
      });
      expect(await client.get(pending.sendApproval.id)).toMatchObject({ status: "pending" });
      expect(await t.client.save("welcome", sendingFrom("team@example.test"))).toMatchObject({
        status: "draft",
        liveVersion: null,
      });
      // Once the domain is verified again, the same link approves.
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        version: 3,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test"],
        workspaceState: "open",
      });
      expect((await client.decide(linkOf(pending))).status).toBe(200);
    });

    it("shows a pending approval whose domain was removed, so it can still be declined", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      const client = approvalClient(t.h, t.scope, { approvalRequired: true });
      const pending = await client.activate("welcome");
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      expect(await client.view(linkOf(pending))).toMatchObject({
        status: 200,
        body: { sendApproval: { status: "pending" } },
      });
    });

    it("lets a pending approval be declined after its domain is removed", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      const client = approvalClient(t.h, t.scope, { approvalRequired: true });
      const pending = await client.activate("welcome");
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        version: 2,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "open",
      });
      expect((await client.decide(linkOf(pending), "decline")).status).toBe(200);
      expect(await client.get(pending.sendApproval.id)).toMatchObject({ status: "declined" });
    });

    it("lets a version from a verified domain request its approval", async () => {
      const t = await setUp(["example.test"]);
      await t.client.save("welcome", sendingFrom("team@example.test"));
      expect((await t.client.activate("welcome")).sendApproval).toMatchObject({
        status: "pending",
      });
    });

    it("saves the from domain normalized: upper case and a trailing dot match", async () => {
      const t = await setUp(["example.test"]);
      const saved = await t.client.save("welcome", sendingFrom("Team@Example.TEST."));
      // The local part is kept as written; only the domain is normalized.
      expect(saved.definition.steps[0]).toMatchObject({ from: "Team@example.test" });
      expect(await t.client.save("welcome", sendingFrom("Team@example.test"))).toMatchObject({
        latestVersion: 1,
      });
      expect((await t.client.activate("welcome")).sendApproval).toMatchObject({
        status: "pending",
      });
    });

    it("saves an IDN from in A-labels, verifies it at approval, and claims its message", async () => {
      const t = await setUp(["xn--bcher-kva.example"]);
      const saved = await t.client.save("welcome", sendingFrom("team@Bücher.example"));
      expect(saved.definition.steps[0]).toMatchObject({ from: "team@xn--bcher-kva.example" });
      const client = approvalClient(t.h, t.scope, { approvalRequired: true });
      await approveLatestVersion({ activate: () => client.activate("welcome"), post: client.post });
      await t.h.executor.execute(t.scope, "upsertCustomer", {
        id: "ada",
        email: "ada@example.test",
      });
      await t.h.executor.execute(t.scope, "ingestEvent", { customerId: "ada", name: "signup" });
      const [message] = (
        await t.h.executor.execute(t.scope, "listMessages", {
          customerId: "ada",
          limit: 10,
        })
      ).items;
      expect(
        await t.h.executor.execute(t.scope, "claimSend", {
          messageId: message!.id,
          provider: "fake",
        }),
      ).toMatchObject({ status: "claimed" });
    });

    it("refuses to save a from whose domain is not a domain name", async () => {
      const t = await setUp(["example.test"]);
      for (const from of ["team@xn--a.example", "team@bad-.example", "team@example"]) {
        await expect(t.client.save("welcome", sendingFrom(from))).rejects.toMatchObject({
          code: "validation_error",
          issues: [expect.objectContaining({ path: "definition.steps.0.from" })],
        });
      }
    });

    it("reads each project's own replica: another project's verified domain does not verify this one", async () => {
      const verified = await setUp(["example.test"]);
      const h = verified.h;
      const unverified = h.newProject();
      const client = approvalClient(h, unverified, { approvalRequired: true });
      await verified.client.save("welcome", sendingFrom("team@example.test"));
      await client.save("welcome", sendingFrom("team@example.test"));
      await expect(client.activate("welcome")).rejects.toMatchObject({
        code: "sender_not_verified",
      });
      expect((await verified.client.activate("welcome")).sendApproval).toMatchObject({
        status: "pending",
      });
    });
  });

  // The workspace setting of ADR 0044, off by default (ADR 0060): with it off, a sending version
  // goes live on the confirming call, with no approval and no mail.
  describe("send approval off", () => {
    const ada = { id: "apv_ada", email: "ada@approvers.test" };

    const setUp = async (options: Parameters<typeof approvalClient>[2] = {}) => {
      const h = harness();
      const scope = h.newProject();
      await h.executor.execute(scope, "replaceSenderReplica", verifiedExampleTest);
      const client = approvalClient(h, scope, options);
      const signUp = async (customerId: string) => {
        await h.executor.execute(scope, "upsertCustomer", {
          id: customerId,
          email: `${customerId}@example.test`,
        });
        await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
      };
      const subjectsOf = async (customerId: string) =>
        (await h.executor.execute(scope, "listMessages", { customerId, limit: 10 })).items.map(
          (m) => m.subject,
        );
      const pendingOf = (version: number) =>
        h.executor.execute(scope, "contractLatestPendingApproval", {
          workflowId: "welcome",
          version,
        });
      return { h, scope, client, signUp, subjectsOf, pendingOf };
    };

    it("is the default: a sending version goes live at once, mails nothing, and returns no approval", async () => {
      const t = await setUp({ approvers: [ada] });
      await t.client.save("welcome", sending("v1"));
      const output = await t.client.activate("welcome");
      expect(output).toMatchObject({
        status: "active",
        latestVersion: 1,
        liveVersion: 1,
        activationEpoch: 1,
        sendApproval: null,
      });
      expect(output.approvalLink).toBeUndefined();
      expect(t.client.mails).toEqual([]);
      expect(t.client.recipientReads()).toBe(0);
      expect(await t.pendingOf(1)).toBeNull();
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual(["v1"]);
    });

    it("publishes a new sending version of an active workflow at once", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      await t.client.activate("welcome");
      await t.client.save("welcome", sending("v2"));
      expect(await t.client.activate("welcome")).toMatchObject({
        status: "active",
        liveVersion: 2,
        activationEpoch: 1,
        sendApproval: null,
      });
      await t.signUp("bob");
      expect(await t.subjectsOf("bob")).toEqual(["v2"]);
    });

    it("previews that no approval is required, and still needs the confirming call", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      const preview = await t.client.call("workflows.activate", { id: "welcome" });
      expect(preview).toMatchObject({
        status: "confirmation_required",
        preview: { approvalRequired: false },
      });
      expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
        status: "draft",
        liveVersion: null,
      });
    });

    it("refuses a token previewed with approval off once approval is turned on, and the reverse", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      const off = (await t.client.call("workflows.activate", { id: "welcome" })) as {
        confirmation: { token: string };
      };
      t.client.setApprovalRequired(true);
      await expect(
        t.client.call("workflows.activate", {
          id: "welcome",
          confirmation: off.confirmation.token,
        }),
      ).rejects.toMatchObject({ code: "confirmation_invalid" });
      const on = (await t.client.call("workflows.activate", { id: "welcome" })) as {
        confirmation: { token: string };
      };
      t.client.setApprovalRequired(false);
      await expect(
        t.client.call("workflows.activate", { id: "welcome", confirmation: on.confirmation.token }),
      ).rejects.toMatchObject({ code: "confirmation_invalid" });
      expect(await t.pendingOf(1)).toBeNull();
    });

    it("still refuses a sending version from an unverified domain with sender_not_verified", async () => {
      const h = harness();
      const scope = h.newProject();
      const client = approvalClient(h, scope);
      await client.save("welcome", sending("v1"));
      await expect(client.activate("welcome")).rejects.toMatchObject({
        code: "sender_not_verified",
      });
      expect(await client.call("workflows.get", { id: "welcome" })).toMatchObject({
        status: "draft",
        liveVersion: null,
      });
    });

    it("goes live in a workspace with no approvers", async () => {
      const t = await setUp({ approvers: [] });
      await t.client.save("welcome", sending("v1"));
      expect(await t.client.activate("welcome")).toMatchObject({ status: "active" });
    });

    it("returns no link with response delivery, where approval on returns the caller's link", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      t.client.setApprovalRequired(true);
      expect(linkOf(await t.client.activate("welcome"))).toEqual(expect.any(String));
      await t.client.save("welcome", sending("v2"));
      t.client.setApprovalRequired(false);
      const live = await t.client.activate("welcome");
      expect(live).toMatchObject({ status: "active", liveVersion: 2, sendApproval: null });
      expect(live.approvalLink).toBeUndefined();
    });

    it("cancels the latest version's pending approval when it goes live directly", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      t.client.setApprovalRequired(true);
      const pending = await t.client.activate("welcome");
      const link = linkOf(pending);
      t.client.setApprovalRequired(false);
      expect(await t.client.get(pending.sendApproval.id)).toMatchObject({ status: "pending" });
      expect(await t.client.activate("welcome")).toMatchObject({
        status: "active",
        liveVersion: 1,
        sendApproval: null,
      });
      expect(await t.client.get(pending.sendApproval.id)).toMatchObject({ status: "cancelled" });
      expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
        pendingApproval: null,
      });
      expect((await t.client.decide(link)).status).toBe(409);
    });

    it("lets a pending approval be approved through its link after approval is turned off", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      t.client.setApprovalRequired(true);
      const pending = await t.client.activate("welcome");
      t.client.setApprovalRequired(false);
      expect((await t.client.decide(linkOf(pending))).status).toBe(200);
      expect(await t.client.call("workflows.get", { id: "welcome" })).toMatchObject({
        status: "active",
        liveVersion: 1,
      });
    });

    it("turning approval on leaves the live version live, and the next sending version waits", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      await t.client.activate("welcome");
      t.client.setApprovalRequired(true);
      await t.client.save("welcome", sending("v2"));
      const pending = await t.client.activate("welcome");
      expect(pending).toMatchObject({ status: "active", liveVersion: 1, latestVersion: 2 });
      expect(pending.sendApproval).toMatchObject({ status: "pending", version: 2 });
      await t.signUp("ada");
      expect(await t.subjectsOf("ada")).toEqual(["v1"]);
    });

    it("records the version made live as the caller's change, with no approval", async () => {
      const t = await setUp();
      await t.client.save("welcome", sending("v1"));
      await t.client.activate("welcome");
      const changes = await t.h.executor.execute(t.scope, "listChanges", {
        limit: 10,
        after: null,
      });
      expect(changes.rows.map((c) => c.kind).sort()).toEqual(["activated", "version_saved"]);
      expect(changes.rows.find((c) => c.kind === "activated")).toMatchObject({
        by: { kind: "project_key", id: "key_contract" },
        sendApprovalId: null,
      });
    });
  });
}
