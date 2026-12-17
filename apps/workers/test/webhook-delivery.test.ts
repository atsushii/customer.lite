// SPDX-License-Identifier: AGPL-3.0-only
import type { DeliveryJob, MessageEvent, WebhookBatchJob } from "@customer-lite/core";
import { createExecutionContext, createMessageBatch, env, getQueueResult } from "cloudflare:test";
import { Webhook } from "standardwebhooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  callAction,
  DAY_MS,
  messagesOf,
  passTime,
  seedIsolationFixture,
  waitForDelivery,
  type TestProject,
} from "./fixture";
import { makeLive } from "./fixture";
import worker, {
  envOverrides,
  webhookHolds,
  webhookRequests,
  webhookStatuses,
  type WebhookRequest,
} from "./worker";

// Message events reach webhook endpoints through the Worker (ADR 0059): the `api` Worker's queue
// handler routes a `webhook_batch` to the webhook consumer before it builds anything else, which
// signs it so a Standard Webhooks library verifies it, and acknowledges or retries each message
// on the ladder. `webhookEndpoints.test` sends one signed `webhook.test` event outside the queue.
// The contract suite runs the consumer's rules on every target; this runs its wiring.

afterEach(() => vi.restoreAllMocks());

const linkedWorkflow = {
  name: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      {
        id: "welcome",
        type: "send_email",
        from: "team@example.test",
        subject: "Welcome",
        body: "Hello",
        html: '<p>See <a href="https://shop.example.test/pricing?coupon=ada">pricing</a>.</p>',
      },
    ],
  },
};

/** A project with one message sent to `ada`, and an endpoint whose secret is returned. */
async function project(): Promise<{
  p1: TestProject;
  p3: TestProject;
  messageId: string;
  endpointId: string;
  secret: string;
}> {
  const { p1, p3 } = await seedIsolationFixture();
  expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
  await makeLive(p1, "welcome");
  await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
  await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
  await passTime(p1, DAY_MS);
  // Its provider events arrive before the endpoint exists, so none of them is sent to it.
  await waitForDelivery(p1, "ada");
  const [message] = await messagesOf(p1, "ada");
  const created = await callAction("rest", p1, "webhookEndpoints.create", {
    name: "Warehouse",
    url: "https://hooks.example.test/in",
  });
  expect(created.ok).toBe(true);
  const { endpoint, secret } = created.body as { endpoint: { id: string }; secret: string };
  return { p1, p3, messageId: message!.id as string, endpointId: endpoint.id, secret };
}

let n = 0;
const event = (messageId: string, overrides: Partial<MessageEvent> = {}): MessageEvent => ({
  id: `mev_worker_${++n}`,
  type: "message.delivered",
  at: 1_000,
  messageId,
  engagement: null,
  linkIndex: null,
  reason: null,
  ...overrides,
});

const job = (p: TestProject, endpointId: string, events: MessageEvent[]): WebhookBatchJob => ({
  v: 1,
  kind: "webhook_batch",
  workspaceId: p.workspaceId,
  projectId: p.projectId,
  endpointId,
  events,
});

/**
 * Runs the Worker's queue handler on `bodies`, attempt `attempts` each, and returns what it did
 * with them: the IDs acknowledged, and each retry with its delay.
 */
async function consume(bodies: unknown[], attempts = 1) {
  const batch = createMessageBatch(
    "webhooks",
    bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body })),
  );
  const retryMessages: Array<{ msgId: string; delaySeconds: number | undefined }> = [];
  for (const message of batch.messages) {
    const retry = message.retry.bind(message);
    message.retry = (options) => {
      retryMessages.push({ msgId: message.id, delaySeconds: options?.delaySeconds });
      retry(options);
    };
  }
  const ctx = createExecutionContext();
  await worker.queue(batch as MessageBatch<DeliveryJob>, env, ctx);
  const result = await getQueueResult(batch, ctx);
  return { explicitAcks: result.explicitAcks, retryMessages };
}

/** Verifies `request` with a Standard Webhooks library, as a receiver does, and returns its payload. */
function verified(request: WebhookRequest, secret: string) {
  const receiver = new Webhook(secret.slice("cl_".length));
  // The receiver's clock agrees with the Worker's test clock, which runs ahead of real time.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Number(request.headers["webhook-timestamp"]) * 1000);
  try {
    return receiver.verify(request.body, {
      "webhook-id": request.headers["webhook-id"]!,
      "webhook-timestamp": request.headers["webhook-timestamp"]!,
      "webhook-signature": request.headers["webhook-signature"]!,
    }) as { events: Array<{ id: string; type: string; data: Record<string, unknown> }> };
  } finally {
    vi.useRealTimers();
  }
}

describe("webhook batches through the Worker", () => {
  it("sends a batch signed so a Standard Webhooks library verifies it, and acknowledges it", async () => {
    const { p1, messageId, endpointId, secret } = await project();
    const engagement = { class: "direct" as const, reason: null, classifierVersion: "c-1" };
    const delivered = event(messageId);
    const clicked = event(messageId, { type: "message.clicked", engagement, linkIndex: 0 });
    const result = await consume([job(p1, endpointId, [delivered, clicked])]);
    expect(result.explicitAcks).toEqual(["m0"]);
    expect(result.retryMessages).toEqual([]);
    expect(webhookRequests).toHaveLength(1);
    const got = await callAction("rest", p1, "webhookEndpoints.get", { id: endpointId });
    expect(got.body).toMatchObject({ lastDeliveredAt: expect.any(Number), status: "active" });
    const [request] = webhookRequests;
    expect(request).toMatchObject({ url: "https://hooks.example.test/in", redirect: "manual" });
    expect(request!.headers["user-agent"]).toBe("Customer.lite-Webhooks");
    const payload = verified(request!, secret);
    expect(payload.events.map((e) => e.id)).toEqual([delivered.id, clicked.id]);
    expect(payload.events[0]!.data).toMatchObject({
      messageId,
      customerId: "ada",
      email: "ada@example.test",
      workflowId: "welcome",
      stepId: "welcome",
    });
    expect(payload.events[1]!.data.link).toEqual({
      index: 0,
      url: "https://shop.example.test/pricing",
    });
    // Another secret does not verify it.
    expect(() => verified(request!, `cl_whsec_${btoa("x".repeat(32))}`)).toThrow();
  });

  it("acknowledges each message as it finishes, so slow receivers never delay another's", async () => {
    const { p1, messageId, endpointId } = await project();
    const slow: string[] = [];
    for (let i = 0; i < 4; i++) {
      const made = await callAction("rest", p1, "webhookEndpoints.create", {
        name: `Slow ${i}`,
        url: `https://slow${i}.example.test/in`,
      });
      slow.push((made.body as { endpoint: { id: string } }).endpoint.id);
    }
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    for (let i = 0; i < 4; i++) webhookHolds.set(`https://slow${i}.example.test/in`, held);
    const batch = createMessageBatch(
      "webhooks",
      [...slow, endpointId].map((id, i) => ({
        id: `m${i}`,
        timestamp: new Date(),
        attempts: 1,
        body: job(p1, id, [event(messageId)]),
      })),
    );
    const fifth = vi.spyOn(batch.messages[4]!, "ack");
    const first = vi.spyOn(batch.messages[0]!, "ack");
    const run = worker.queue(
      batch as unknown as MessageBatch<DeliveryJob>,
      env,
      createExecutionContext(),
    );
    await vi.waitFor(() => expect(fifth).toHaveBeenCalled(), { timeout: 5_000, interval: 20 });
    expect(first).not.toHaveBeenCalled();
    release();
    await run;
    expect(first).toHaveBeenCalled();
  });

  it("drops a batch naming the project under another workspace, with no request", async () => {
    const { p1, p3, messageId, endpointId } = await project();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const forged = { ...job(p1, endpointId, [event(messageId)]), workspaceId: p3.workspaceId };
    const result = await consume([forged]);
    expect(result.explicitAcks).toEqual(["m0"]);
    expect(webhookRequests).toEqual([]);
  });

  // Cloudflare answers 530 for a host it could not resolve: a network failure, not a status.
  it.each([
    [503, { status: 503, errorClass: null }],
    [530, { status: null, errorClass: "network" }],
  ] as const)(
    "retries a batch answered %i on the ladder and shows the failure on the endpoint",
    async (answered, failure) => {
      const { p1, messageId, endpointId } = await project();
      vi.spyOn(console, "error").mockImplementation(() => {});
      webhookStatuses.push(answered);
      const result = await consume([job(p1, endpointId, [event(messageId)])], 3);
      expect(result.retryMessages).toEqual([{ msgId: "m0", delaySeconds: 1_800 }]);
      const got = await callAction("rest", p1, "webhookEndpoints.get", { id: endpointId });
      expect(got.body).toMatchObject({
        lastFailure: { givenUp: false, ...failure },
        lastDeliveredAt: null,
        status: "failing",
      });
    },
  );

  it("routes webhook batches before the shared wiring, so a refused setting does not hold them", async () => {
    const { p1, messageId, endpointId } = await project();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(envOverrides, { EMAIL_PROVIDER: "sendgrid" });
    const deliver = { v: 1, kind: "deliver", projectId: p1.projectId, messageId };
    const result = await consume([deliver, job(p1, endpointId, [event(messageId)])]);
    expect(result.explicitAcks).toEqual(["m1"]);
    expect(result.retryMessages).toEqual([{ msgId: "m0", delaySeconds: expect.any(Number) }]);
    expect(webhookRequests).toHaveLength(1);
    expect(errors).toHaveBeenCalled();
  });

  it("retries batches on the ladder while the webhook wiring itself is refused, and logs a give-up", async () => {
    const { p1, messageId, endpointId } = await project();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(envOverrides, { APP_ORIGIN: "not an origin" });
    const batch = job(p1, endpointId, [event(messageId)]);
    expect((await consume([batch], 4)).retryMessages).toEqual([
      { msgId: "m0", delaySeconds: 7_200 },
    ]);
    expect((await consume([batch], 8)).explicitAcks).toEqual(["m0"]);
    expect(JSON.stringify(errors.mock.calls)).toContain("given up");
    expect(webhookRequests).toEqual([]);
  });

  it("drops a malformed version-1 batch and retries a newer one on the ladder", async () => {
    const { p1, messageId, endpointId } = await project();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const malformed = { ...job(p1, endpointId, [event(messageId)]), email: "ada@example.test" };
    const newer = { ...job(p1, endpointId, [event(messageId)]), v: 2 };
    const result = await consume([malformed, newer]);
    expect(result.explicitAcks).toEqual(["m0"]);
    expect(result.retryMessages).toEqual([{ msgId: "m1", delaySeconds: 60 }]);
    expect(webhookRequests).toEqual([]);
  });

  it("retries a batch it cannot sign without SECRET_KEK_ID as secret_unavailable", async () => {
    const { p1, messageId, endpointId } = await project();
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(envOverrides, { SECRET_KEK_ID: "" });
    const result = await consume([job(p1, endpointId, [event(messageId)])]);
    expect(result.retryMessages).toEqual([{ msgId: "m0", delaySeconds: 60 }]);
    expect(webhookRequests).toEqual([]);
    const got = await callAction("rest", p1, "webhookEndpoints.get", { id: endpointId });
    expect(got.body).toMatchObject({ lastFailure: { errorClass: "secret_unavailable" } });
  });

  it("logs no address, URL, customer ID, or secret on a failure", async () => {
    const { p1, messageId, endpointId, secret } = await project();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    webhookStatuses.push(500);
    await consume([job(p1, endpointId, [event(messageId)])], 8);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("given up");
    for (const leak of ["ada@example.test", "hooks.example.test", '"ada"', secret.slice(9, -5)]) {
      expect(logged).not.toContain(leak);
    }
  });
});

describe("webhookEndpoints.test through the Worker", () => {
  it("signs with every live secret, so a receiver holding any of the last three verifies", async () => {
    const { p1, endpointId, secret: a } = await project();
    const rotate = async () =>
      (
        (await callAction("rest", p1, "webhookEndpoints.rotateSecret", { id: endpointId }))
          .body as {
          secret: string;
        }
      ).secret;
    const b = await rotate();
    const c = await rotate();
    await callAction("rest", p1, "webhookEndpoints.test", { id: endpointId });
    const [request] = webhookRequests;
    expect(request!.headers["webhook-signature"]!.split(" ")).toHaveLength(3);
    for (const secret of [a, b, c]) {
      expect(verified(request!, secret).events[0]!.type).toBe("webhook.test");
    }
  });

  it("sends one webhook.test event a Standard Webhooks library verifies, and answers the status", async () => {
    const { p1, endpointId, secret } = await project();
    await callAction("rest", p1, "webhookEndpoints.update", { id: endpointId, enabled: false });
    webhookStatuses.push(202);
    const tested = await callAction("mcp", p1, "webhookEndpoints.test", { id: endpointId });
    expect(tested).toMatchObject({ ok: true, body: { status: 202, errorClass: null } });
    expect(webhookRequests).toHaveLength(1);
    expect(verified(webhookRequests[0]!, secret).events).toEqual([
      expect.objectContaining({ type: "webhook.test", data: { endpointId } }),
    ]);
    const again = await callAction("rest", p1, "webhookEndpoints.test", { id: endpointId });
    expect(again).toMatchObject({ ok: false, body: { error: { code: "rate_limited" } } });
  });

  it("answers a host Cloudflare could not resolve (its 530) as the error class network", async () => {
    const { p1, endpointId } = await project();
    webhookStatuses.push(530);
    const tested = await callAction("rest", p1, "webhookEndpoints.test", { id: endpointId });
    expect(tested).toMatchObject({ ok: true, body: { status: null, errorClass: "network" } });
  });
});

describe("message events through the Worker", () => {
  it("sends a message's provider event to the endpoint, through the store's outbox and the webhooks queue", async () => {
    const { p1 } = await seedIsolationFixture();
    const created = await callAction("rest", p1, "webhookEndpoints.create", {
      name: "Warehouse",
      url: "https://hooks.example.test/in",
    });
    const { secret } = created.body as { secret: string };
    expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
    await makeLive(p1, "welcome");
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    const [message] = await messagesOf(p1, "ada");
    // The store's wake, after the batch wait, hands the events to the queue, whose consumer posts them.
    await passTime(p1, 5_000);
    await vi.waitFor(
      () => {
        const types = webhookRequests.flatMap((r) => verified(r, secret).events.map((e) => e.type));
        expect(types).toEqual(expect.arrayContaining(["message.sent", "message.delivered"]));
      },
      { timeout: 10_000, interval: 50 },
    );
    const events = webhookRequests.flatMap((r) => verified(r, secret).events);
    expect(events[0]!.data).toMatchObject({
      messageId: message!.id,
      customerId: "ada",
      email: "ada@example.test",
    });
  });

  it("answers webhooks_unavailable to create, rotateSecret, and test without a WEBHOOKS queue", async () => {
    const { p1 } = await seedIsolationFixture();
    const made = await callAction("rest", p1, "webhookEndpoints.create", {
      name: "Warehouse",
      url: "https://hooks.example.test/in",
    });
    const id = (made.body as { endpoint: { id: string } }).endpoint.id;
    Object.assign(envOverrides, { WEBHOOKS: undefined });
    for (const [name, input] of [
      ["webhookEndpoints.create", { name: "Second", url: "https://hooks.example.test/two" }],
      ["webhookEndpoints.rotateSecret", { id }],
      ["webhookEndpoints.test", { id }],
    ] as const) {
      expect(await callAction("rest", p1, name, input)).toMatchObject({
        ok: false,
        body: { error: { code: "webhooks_unavailable" } },
      });
    }
    expect((await callAction("rest", p1, "webhookEndpoints.list")).ok).toBe(true);
  });
});
