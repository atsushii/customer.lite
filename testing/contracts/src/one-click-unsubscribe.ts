// SPDX-License-Identifier: AGPL-3.0-only
import {
  actions,
  type ActionDeps,
  type ClaimSendResult,
  type ProjectScope,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";

// One-click unsubscribe (RFC 8058, ADR 0024, ADR 0036) on every target: the
// claim of a marketing message mints a token whose hash alone is stored, and the
// `/u/*` endpoint unsubscribes the message's customer in its own project only.

const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";

function unsubscribeEndpoint() {
  const found = actions.find((a) => a.name === "customers.unsubscribeByLink");
  if (found?.kind !== "endpoint") throw new Error("no unsubscribe endpoint");
  return found;
}

/** Posts to `/u/:projectId/:messageId/:token` through the endpoint's handler, with a control plane that knows `projects`. */
async function post(
  h: ProjectExecutorHarness,
  projects: readonly ProjectScope[],
  params: { projectId: string; messageId: string; token: string },
) {
  const deps = {
    executor: h.executor,
    controlStore: {
      findApiKey: async () => null,
      recordApiKeyUse: async () => {},
      findProject: async (projectId: string) =>
        projects.find((p) => p.projectId === projectId) ?? null,
    },
  } as unknown as ActionDeps;
  return unsubscribeEndpoint().handler(
    { deps, params },
    {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: ONE_CLICK_BODY,
    },
  );
}

const twoMarketingWorkflows = ["welcome", "news"];

/** A project whose customer `ada` has one queued marketing message per workflow. */
async function queuedMessages(h: ProjectExecutorHarness, scope: ProjectScope) {
  await h.executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  for (const id of twoMarketingWorkflows) {
    await h.executor.execute(scope, "upsertWorkflow", {
      by: { kind: "project_key", id: "key_test" },
      id,
      name: id,
      definition: {
        trigger: { type: "event", event: "signup" },
        steps: [
          { id: "mail", type: "send_email", from: "team@example.test", subject: id, body: "Hi" },
        ],
      },
    });
    const client = approvalClient(h, scope);
    await client.activate(id);
  }
  await h.executor.execute(scope, "upsertCustomer", { id: "ada", email: "ada@example.test" });
  await h.executor.execute(scope, "ingestEvent", { customerId: "ada", name: "signup" });
  const messages = (
    await h.executor.execute(scope, "listMessages", {
      customerId: "ada",
      limit: 10,
    })
  ).items;
  expect(messages.map((m) => m.state)).toEqual(["queued", "queued"]);
  return messages;
}

async function claimed(h: ProjectExecutorHarness, scope: ProjectScope, messageId: string) {
  const claim: ClaimSendResult = await h.executor.execute(scope, "claimSend", {
    messageId,
    provider: "fake",
  });
  if (claim.status !== "claimed") throw new Error(`not claimed: ${JSON.stringify(claim)}`);
  return claim;
}

export function describeOneClickUnsubscribe(harness: () => ProjectExecutorHarness): void {
  describe("one-click unsubscribe", () => {
    it("gives a claimed marketing message a prefixed token and stores only its hash", async () => {
      const h = harness();
      const scope = h.newProject();
      const [message] = await queuedMessages(h, scope);
      const claim = await claimed(h, scope, message!.id);
      expect(claim.context.stream).toBe("marketing");
      expect(claim.unsubscribeToken).toMatch(/^cl_unsub_[A-Za-z0-9_-]{43}$/);
      const stored = await h.storedText(scope);
      expect(stored).not.toContain(claim.unsubscribeToken!);
      expect(stored).not.toContain(claim.unsubscribeToken!.slice("cl_unsub_".length));
    });

    it("unsubscribes with a valid token, and the pre-send recheck then skips the customer's queued mail", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent, queued] = await queuedMessages(h, scope);
      const claim = await claimed(h, scope, sent!.id);

      const result = await post(h, [scope], {
        projectId: scope.projectId,
        messageId: sent!.id,
        token: claim.unsubscribeToken!,
      });
      expect(result).toEqual({ status: 200, body: { unsubscribed: true } });
      const customer = await h.executor.execute(scope, "getCustomer", { id: "ada" });
      expect(customer?.unsubscribedAt).toBe(h.clock.now());

      expect(
        await h.executor.execute(scope, "claimSend", { messageId: queued!.id, provider: "fake" }),
      ).toEqual({
        status: "not_claimable",
        state: "skipped",
      });
      expect(await h.executor.execute(scope, "getMessage", { id: queued!.id })).toMatchObject({
        state: "skipped",
        reason: "unsubscribed",
        attemptCount: 0,
      });
    });

    it("records the unsubscribe on the message whose link did it, and on no other", async () => {
      const h = harness();
      const scope = h.newProject();
      const [first, second] = await queuedMessages(h, scope);
      const firstClaim = await claimed(h, scope, first!.id);
      const secondClaim = await claimed(h, scope, second!.id);
      const message = (id: string) => h.executor.execute(scope, "getMessage", { id });
      expect((await message(first!.id))?.unsubscribedAt).toBe(null);

      const unsubscribedAt = h.clock.now();
      await post(h, [scope], {
        projectId: scope.projectId,
        messageId: first!.id,
        token: firstClaim.unsubscribeToken!,
      });
      expect((await message(first!.id))?.unsubscribedAt).toBe(unsubscribedAt);
      expect((await message(second!.id))?.unsubscribedAt).toBe(null);

      // The customer is already unsubscribed: the second link unsubscribes no one, so it is
      // not counted, and the first message keeps its time.
      h.clock.advance(60_000);
      expect(
        await post(h, [scope], {
          projectId: scope.projectId,
          messageId: second!.id,
          token: secondClaim.unsubscribeToken!,
        }),
      ).toEqual({ status: 200, body: { unsubscribed: true } });
      expect((await message(first!.id))?.unsubscribedAt).toBe(unsubscribedAt);
      expect((await message(second!.id))?.unsubscribedAt).toBe(null);
    });

    it("changes nothing on a repeated POST", async () => {
      const h = harness();
      const scope = h.newProject();
      const [message] = await queuedMessages(h, scope);
      const claim = await claimed(h, scope, message!.id);
      const params = {
        projectId: scope.projectId,
        messageId: message!.id,
        token: claim.unsubscribeToken!,
      };
      expect((await post(h, [scope], params)).status).toBe(200);
      const first = await h.executor.execute(scope, "getCustomer", { id: "ada" });
      const before = await h.storedText(scope);

      h.clock.advance(60_000);
      expect(await post(h, [scope], params)).toEqual({ status: 200, body: { unsubscribed: true } });
      expect(await h.executor.execute(scope, "getCustomer", { id: "ada" })).toEqual(first);
      expect(await h.storedText(scope)).toBe(before);
    });

    it("refuses a wrong, tampered, or another message's token with the same answer as an unknown link", async () => {
      const h = harness();
      const scope = h.newProject();
      const [first, second] = await queuedMessages(h, scope);
      const claim = await claimed(h, scope, first!.id);
      const token = claim.unsubscribeToken!;
      const last = token.at(-1) === "A" ? "B" : "A";
      const unknownLink = await post(h, [scope], {
        projectId: scope.projectId,
        messageId: "msg_unknown",
        token,
      });
      expect(unknownLink.status).toBe(404);

      const before = await h.storedText(scope);
      for (const params of [
        { messageId: first!.id, token: `${token.slice(0, -1)}${last}` },
        { messageId: first!.id, token: "cl_unsub_" },
        { messageId: first!.id, token: token.slice("cl_unsub_".length) },
        // The second message was never claimed, so it has no token at all.
        { messageId: second!.id, token },
      ]) {
        expect(await post(h, [scope], { projectId: scope.projectId, ...params })).toEqual(
          unknownLink,
        );
      }
      expect(await h.storedText(scope)).toBe(before);
      expect((await h.executor.execute(scope, "getCustomer", { id: "ada" }))?.unsubscribedAt).toBe(
        null,
      );
    });

    it("gives a retried attempt a new token and retires the token of the attempt that was not sent", async () => {
      const h = harness();
      const scope = h.newProject();
      const [message] = await queuedMessages(h, scope);
      const first = await claimed(h, scope, message!.id);
      await h.executor.execute(scope, "recordOutcome", {
        messageId: message!.id,
        attemptId: first.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "rejected", retryable: true, providerReason: "throttled" },
      });
      h.clock.advance(60 * 60 * 1000);
      const second = await claimed(h, scope, message!.id);
      expect(second.unsubscribeToken).not.toBe(first.unsubscribeToken);

      const params = { projectId: scope.projectId, messageId: message!.id };
      expect((await post(h, [scope], { ...params, token: first.unsubscribeToken! })).status).toBe(
        404,
      );
      expect(await post(h, [scope], { ...params, token: second.unsubscribeToken! })).toEqual({
        status: 200,
        body: { unsubscribed: true },
      });
    });

    it("keeps the link of an attempt with an unknown outcome working, after the outcome expires too", async () => {
      const h = harness();
      const scope = h.newProject();
      const [message] = await queuedMessages(h, scope);
      const claim = await claimed(h, scope, message!.id);
      await h.executor.execute(scope, "recordOutcome", {
        messageId: message!.id,
        attemptId: claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "unknown", providerReason: "connection_reset" },
      });
      // The unknown window is 72 hours; past it, the due-work pass fails the message.
      h.clock.advance(73 * 60 * 60 * 1000);
      await h.fireWake(scope);
      expect(await h.executor.execute(scope, "getMessage", { id: message!.id })).toMatchObject({
        state: "failed",
        reason: "outcome_unknown",
      });

      expect(
        await post(h, [scope], {
          projectId: scope.projectId,
          messageId: message!.id,
          token: claim.unsubscribeToken!,
        }),
      ).toEqual({ status: 200, body: { unsubscribed: true } });
      expect((await h.executor.execute(scope, "getCustomer", { id: "ada" }))?.unsubscribedAt).toBe(
        h.clock.now(),
      );
    });

    it("cannot unsubscribe in another project with a token of this one", async () => {
      const h = harness();
      const a = h.newProject();
      const b = h.newProject();
      const [inA] = await queuedMessages(h, a);
      await queuedMessages(h, b);
      const claim = await claimed(h, a, inA!.id);
      const unknownLink = await post(h, [a, b], {
        projectId: b.projectId,
        messageId: "msg_unknown",
        token: claim.unsubscribeToken!,
      });

      const crossed = await post(h, [a, b], {
        projectId: b.projectId,
        messageId: inA!.id,
        token: claim.unsubscribeToken!,
      });
      expect(crossed).toEqual(unknownLink);
      expect(crossed.status).toBe(404);
      expect((await h.executor.execute(b, "getCustomer", { id: "ada" }))?.unsubscribedAt).toBe(
        null,
      );
      expect((await h.executor.execute(a, "getCustomer", { id: "ada" }))?.unsubscribedAt).toBe(
        null,
      );
      expect((await h.executor.execute(a, "getMessage", { id: inA!.id }))?.unsubscribedAt).toBe(
        null,
      );
    });
  });
}
