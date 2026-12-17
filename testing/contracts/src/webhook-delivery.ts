// SPDX-License-Identifier: AGPL-3.0-only
import {
  deliverWebhookBatch,
  linkOrigins,
  WEBHOOK_BATCH_WAIT_MS,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_TEST_EVENT_TYPE,
  webhookRequestId,
  type MessageEvent,
  type OutboundHttp,
  type OutboundHttpResult,
  type ProjectScope,
  type SecretCipher,
  type WebhookBatchJob,
  type WebhookDeliveryDeps,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";
import { attempt } from "./operator-alerts";
import { contractCipher, contractSigner } from "./webhook-endpoints";

// Sending message events to webhook endpoints (ADR 0059), on every target: the consumer reads a
// batch from its own project's store only, sends what the endpoint still takes, signed, records
// a failure and clears it on success, retries on the ladder, and gives up; and the test action
// sends one signed `webhook.test` event, at most once every 10 seconds per project.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const OWN_HOSTS = ["app.contract.test"];
const URL = "https://hooks.example.test/in";
const ORIGINS = linkOrigins({
  appOrigin: "https://app.contract.test",
  trackingOrigin: "https://t.contract.test",
});
const HTML =
  '<p><a href="https://example.test/pricing?coupon=SECRET#plans">Pricing</a> ' +
  '<a href="https://example.test/docs">Docs</a></p>';

type Post = Parameters<OutboundHttp["post"]>[0];

/** A receiver that records each request and answers from `answers` in turn, then 200. */
function receiver() {
  const posts: Post[] = [];
  const answers: (OutboundHttpResult | Error)[] = [];
  const http: OutboundHttp = {
    post: async (request) => {
      posts.push(request);
      const answer = answers.shift() ?? { status: 200, errorClass: null };
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const events = () =>
    posts.flatMap((p) => (JSON.parse(p.body) as { events: Record<string, unknown>[] }).events);
  return { http, posts, answers, events };
}

let nextEvent = 0;
const messageEvent = (messageId: string, overrides: Partial<MessageEvent> = {}): MessageEvent => ({
  id: `mev_contract_${++nextEvent}`,
  type: "message.delivered",
  at: 1_000,
  messageId,
  engagement: null,
  linkIndex: null,
  reason: null,
  ...overrides,
});

/** A message of the project, sent to its customer by a workflow whose send step holds `HTML`. */
async function sentMessage(h: ProjectExecutorHarness, scope: ProjectScope): Promise<string> {
  await h.executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  await h.executor.execute(scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id: "welcome",
    name: "Welcome",
    definition: {
      trigger: { type: "event", event: "signup" },
      steps: [
        {
          id: "mail",
          type: "send_email",
          from: "team@example.test",
          subject: "Welcome",
          body: "Hello",
          html: HTML,
        },
      ],
    },
  });
  const client = approvalClient(h, scope);
  // Send approval is off (ADR 0060), so the confirmed activation makes it live.
  await client.activate("welcome");
  await h.executor.execute(scope, "upsertCustomer", { id: "user-42", email: "ada@example.test" });
  await h.executor.execute(scope, "ingestEvent", { customerId: "user-42", name: "signup" });
  const [message] = (
    await h.executor.execute(scope, "listMessages", { customerId: "user-42", limit: 1 })
  ).items;
  await attempt(h, scope, message!.id, { status: "accepted", providerMessageId: "pm_1" });
  return message!.id;
}

export function describeWebhookDelivery(harness: () => ProjectExecutorHarness): void {
  describe("webhook delivery", () => {
    const setUp = async (
      endpoint: Record<string, unknown> = {},
      options: { cipher?: SecretCipher | null } = {},
    ) => {
      const h = harness();
      const scope = h.newProject();
      const real = contractCipher();
      // Once `keyLost` is set, no secret decrypts: the key its ciphertext names is gone.
      const keys = { lost: false };
      const cipher: SecretCipher = {
        encrypt: (plaintext, binding) => real.encrypt(plaintext, binding),
        decrypt: async (ciphertext, binding) =>
          keys.lost ? { ok: false, reason: "key_unavailable" } : real.decrypt(ciphertext, binding),
      };
      const r = receiver();
      const client = approvalClient({ executor: h.executor, ids: h.ids, clock: h.clock }, scope, {
        webhooks: {
          cipher,
          ownHosts: OWN_HOSTS,
          http: r.http,
          signer: contractSigner,
          queueBound: true,
        },
      });
      const created = (await client.call("webhookEndpoints.create", {
        name: "Warehouse",
        url: URL,
        ...endpoint,
      })) as { endpoint: { id: string }; secret: string };
      const endpointId = created.endpoint.id;
      const deps: WebhookDeliveryDeps = {
        executor: h.executor as unknown as WebhookDeliveryDeps["executor"],
        control: {
          findProject: async (projectId) =>
            projectId === scope.projectId ? { projectId, workspaceId: scope.workspaceId } : null,
        },
        cipher: options.cipher === undefined ? cipher : options.cipher,
        http: r.http,
        signer: contractSigner,
        clock: h.clock,
        linkOrigins: ORIGINS,
      };
      const job = (
        events: MessageEvent[],
        over: Partial<WebhookBatchJob> = {},
      ): WebhookBatchJob => ({
        v: 1,
        kind: "webhook_batch",
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        endpointId,
        events,
        ...over,
      });
      const endpointView = async () =>
        (await client.call("webhookEndpoints.get", { id: endpointId })) as Record<string, unknown>;
      return { h, scope, client, r, deps, job, endpointId, endpointView, keys };
    };

    // ADR 0064: a closed workspace's queued batch is not delivered, and is not lost either.
    it("puts a closed workspace's batch back in its store, sends nothing, and delivers it after a reopen", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      const replica = {
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test"],
      };
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        ...replica,
        version: 2,
        workspaceState: "closed",
      });
      const event = messageEvent(messageId);
      // Even at its last attempt, the batch is acknowledged only once its events are back.
      const batch = t.job([event]);
      expect(await deliverWebhookBatch(t.deps, batch, WEBHOOK_MAX_ATTEMPTS)).toEqual({ ack: true });
      expect(t.r.posts).toHaveLength(0);
      expect(await t.endpointView()).toMatchObject({ lastFailure: null, lastGivenUpAt: null });
      // Closed for longer than a webhook row's 28 hours: its age counts from the reopen.
      t.h.clock.advance(10 * DAY);
      await t.h.fireWake(t.scope);
      const sendsBefore = (await t.h.webhookSends()).length;
      await t.h.executor.execute(t.scope, "replaceSenderReplica", {
        ...replica,
        version: 3,
        workspaceState: "open",
      });
      t.h.clock.advance(WEBHOOK_BATCH_WAIT_MS);
      await t.h.fireWake(t.scope);
      const handed = (await t.h.webhookSends())
        .slice(sendsBefore)
        .flat()
        .filter((b) => b.projectId === t.scope.projectId);
      expect(handed).toMatchObject([{ endpointId: t.endpointId, events: [event] }]);
    });

    it("sends a batch's events with what the store holds of their message, signed, and acknowledges it", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      const delivered = messageEvent(messageId);
      const engagement = { class: "direct" as const, reason: null, classifierVersion: "c-1" };
      const clicked = messageEvent(messageId, {
        type: "message.clicked",
        engagement,
        linkIndex: 0,
      });
      const failed = messageEvent(messageId, { type: "message.failed", reason: "outcome_unknown" });
      const outcome = await deliverWebhookBatch(t.deps, t.job([delivered, clicked, failed]), 1);
      expect(outcome).toEqual({ ack: true });
      expect(t.r.posts).toHaveLength(1);
      const data = {
        messageId,
        customerId: "user-42",
        email: "ada@example.test",
        workflowId: "welcome",
        workflowVersion: 1,
        stepId: "mail",
      };
      expect(t.r.events()).toEqual([
        {
          id: delivered.id,
          type: "message.delivered",
          timestamp: 1_000,
          projectId: t.scope.projectId,
          data,
        },
        {
          id: clicked.id,
          type: "message.clicked",
          timestamp: 1_000,
          projectId: t.scope.projectId,
          // The link's origin and path only: never its query or fragment.
          data: { ...data, engagement, link: { index: 0, url: "https://example.test/pricing" } },
        },
        {
          id: failed.id,
          type: "message.failed",
          timestamp: 1_000,
          projectId: t.scope.projectId,
          data: { ...data, reason: "outcome_unknown" },
        },
      ]);
      const [post] = t.r.posts;
      expect(post!.url).toBe(URL);
      expect(post!.headers).toMatchObject({
        "webhook-id": webhookRequestId(t.endpointId, [delivered.id, clicked.id, failed.id]),
        "webhook-timestamp": String(Math.floor(t.h.clock.now() / SECOND)),
        "webhook-signature": expect.stringMatching(/^v1,[A-Za-z0-9+/]+=*$/),
      });
      expect(post!.body).not.toContain("SECRET");
    });

    it("drops the events the endpoint no longer takes, and those whose message is gone", async () => {
      const t = await setUp({ eventTypes: ["message.delivered"] });
      const messageId = await sentMessage(t.h, t.scope);
      const kept = messageEvent(messageId);
      const outcome = await deliverWebhookBatch(
        t.deps,
        t.job([
          messageEvent(messageId, { type: "message.sent" }),
          kept,
          messageEvent("msg_gone"),
          // A type a newer build wrote, which this one does not know.
          messageEvent(messageId, { type: "message.newer" as never }),
        ]),
        1,
      );
      expect(outcome).toEqual({ ack: true });
      expect(t.r.events().map((e) => e.id)).toEqual([kept.id]);
      // Nothing left to send is acknowledged with no request.
      await deliverWebhookBatch(t.deps, t.job([messageEvent("msg_gone")]), 1);
      expect(t.r.posts).toHaveLength(1);
    });

    it("drops a batch for a disabled or deleted endpoint, or a project of another workspace, with no request", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      const other = t.h.newProject();
      for (const over of [
        // The project, named under a workspace it is not in.
        { workspaceId: "ws_contract_other" },
        // Another project, under the workspace this batch's project is in.
        { projectId: other.projectId },
      ]) {
        expect(
          await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)], over), 1),
        ).toEqual({
          ack: true,
        });
      }
      await t.client.call("webhookEndpoints.update", { id: t.endpointId, enabled: false });
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1)).toEqual({
        ack: true,
      });
      await t.client.call("webhookEndpoints.delete", { id: t.endpointId });
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1)).toEqual({
        ack: true,
      });
      expect(t.r.posts).toEqual([]);
    });

    it("never reads another project's endpoint: a batch of project B naming A's endpoint sends nothing", async () => {
      const a = await setUp();
      const messageId = await sentMessage(a.h, a.scope);
      const b = a.h.newProject();
      const both = {
        ...a.deps,
        control: {
          findProject: async (projectId: string) =>
            [a.scope, b].find((s) => s.projectId === projectId) ?? null,
        },
      };
      const forged = a.job([messageEvent(messageId)], { projectId: b.projectId });
      expect(await deliverWebhookBatch(both, forged, 1)).toEqual({ ack: true });
      expect(a.r.posts).toEqual([]);
      // A's endpoint is untouched, and still sends A's own batch.
      expect(await a.endpointView()).toMatchObject({ lastFailure: null, lastGivenUpAt: null });
      expect(await deliverWebhookBatch(both, a.job([messageEvent(messageId)]), 1)).toEqual({
        ack: true,
      });
      expect(a.r.posts).toHaveLength(1);
    });

    it("records a failure and retries on the ladder, then clears it on the next success", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      const batch = t.job([messageEvent(messageId)]);
      t.r.answers.push({ status: 503, errorClass: null }, { status: null, errorClass: "timeout" });
      expect(await deliverWebhookBatch(t.deps, batch, 1)).toEqual({ ack: false, delaySeconds: 60 });
      expect((await t.endpointView()).lastFailure).toEqual({
        at: t.h.clock.now(),
        givenUp: false,
        status: 503,
        errorClass: null,
      });
      t.h.clock.advance(60 * SECOND);
      expect(await deliverWebhookBatch(t.deps, batch, 2)).toEqual({
        ack: false,
        delaySeconds: 300,
      });
      expect((await t.endpointView()).lastFailure).toEqual({
        at: t.h.clock.now(),
        givenUp: false,
        status: null,
        errorClass: "timeout",
      });
      expect(await deliverWebhookBatch(t.deps, batch, 3)).toEqual({ ack: true });
      expect(await t.endpointView()).toMatchObject({ lastFailure: null, lastGivenUpAt: null });
      // A retry of the same events is the same request.
      const ids = new Set(t.r.posts.map((p) => p.headers["webhook-id"]));
      expect(ids.size).toBe(1);
    });

    it("gives up at attempt 8, and before any request after it, and sets lastGivenUpAt", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      t.r.answers.push({ status: 500, errorClass: null });
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 8)).toEqual({
        ack: true,
      });
      const given = t.h.clock.now();
      expect(await t.endpointView()).toMatchObject({
        lastFailure: { at: given, givenUp: true, status: 500, errorClass: null },
        lastGivenUpAt: given,
      });
      t.h.clock.advance(SECOND);
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 9)).toEqual({
        ack: true,
      });
      expect(t.r.posts).toHaveLength(1);
      expect((await t.endpointView()).lastGivenUpAt).toBe(t.h.clock.now());
      // A success clears the failure, never the time a batch was given up.
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1);
      expect(await t.endpointView()).toMatchObject({
        lastFailure: null,
        lastGivenUpAt: t.h.clock.now(),
      });
    });

    it("records lastDeliveredAt on a success at most once every 5 minutes", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      const writes = async () => {
        const before = await t.h.storedText(t.scope);
        await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1);
        return (await t.h.storedText(t.scope)) !== before;
      };
      expect((await t.endpointView()).lastDeliveredAt).toBeNull();
      const first = t.h.clock.now();
      expect(await writes()).toBe(true);
      expect((await t.endpointView()).lastDeliveredAt).toBe(first);
      // Within 5 minutes of the recorded time, a success writes nothing.
      t.h.clock.advance(5 * MINUTE - SECOND);
      expect(await writes()).toBe(false);
      expect((await t.endpointView()).lastDeliveredAt).toBe(first);
      t.h.clock.advance(SECOND);
      expect(await writes()).toBe(true);
      expect((await t.endpointView()).lastDeliveredAt).toBe(t.h.clock.now());
      expect(t.r.posts).toHaveLength(3);
    });

    it("is active for 7 days after a delivery, then no_recent_events, enabled or not", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      expect((await t.endpointView()).status).toBe("no_recent_events");
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1);
      expect((await t.endpointView()).status).toBe("active");
      // Disabling it does not change what its deliveries say.
      await t.client.call("webhookEndpoints.update", { id: t.endpointId, enabled: false });
      t.h.clock.advance(7 * DAY - 1);
      expect(await t.endpointView()).toMatchObject({ enabled: false, status: "active" });
      t.h.clock.advance(1);
      expect((await t.endpointView()).status).toBe("no_recent_events");
    });

    it("never moves lastDeliveredAt back when batches are recorded out of order", async () => {
      const t = await setUp();
      const record = (deliveredAt: number) =>
        t.h.executor.execute(t.scope, "recordWebhookBatchOutcome", {
          endpointId: t.endpointId,
          deliveredAt,
        });
      await record(20_000);
      await record(10_000);
      expect((await t.endpointView()).lastDeliveredAt).toBe(20_000);
      await record(30_000);
      expect((await t.endpointView()).lastDeliveredAt).toBe(30_000);
    });

    it("is failing from a failed batch until a batch succeeds, which also records lastDeliveredAt", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1);
      const delivered = t.h.clock.now();
      t.h.clock.advance(MINUTE);
      t.r.answers.push({ status: 401, errorClass: null });
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1);
      expect(await t.endpointView()).toMatchObject({
        lastDeliveredAt: delivered,
        lastFailure: { status: 401 },
        status: "failing",
      });
      // A test changes neither the failure nor the delivery time.
      await t.client.call("webhookEndpoints.test", { id: t.endpointId });
      expect(await t.endpointView()).toMatchObject({
        lastDeliveredAt: delivered,
        status: "failing",
      });
      // The success that clears the failure records its time, within 5 minutes of the last too.
      t.h.clock.advance(MINUTE);
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 2);
      expect(await t.endpointView()).toMatchObject({
        lastFailure: null,
        lastDeliveredAt: t.h.clock.now(),
        status: "active",
      });
    });

    it("stays failing for a batch given up, and lastGivenUpAt alone does not make it failing", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      t.r.answers.push({ status: null, errorClass: "timeout" });
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 8);
      expect((await t.endpointView()).status).toBe("failing");
      await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1);
      expect(await t.endpointView()).toMatchObject({
        lastGivenUpAt: expect.any(Number),
        status: "active",
      });
    });

    it("retries a batch it cannot sign as secret_unavailable, never dropping it", async () => {
      const t = await setUp({}, { cipher: null });
      const messageId = await sentMessage(t.h, t.scope);
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 1)).toEqual({
        ack: false,
        delaySeconds: 60,
      });
      expect((await t.endpointView()).lastFailure).toMatchObject({
        status: null,
        errorClass: "secret_unavailable",
      });
      expect(t.r.posts).toEqual([]);
    });

    it("retries as secret_unavailable when the key a secret was encrypted with is gone", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      t.keys.lost = true;
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 2)).toEqual({
        ack: false,
        delaySeconds: 300,
      });
      expect((await t.endpointView()).lastFailure).toMatchObject({
        status: null,
        errorClass: "secret_unavailable",
      });
      // The test action answers the same, and sends nothing either.
      expect(await t.client.call("webhookEndpoints.test", { id: t.endpointId })).toEqual({
        eventId: expect.stringMatching(/^mev_/),
        status: null,
        errorClass: "secret_unavailable",
      });
      expect(t.r.posts).toEqual([]);
    });

    it("never throws: a throwing receiver or store is a retry", async () => {
      const t = await setUp();
      const messageId = await sentMessage(t.h, t.scope);
      t.r.answers.push(new Error("ada@example.test refused"));
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 2)).toEqual({
        ack: false,
        delaySeconds: 300,
      });
      const failing = {
        ...t.deps,
        control: {
          findProject: async () => {
            throw new Error("control plane down");
          },
        },
      };
      expect(await deliverWebhookBatch(failing, t.job([messageEvent(messageId)]), 1)).toEqual({
        ack: false,
        delaySeconds: 60,
      });
      // A throw at the last attempt gives the batch up, and the endpoint shows it.
      t.r.answers.push(new Error("refused"));
      expect(await deliverWebhookBatch(t.deps, t.job([messageEvent(messageId)]), 8)).toEqual({
        ack: true,
      });
      expect((await t.endpointView()).lastGivenUpAt).toBe(t.h.clock.now());
    });

    describe("webhookEndpoints.test", () => {
      it("sends one signed webhook.test event, to a disabled endpoint too, and answers the status", async () => {
        const t = await setUp({ enabled: false });
        t.r.answers.push({ status: 204, errorClass: null });
        const answered = (await t.client.call("webhookEndpoints.test", { id: t.endpointId })) as {
          eventId: string;
        };
        expect(answered).toEqual({
          eventId: expect.stringMatching(/^mev_/),
          status: 204,
          errorClass: null,
        });
        expect(t.r.events()).toEqual([
          {
            id: answered.eventId,
            type: WEBHOOK_TEST_EVENT_TYPE,
            timestamp: t.h.clock.now(),
            projectId: t.scope.projectId,
            data: { endpointId: t.endpointId },
          },
        ]);
        expect(t.r.posts[0]!.headers).toMatchObject({
          "webhook-id": webhookRequestId(t.endpointId, [answered.eventId]),
          "webhook-signature": expect.stringMatching(/^v1,/),
        });
        // It changes nothing else.
        expect(await t.endpointView()).toMatchObject({ enabled: false, lastFailure: null });
      });

      it("answers an error class, and leaves lastFailure as it was", async () => {
        const t = await setUp();
        t.r.answers.push({ status: null, errorClass: "timeout" });
        expect(await t.client.call("webhookEndpoints.test", { id: t.endpointId })).toMatchObject({
          status: null,
          errorClass: "timeout",
        });
        expect((await t.endpointView()).lastFailure).toBeNull();
      });

      it("sends at most one test every 10 seconds per project, whatever the endpoint", async () => {
        const t = await setUp();
        const second = (await t.client.call("webhookEndpoints.create", {
          name: "Second",
          url: "https://hooks.example.test/two",
        })) as { endpoint: { id: string } };
        await t.client.call("webhookEndpoints.test", { id: t.endpointId });
        t.h.clock.advance(9 * SECOND);
        for (const id of [t.endpointId, second.endpoint.id]) {
          await expect(t.client.call("webhookEndpoints.test", { id })).rejects.toMatchObject({
            code: "rate_limited",
          });
        }
        t.h.clock.advance(SECOND);
        await expect(
          t.client.call("webhookEndpoints.test", { id: second.endpoint.id }),
        ).resolves.toMatchObject({ status: 200 });
        expect(t.r.posts).toHaveLength(2);
        // Another project has its own allowance.
        const other = await setUp();
        await expect(
          other.client.call("webhookEndpoints.test", { id: other.endpointId }),
        ).resolves.toMatchObject({ status: 200 });
      });
    });
  });
}
