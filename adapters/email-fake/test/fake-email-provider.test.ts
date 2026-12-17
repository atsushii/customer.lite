// SPDX-License-Identifier: AGPL-3.0-only
import type { RawWebhookRequest } from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { describe, expect, it } from "vitest";
import { buildFakeWebhook, createFakeEmailProvider, FAKE_SIGNATURE_HEADER } from "../src/index";

const tags = { projectId: "prj_1", messageId: "msg_1", attemptId: "att_1" };
const email = { to: "ada@example.test", from: "team@example.test", subject: "Hi", text: "Hello" };
const context = { stream: "marketing", providerTenant: null, providerRegion: null } as const;

function setup(duplicateWebhooks = false) {
  const posted: RawWebhookRequest[] = [];
  const background: Promise<unknown>[] = [];
  const provider = createFakeEmailProvider({
    webhookSecret: "test-secret",
    clock: new ManualClock(1_000),
    postWebhook: async (w) => void posted.push(w),
    waitUntil: (task) => void background.push(task),
    duplicateWebhooks,
  });
  /** The webhooks posted once the background work of every send so far is done. */
  const webhooks = async () => {
    await Promise.all(background);
    return posted;
  };
  return { provider, webhooks, background };
}

describe("fake email provider", () => {
  it("accepts and emits signed send and delivered webhooks", async () => {
    const { provider, webhooks } = setup();
    expect(await provider.send(email, tags, context)).toEqual({
      status: "accepted",
      providerMessageId: "fake-att_1",
    });
    expect(await webhooks()).toHaveLength(2);
    for (const w of await webhooks()) expect(await provider.verifyWebhook(w)).toBe(true);
    expect(
      (await webhooks()).flatMap((w) => provider.normalizeEvents(w.body)).map((e) => e.type),
    ).toEqual(["send", "delivered"]);
  });

  // Posted at once, the requests would race for the project's lock, and the delivery could be
  // recorded before its send.
  it("posts a send's webhooks in order, each once the one before it is answered", async () => {
    const started: string[] = [];
    const answers: Array<() => void> = [];
    const background: Promise<unknown>[] = [];
    const provider = createFakeEmailProvider({
      webhookSecret: "test-secret",
      clock: new ManualClock(1_000),
      postWebhook: (w) => {
        started.push(...provider.normalizeEvents(w.body).map((e) => e.type));
        return new Promise<void>((resolve) => answers.push(resolve));
      },
      waitUntil: (task) => void background.push(task),
    });
    await provider.send(email, tags, context);
    expect(background).toHaveLength(1);
    expect(started).toEqual(["send"]);
    answers[0]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["send", "delivered"]);
    answers[1]!();
    await Promise.all(background);
  });

  it("emits every webhook twice when duplicates are on, with the same provider event IDs", async () => {
    const { provider, webhooks } = setup(true);
    await provider.send(email, tags, context);
    const ids = (await webhooks())
      .flatMap((w) => provider.normalizeEvents(w.body))
      .map((e) => e.providerEventId);
    expect(ids).toEqual([
      "fake-att_1:send",
      "fake-att_1:send",
      "fake-att_1:delivered",
      "fake-att_1:delivered",
    ]);
  });

  it("reports a lost response as unknown while the provider still accepted the mail", async () => {
    const { provider, webhooks } = setup();
    const result = await provider.send({ ...email, to: "unknown+ada@example.test" }, tags, context);
    expect(result.status).toBe("unknown");
    expect(await webhooks()).toHaveLength(2);
  });

  it("accepts a silent recipient's mail and never emits its webhooks", async () => {
    const { provider, webhooks } = setup();
    const result = await provider.send({ ...email, to: "silent+ada@example.test" }, tags, context);
    expect(result).toEqual({ status: "accepted", providerMessageId: "fake-att_1" });
    expect(await webhooks()).toHaveLength(0);
  });

  it("classifies rejections without emitting events", async () => {
    const { provider, webhooks } = setup();
    expect(
      await provider.send({ ...email, to: "reject+a@example.test" }, tags, context),
    ).toMatchObject({
      retryable: false,
    });
    expect(
      await provider.send({ ...email, to: "retry+a@example.test" }, tags, context),
    ).toMatchObject({
      retryable: true,
    });
    expect(await webhooks()).toHaveLength(0);
  });

  it("rejects webhooks with a missing or wrong signature", async () => {
    const { provider } = setup();
    const forged = await buildFakeWebhook("other-secret", { events: [] });
    expect(await provider.verifyWebhook(forged)).toBe(false);
    expect(await provider.verifyWebhook({ headers: {}, body: forged.body })).toBe(false);
    expect(forged.headers[FAKE_SIGNATURE_HEADER]).toMatch(/^[0-9a-f]{64}$/);
  });
});
