// SPDX-License-Identifier: AGPL-3.0-only
import {
  parseWebhookBatchJob,
  utf8ByteLength,
  WEBHOOK_BATCH_WAIT_MS,
  type ClaimSendResult,
  type MessageEvent,
  type ProjectScope,
  type WebhookBatchJob,
  type WebhookQueue,
} from "@customer-lite/core";
import { describe, expect, it, vi } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";
import { contractQueueFaults, contractWakeFaults, projectOfSend } from "./faults";
import { contractCipher, contractSigner } from "./webhook-endpoints";

// Message events on every target (ADR 0059): the one producer writes a webhook outbox row per
// enabled endpoint that takes the event, IDs and codes only, in the transaction that records
// what it reports; only the store's wake hands the rows to the `webhooks` queue, grouped by
// endpoint into batches of at most 100, in sends of at most 100 batches and 240,000 bytes; a
// failed send holds its rows back for 60 seconds; rows are dropped at 28 hours.

/**
 * By project, as the wake faults are: makes the project's next `failures` sends of the contract
 * webhooks queue throw, after `after` succeed.
 */
export const contractWebhookQueueFaults = new Map<string, { failures: number; after: number }>();

/**
 * The webhooks queue executors under contract test send to: it records each send. Each send
 * carries one project's batches, from its store's wake.
 */
export function contractWebhookQueue(sends: WebhookBatchJob[][]): WebhookQueue {
  return {
    async send(batches) {
      const projectId = projectOfSend(batches);
      const faults =
        projectId === undefined ? undefined : contractWebhookQueueFaults.get(projectId);
      if (faults !== undefined && faults.failures > 0 && faults.after > 0) {
        faults.after -= 1;
      } else if (faults !== undefined && faults.failures > 0) {
        faults.failures -= 1;
        throw new Error("contract: webhooks queue unavailable");
      }
      sends.push([...batches]);
    },
  };
}

const SECOND = 1_000;
const HOUR = 60 * 60 * SECOND;
const WINDOWS = { prefetchMs: 0, burstMs: 0 };

// Contracts have no platform types; console is in every runtime they run on, and the spy needs it.
declare const console: { error(...data: unknown[]): void };

// Personal data the batches must not carry. Each holds characters no generated ID has, so it
// cannot turn up by chance inside one.
const CUSTOMER = { id: "ada-lovelace", email: "ada.lovelace@example.test" };
const ENDPOINT_URL = "https://hooks.example.test/in";

/** A project with a message claimed and accepted, and an approval client with webhooks wired. */
async function project(h: ProjectExecutorHarness) {
  const scope = h.newProject();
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
        { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
      ],
    },
  });
  const plain = approvalClient(h, scope);
  // Send approval is off (ADR 0060), so the confirmed activation makes it live.
  await plain.activate("welcome");
  await h.executor.execute(scope, "upsertCustomer", CUSTOMER);
  await h.executor.execute(scope, "ingestEvent", { customerId: CUSTOMER.id, name: "signup" });
  const [message] = (
    await h.executor.execute(scope, "listMessages", { customerId: CUSTOMER.id, limit: 1 })
  ).items;
  const claim: ClaimSendResult = await h.executor.execute(scope, "claimSend", {
    messageId: message!.id,
    provider: "fake",
  });
  if (claim.status !== "claimed") throw new Error("not claimed");
  const client = approvalClient(h, scope, {
    webhooks: {
      cipher: contractCipher(),
      ownHosts: ["app.contract.test"],
      http: { post: async () => ({ status: 200, errorClass: null }) },
      signer: contractSigner,
      queueBound: true,
    },
  });
  const endpoint = async (input: Record<string, unknown> = {}) =>
    (
      (await client.call("webhookEndpoints.create", {
        name: "Warehouse",
        url: ENDPOINT_URL,
        ...input,
      })) as { endpoint: { id: string } }
    ).endpoint.id;
  return { scope, messageId: message!.id, claim, client, endpoint };
}

/** The project's sends since `before` sends of every project, as its batches in each. */
async function sendsOf(h: ProjectExecutorHarness, scope: ProjectScope, before = 0) {
  return (await h.webhookSends())
    .slice(before)
    .map((send) => send.filter((b) => b.projectId === scope.projectId))
    .filter((send) => send.length > 0);
}

/** The batches the project's sends carried since `before` sends, by endpoint. */
async function batchesOf(h: ProjectExecutorHarness, scope: ProjectScope, before = 0) {
  return (await sendsOf(h, scope, before)).flat();
}

/** Fires the project's wake once the batch wait has passed, as the platform would. */
async function afterTheWait(h: ProjectExecutorHarness, scope: ProjectScope) {
  h.clock.advance(WEBHOOK_BATCH_WAIT_MS);
  await h.fireWake(scope);
}

const sampleEvent = (messageId: string): MessageEvent => ({
  id: `mev_contract_${Math.random().toString(36).slice(2)}`,
  type: "message.delivered",
  at: 1,
  messageId,
  engagement: null,
  linkIndex: null,
  reason: null,
});

export function describeWebhookOutbox(harness: () => ProjectExecutorHarness): void {
  describe("webhook outbox", () => {
    it("hands an applied provider event to the webhooks queue at the wake after the wait, by IDs and codes", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "recordOutcome", {
        messageId: t.messageId,
        attemptId: t.claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "accepted", providerMessageId: "pm_outbox" },
      });
      const applied = h.clock.now();
      await h.executor.execute(t.scope, "applyProviderEvents", {
        events: [
          {
            providerEventId: `dlv_${t.messageId}`,
            type: "delivered",
            providerMessageId: "pm_outbox",
            occurredAt: 0,
            tags: t.claim.tags,
          },
        ],
      });
      // Never from the command's own drain: only a wake hands webhook rows over.
      expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
      await afterTheWait(h, t.scope);
      const batches = await batchesOf(h, t.scope, sendsBefore);
      expect(batches).toEqual([
        {
          v: 1,
          kind: "webhook_batch",
          workspaceId: t.scope.workspaceId,
          projectId: t.scope.projectId,
          endpointId,
          events: [
            {
              id: expect.stringMatching(/^mev_/),
              type: "message.delivered",
              at: applied,
              messageId: t.messageId,
              engagement: null,
              linkIndex: null,
              reason: null,
            },
          ],
        },
      ]);
      // Exactly a batch the consumer reads: no address, URL, or customer ID.
      expect(parseWebhookBatchJob(batches[0])).toEqual(batches[0]);
      // Nor a part of one: the name in the ID and address, or the domain of every address and URL.
      const text = JSON.stringify(batches);
      for (const personal of [
        CUSTOMER.id,
        CUSTOMER.email,
        ENDPOINT_URL,
        "lovelace",
        "example.test",
      ]) {
        expect(text).not.toContain(personal);
      }
      // A duplicate produces nothing.
      await h.executor.execute(t.scope, "applyProviderEvents", {
        events: [
          {
            providerEventId: `dlv_${t.messageId}`,
            type: "delivered",
            providerMessageId: "pm_outbox",
            occurredAt: 0,
            tags: t.claim.tags,
          },
        ],
      });
      await afterTheWait(h, t.scope);
      expect(await batchesOf(h, t.scope, sendsBefore)).toHaveLength(1);
    });

    // ADR 0064: a closed workspace's store hands nothing over; its rows wait for the reopen.
    it("hands no row over while the workspace is closed, and hands it over after a reopen", async () => {
      const h = harness();
      const t = await project(h);
      await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      const replica = {
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: ["example.test"],
      };
      await h.executor.execute(t.scope, "replaceSenderReplica", {
        ...replica,
        version: 2,
        workspaceState: "closed",
      });
      // The outcome of a send claimed before the closure still records, and writes its row.
      await h.executor.execute(t.scope, "recordOutcome", {
        messageId: t.messageId,
        attemptId: t.claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "accepted", providerMessageId: "pm_closed" },
      });
      await h.executor.execute(t.scope, "applyProviderEvents", {
        events: [
          {
            providerEventId: `dlv_closed_${t.messageId}`,
            type: "delivered",
            providerMessageId: "pm_closed",
            occurredAt: 0,
            tags: t.claim.tags,
          },
        ],
      });
      await afterTheWait(h, t.scope);
      expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
      await h.executor.execute(t.scope, "replaceSenderReplica", {
        ...replica,
        version: 3,
        workspaceState: "open",
      });
      await afterTheWait(h, t.scope);
      expect(await batchesOf(h, t.scope, sendsBefore)).toMatchObject([
        { events: [{ type: "message.delivered", messageId: t.messageId }] },
      ]);
    });

    it("fans an event out to each enabled endpoint that takes it, with one ID, and applies frequency", async () => {
      const h = harness();
      const t = await project(h);
      const every = await t.endpoint();
      const first = await t.endpoint({ name: "First", frequency: "first" });
      await t.endpoint({ name: "Off", enabled: false });
      await t.endpoint({ name: "Clicks", eventTypes: ["message.clicked"] });
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "recordOutcome", {
        messageId: t.messageId,
        attemptId: t.claim.tags.attemptId,
        tracked: { clicks: false, opens: true },
        result: { status: "accepted", providerMessageId: "pm_fan" },
      });
      // Apple's proxy opens first (a machine), then a person, then the person again.
      const open = (n: number, cls: "machine" | "direct") => ({
        v: 1 as const,
        kind: "open" as const,
        eventId: `evt_fan_${t.messageId}_${n}`,
        projectId: t.scope.projectId,
        messageId: t.messageId,
        at: h.clock.now() + n * HOUR,
        class: cls,
        reason: cls === "machine" ? "apple_mpp" : null,
        classifierVersion: "c-1",
      });
      await h.executor.execute(t.scope, "recordEngagements", {
        jobs: [open(1, "machine"), open(2, "direct"), open(3, "direct")],
        windows: WINDOWS,
        maxRecordsPerMessage: 10,
      });
      await afterTheWait(h, t.scope);
      const batches = await batchesOf(h, t.scope, sendsBefore);
      const of = (id: string) =>
        batches.filter((b) => b.endpointId === id).flatMap((b) => b.events);
      expect(batches.map((b) => b.endpointId).sort()).toEqual([every, first].sort());
      expect(of(every).map((e) => e.engagement?.class)).toEqual(["machine", "direct", "direct"]);
      // `first` takes the first open of any class and the first that is not a machine's.
      expect(of(first).map((e) => e.engagement?.class)).toEqual(["machine", "direct"]);
      expect(of(first).map((e) => e.id)).toEqual(
        of(every)
          .slice(0, 2)
          .map((e) => e.id),
      );
      expect(of(every)[0]).toMatchObject({
        type: "message.opened",
        engagement: { class: "machine", reason: "apple_mpp", classifierVersion: "c-1" },
        linkIndex: null,
      });
    });

    it("produces each provider event's type, and under first only a type's first, a click with its link", async () => {
      const h = harness();
      const t = await project(h);
      const every = await t.endpoint();
      const first = await t.endpoint({ name: "First", frequency: "first" });
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "recordOutcome", {
        messageId: t.messageId,
        attemptId: t.claim.tags.attemptId,
        tracked: { clicks: true, opens: false },
        result: { status: "accepted", providerMessageId: "pm_types" },
      });
      const types = [
        "send",
        "delayed",
        "delayed",
        "delivered",
        "soft_bounce",
        "complaint",
      ] as const;
      await h.executor.execute(t.scope, "applyProviderEvents", {
        events: types.map((type, n) => ({
          providerEventId: `pe_${t.messageId}_${n}`,
          type,
          providerMessageId: "pm_types",
          occurredAt: n,
          tags: t.claim.tags,
        })),
      });
      await h.executor.execute(t.scope, "recordEngagements", {
        jobs: [
          {
            v: 1 as const,
            kind: "click" as const,
            eventId: `evt_click_${t.messageId}`,
            projectId: t.scope.projectId,
            messageId: t.messageId,
            linkIndex: 2,
            at: h.clock.now(),
            class: "direct" as const,
            reason: null,
            classifierVersion: "c-1",
          },
        ],
        windows: WINDOWS,
        maxRecordsPerMessage: 10,
      });
      await afterTheWait(h, t.scope);
      const batches = await batchesOf(h, t.scope, sendsBefore);
      const of = (id: string) =>
        batches.filter((b) => b.endpointId === id).flatMap((b) => b.events.map((e) => e.type));
      expect(of(every)).toEqual([
        "message.sent",
        "message.delayed",
        "message.delayed",
        "message.delivered",
        "message.soft_bounced",
        "message.complained",
        "message.clicked",
      ]);
      // A second delay is not a first.
      expect(of(first)).toEqual([
        "message.sent",
        "message.delayed",
        "message.delivered",
        "message.soft_bounced",
        "message.complained",
        "message.clicked",
      ]);
      const clicked = batches.flatMap((b) => b.events).find((e) => e.type === "message.clicked");
      expect(clicked).toMatchObject({ linkIndex: 2, engagement: { class: "direct" } });
    });

    it("produces message.failed when a message fails, and message.unsubscribed from its link", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "unsubscribeByLink", {
        messageId: t.messageId,
        token: t.claim.unsubscribeToken!,
      });
      await h.executor.execute(t.scope, "recordOutcome", {
        messageId: t.messageId,
        attemptId: t.claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "rejected", retryable: false, providerReason: "MessageRejected" },
      });
      await afterTheWait(h, t.scope);
      const events = (await batchesOf(h, t.scope, sendsBefore)).flatMap((b) => b.events);
      expect(events.map((e) => [e.type, e.reason])).toEqual([
        ["message.unsubscribed", null],
        ["message.failed", "provider_rejected"],
      ]);
      expect((await batchesOf(h, t.scope, sendsBefore))[0]!.endpointId).toBe(endpointId);
    });

    it("groups rows by endpoint into batches of at most 100, in sends of at most 100 batches and 240,000 bytes", async () => {
      const h = harness();
      const t = await project(h);
      const one = await t.endpoint();
      const two = await t.endpoint({ name: "Second" });
      const sendsBefore = (await h.webhookSends()).length;
      const event = sampleEvent(t.messageId);
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId: one,
        count: 450,
        event,
      });
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId: two,
        count: 50,
        event,
      });
      await afterTheWait(h, t.scope);
      const sends = await sendsOf(h, t.scope, sendsBefore);
      const batches = sends.flat();
      expect(batches.map((b) => [b.endpointId, b.events.length])).toEqual([
        [one, 100],
        [one, 100],
        [one, 100],
        [one, 100],
        [one, 50],
        [two, 50],
      ]);
      for (const send of sends) {
        expect(send.length).toBeLessThanOrEqual(100);
        const bytes = send.reduce((sum, b) => sum + utf8ByteLength(JSON.stringify(b)), 0);
        expect(bytes).toBeLessThanOrEqual(240_000);
      }
      // Every row once, in order.
      expect(
        batches.filter((b) => b.endpointId === one).flatMap((b) => b.events.map((e) => e.id)),
      ).toEqual(Array.from({ length: 450 }, (_, n) => `${event.id}_${n}`));
      await afterTheWait(h, t.scope);
      expect(await batchesOf(h, t.scope, sendsBefore)).toHaveLength(6);
    });

    it("reads at most 1,000 rows a wake, and wakes again at once for the rest", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 1_050,
        event: sampleEvent(t.messageId),
      });
      await afterTheWait(h, t.scope);
      const count = async () =>
        (await batchesOf(h, t.scope, sendsBefore)).reduce((n, b) => n + b.events.length, 0);
      expect(await count()).toBe(1_000);
      // The wake for the rest is due now: no time needs to pass.
      await h.fireWake(t.scope);
      expect(await count()).toBe(1_050);
    });

    it("holds back the rows of a failed send for 60 seconds, and drains even when the wake handler throws", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 3,
        event: sampleEvent(t.messageId),
      });
      contractWebhookQueueFaults.set(t.scope.projectId, { failures: 1, after: 0 });
      await afterTheWait(h, t.scope);
      expect(contractWebhookQueueFaults.get(t.scope.projectId)?.failures).toBe(0);
      expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
      // A new row's wake does not send the held rows before their 60 seconds.
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 1,
        event: sampleEvent(t.messageId),
      });
      await afterTheWait(h, t.scope);
      expect((await batchesOf(h, t.scope, sendsBefore)).flatMap((b) => b.events)).toHaveLength(1);
      // Once they are due, a wake whose handler throws still hands them over.
      h.clock.advance(60 * SECOND);
      contractWakeFaults.set(t.scope.projectId, 1);
      await h.fireWake(t.scope);
      expect(contractWakeFaults.get(t.scope.projectId)).toBe(0);
      expect((await batchesOf(h, t.scope, sendsBefore)).flatMap((b) => b.events)).toHaveLength(4);
    });

    it("fills sends up to 240,000 bytes, and after a failed send keeps what went before and holds the rest", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      // A row as large as its codes and IDs let it be.
      const code = "c".repeat(64);
      const large: MessageEvent = {
        id: `mev_${"x".repeat(120)}`,
        type: "message.clicked",
        at: Number.MAX_SAFE_INTEGER,
        messageId: `msg_${"m".repeat(124)}`,
        engagement: { class: "proxied", reason: code, classifierVersion: code },
        linkIndex: Number.MAX_SAFE_INTEGER,
        // A newer build's failure reason: the drain hands over any code it finds.
        reason: code as MessageEvent["reason"],
      };
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 1_000,
        event: large,
      });
      // The first send goes; the second fails, so the wake stops there.
      contractWebhookQueueFaults.set(t.scope.projectId, { failures: 1, after: 1 });
      await afterTheWait(h, t.scope);
      const first = await sendsOf(h, t.scope, sendsBefore);
      expect(first).toHaveLength(1);
      const bytes = first[0]!.reduce((sum, b) => sum + utf8ByteLength(JSON.stringify(b)), 0);
      expect(bytes).toBeLessThanOrEqual(240_000);
      // Full: one more batch of 100 would not have fitted.
      expect(bytes + bytes / first[0]!.length).toBeGreaterThan(240_000);
      const sent = first.flat().flatMap((b) => b.events.map((e) => e.id));
      // Every row the wake did not send waits 60 seconds, even those after the failed send.
      await h.fireWake(t.scope);
      h.clock.advance(59 * SECOND);
      await h.fireWake(t.scope);
      expect(await sendsOf(h, t.scope, sendsBefore)).toHaveLength(1);
      h.clock.advance(SECOND);
      for (let wake = 0; wake < 3; wake += 1) await h.fireWake(t.scope);
      const ids = (await batchesOf(h, t.scope, sendsBefore)).flatMap((b) =>
        b.events.map((e) => e.id),
      );
      // Each row once: what the first send carried was deleted, and nothing held was lost.
      expect(new Set(ids).size).toBe(1_000);
      expect(ids).toHaveLength(1_000);
      expect(ids.slice(0, sent.length)).toEqual(sent);
    });

    it("holds back every pending row after a failed send, past the 1,000 a wake reads too", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 2_500,
        event: sampleEvent(t.messageId),
      });
      const faults = { failures: 10, after: 0 };
      contractWebhookQueueFaults.set(t.scope.projectId, faults);
      await afterTheWait(h, t.scope);
      expect(faults.failures).toBe(9);
      // No wake is due until the hold ends, so the store does not loop through the backlog.
      await h.fireWake(t.scope);
      await h.fireWake(t.scope);
      expect(faults.failures).toBe(9);
      faults.failures = 0;
      h.clock.advance(60 * SECOND);
      for (let wake = 0; wake < 3; wake += 1) await h.fireWake(t.scope);
      const ids = (await batchesOf(h, t.scope, sendsBefore)).flatMap((b) =>
        b.events.map((e) => e.id),
      );
      expect(new Set(ids).size).toBe(2_500);
    });

    it("drops the rows of an endpoint that is disabled or deleted", async () => {
      const h = harness();
      const t = await project(h);
      const disabled = await t.endpoint();
      const deleted = await t.endpoint({ name: "Second" });
      const sendsBefore = (await h.webhookSends()).length;
      for (const endpointId of [disabled, deleted]) {
        await h.executor.execute(t.scope, "contractWebhookRows", {
          endpointId,
          count: 2,
          event: sampleEvent(t.messageId),
        });
      }
      await t.client.call("webhookEndpoints.update", { id: disabled, enabled: false });
      await t.client.call("webhookEndpoints.delete", { id: deleted });
      await afterTheWait(h, t.scope);
      expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
      await t.client.call("webhookEndpoints.update", { id: disabled, enabled: true });
      h.clock.advance(28 * HOUR);
      await h.fireWake(t.scope);
      expect(await t.client.call("webhookEndpoints.get", { id: disabled })).toMatchObject({
        lastGivenUpAt: null,
      });
    });

    it("writes no row for a command that rolls back", async () => {
      const h = harness();
      const t = await project(h);
      await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await expect(
        h.executor.execute(t.scope, "contractRecordOutcomeThenThrow", {
          messageId: t.messageId,
          attemptId: t.claim.tags.attemptId,
          tracked: { clicks: false, opens: false },
          result: { status: "rejected", retryable: false, providerReason: "MessageRejected" },
        }),
      ).rejects.toThrow();
      h.clock.advance(28 * HOUR);
      await h.fireWake(t.scope);
      expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
    });

    it("leaves a project's webhooks queue fault to that project's sends, whatever other project sends first", async () => {
      const h = harness();
      // Keep the platform's real alarms in the future: only the fired wakes send here.
      h.clock.advance(24 * HOUR);
      const mine = await project(h);
      const other = await project(h);
      const sendsBefore = (await h.webhookSends()).length;
      for (const t of [mine, other]) {
        await h.executor.execute(t.scope, "contractWebhookRows", {
          endpointId: await t.endpoint(),
          count: 1,
          event: sampleEvent(t.messageId),
        });
      }
      contractWebhookQueueFaults.set(mine.scope.projectId, { failures: 1, after: 0 });
      await afterTheWait(h, other.scope);
      expect(await batchesOf(h, other.scope, sendsBefore)).toHaveLength(1);

      await h.fireWake(mine.scope);
      expect(contractWebhookQueueFaults.get(mine.scope.projectId)?.failures).toBe(0);
      expect(await batchesOf(h, mine.scope, sendsBefore)).toEqual([]);
    });

    it("drains delivery jobs in the same wake even when the webhooks queue fails", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const jobsBefore = (await h.deliveredJobs()).length;
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 1,
        event: sampleEvent(t.messageId),
      });
      // The delivery job misses the drain after its command, so the wake is its next chance.
      contractQueueFaults.set(t.scope.projectId, 1);
      await h.executor.execute(t.scope, "contractOutbox", { messageId: "msg_beside_webhooks" });
      await vi.waitFor(() => expect(contractQueueFaults.get(t.scope.projectId)).toBe(0));
      const webhookFaults = { failures: 5, after: 0 };
      contractWebhookQueueFaults.set(t.scope.projectId, webhookFaults);
      for (let wake = 0; wake < 5; wake += 1) {
        h.clock.advance(60 * SECOND);
        await h.fireWake(t.scope);
      }
      expect(webhookFaults.failures).toBeLessThan(5);
      contractWebhookQueueFaults.delete(t.scope.projectId);
      expect(
        (await h.deliveredJobs())
          .slice(jobsBefore)
          .filter(
            (j) => j.projectId === t.scope.projectId && j.messageId === "msg_beside_webhooks",
          ),
      ).toHaveLength(1);
    });

    it("drops rows 28 hours after they were written, setting lastGivenUpAt and logging only a count", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 2,
        event: sampleEvent(t.messageId),
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        h.clock.advance(28 * HOUR);
        await h.fireWake(t.scope);
        expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
        const logged = JSON.stringify(errors.mock.calls);
        expect(logged).toContain("dropped 2 webhook events");
        expect(logged).not.toContain(t.messageId);
      } finally {
        errors.mockRestore();
      }
      expect(await t.client.call("webhookEndpoints.get", { id: endpointId })).toMatchObject({
        lastGivenUpAt: h.clock.now(),
        lastFailure: null,
      });
    });

    it("drops past 28 hours at most 1,000 rows a wake, and never sends one it has not dropped yet", async () => {
      const h = harness();
      const t = await project(h);
      const endpointId = await t.endpoint();
      const sendsBefore = (await h.webhookSends()).length;
      await h.executor.execute(t.scope, "contractWebhookRows", {
        endpointId,
        count: 1_500,
        event: sampleEvent(t.messageId),
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        h.clock.advance(28 * HOUR);
        await h.fireWake(t.scope);
        await h.fireWake(t.scope);
        expect(await batchesOf(h, t.scope, sendsBefore)).toEqual([]);
        const logged = JSON.stringify(errors.mock.calls);
        expect(logged).toContain("dropped 1000 webhook events");
        expect(logged).toContain("dropped 500 webhook events");
      } finally {
        errors.mockRestore();
      }
      expect(await t.client.call("webhookEndpoints.get", { id: endpointId })).toMatchObject({
        lastGivenUpAt: h.clock.now(),
      });
    });

    it("writes nothing for a project without endpoints", async () => {
      const h = harness();
      const t = await project(h);
      await h.executor.execute(t.scope, "recordOutcome", {
        messageId: t.messageId,
        attemptId: t.claim.tags.attemptId,
        tracked: { clicks: false, opens: false },
        result: { status: "rejected", retryable: false, providerReason: "MessageRejected" },
      });
      expect(await h.storedText(t.scope)).not.toContain("message.failed");
    });
  });
}
