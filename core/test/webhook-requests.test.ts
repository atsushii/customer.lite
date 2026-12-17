// SPDX-License-Identifier: AGPL-3.0-only
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import {
  afterFailedWebhookAttempt,
  bytesToBase64,
  clickedLinkUrls,
  linkOrigins,
  MAX_WEBHOOK_LINK_URL_LENGTH,
  packWebhookRequests,
  parseWebhookBatchJob,
  sendWebhookEvents,
  WEBHOOK_BATCH_MAX_BYTES,
  WEBHOOK_BATCH_MAX_EVENTS,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_SECONDS,
  webhookEventBody,
  webhookRequestId,
  type MessageEvent,
  type OutboundHttp,
  type Signer,
  type WebhookEventBody,
} from "../src/index";
import { ManualClock } from "../src/testing";

// The requests a receiver gets (ADR 0059): batches packed into bodies of at most 96,000 bytes,
// each with its own `webhook-id` from its events, signed with the Standard Webhooks scheme; the
// retry ladder; and what a queue body and a click's link may hold.

const signer: Signer = { hmacSha256: async (key, data) => hmac(sha256, key, data) };
const byteLength = (text: string) => utf8ToBytes(text).length;

const event = (overrides: Partial<MessageEvent> = {}): MessageEvent => ({
  id: "mev_1",
  type: "message.delivered",
  at: 1_000,
  messageId: "msg_1",
  engagement: null,
  linkIndex: null,
  reason: null,
  ...overrides,
});

const message = {
  customerId: "cus_1",
  email: "ada@example.test",
  workflowId: "welcome",
  workflowVersion: 3,
  stepId: "mail",
};

describe("webhookEventBody", () => {
  it("gives a delivery its message's fields, and no engagement, link, or reason", () => {
    expect(webhookEventBody("prj_1", event(), message, null)).toEqual({
      id: "mev_1",
      type: "message.delivered",
      timestamp: 1_000,
      projectId: "prj_1",
      data: { messageId: "msg_1", ...message },
    });
  });

  it("gives a click its engagement and link, and a failure its reason", () => {
    const engagement = { class: "direct" as const, reason: null, classifierVersion: "c-1" };
    const clicked = event({ type: "message.clicked", engagement, linkIndex: 2 });
    expect(
      webhookEventBody("prj_1", clicked, message, "https://example.test/pricing").data,
    ).toEqual({
      messageId: "msg_1",
      ...message,
      engagement,
      link: { index: 2, url: "https://example.test/pricing" },
    });
    const opened = event({ type: "message.opened", engagement });
    expect(webhookEventBody("prj_1", opened, message, null).data).toMatchObject({ engagement });
    expect(webhookEventBody("prj_1", opened, message, null).data).not.toHaveProperty("link");
    const failed = event({ type: "message.failed", reason: "outcome_unknown" });
    expect(webhookEventBody("prj_1", failed, message, null).data).toMatchObject({
      reason: "outcome_unknown",
    });
  });

  it("gives a failure its provider-neutral reason, never the stored one (ADR 0077)", () => {
    for (const [stored, shown] of [
      ["provider_rejected", "rejected"],
      ["provider_unavailable", "unavailable"],
      ["retries_exhausted", "retries_exhausted"],
    ] as const) {
      const failed = event({ type: "message.failed", reason: stored });
      expect(webhookEventBody("prj_1", failed, message, null).data.reason).toBe(shown);
    }
  });
});

/**
 * A maximal event: every field at the longest its validation allows, each that users choose
 * escaped worst-case. A customer ID (at most 256 characters, any) and a workflow ID (at most 64)
 * of control characters take six bytes a character in JSON; an address takes its 320
 * characters; a link URL, which is an origin and an encoded path, its 2,048; and generated IDs,
 * codes, and numbers their longest.
 */
function maximalEvent(i: number): WebhookEventBody {
  const generated = (prefix: string) => `${prefix}_${String(i).padStart(40, "0")}`;
  const local = "a".repeat(64);
  const email = `${local}@${"d".repeat(63)}.${"e".repeat(63)}.${"f".repeat(63)}.`.padEnd(320, "g");
  return webhookEventBody(
    generated("prj"),
    {
      id: generated("mev"),
      type: "message.clicked",
      at: Number.MAX_SAFE_INTEGER,
      messageId: generated("msg"),
      engagement: { class: "machine", reason: "r".repeat(64), classifierVersion: "v".repeat(64) },
      linkIndex: Number.MAX_SAFE_INTEGER,
      reason: null,
    },
    {
      customerId: "\u0001".repeat(256),
      email,
      workflowId: "\u0002".repeat(64),
      workflowVersion: Number.MAX_SAFE_INTEGER,
      stepId: `s${"-".repeat(63)}`,
    },
    `https://${"h".repeat(63)}.example.test/${"p".repeat(2_048 - 8 - 63 - 14)}`,
  );
}

const email = (e: WebhookEventBody) => e.data.email as string;
const linkUrl = (e: WebhookEventBody) => (e.data.link as { url: string }).url;

describe("packWebhookRequests", () => {
  it("puts a small batch in one body that parses back to its events", () => {
    const events = [1, 2, 3].map((i) =>
      webhookEventBody("prj_1", event({ id: `mev_${i}` }), message, null),
    );
    const [only, ...rest] = packWebhookRequests(events);
    expect(rest).toEqual([]);
    expect(JSON.parse(only!.body)).toEqual({ events });
    expect(only!.eventIds).toEqual(["mev_1", "mev_2", "mev_3"]);
  });

  it("sends a batch of 100 maximal events in six bodies of at most 96,000 bytes, in order", () => {
    const events = Array.from({ length: WEBHOOK_BATCH_MAX_EVENTS }, (_, i) => maximalEvent(i));
    const requests = packWebhookRequests(events);
    expect(email(events[0]!)).toHaveLength(320);
    expect(linkUrl(events[0]!)).toHaveLength(2_048);
    // Such an event is about 5 KB, so a batch of them is six requests. ADR 0059 estimated about
    // 4 KB and five, leaving out a customer ID's worst-case escaping; its amendment says six.
    expect(byteLength(JSON.stringify(events[0]))).toBeLessThan(5_200);
    expect(requests).toHaveLength(6);
    for (const request of requests) {
      expect(byteLength(request.body)).toBeLessThanOrEqual(WEBHOOK_BATCH_MAX_BYTES);
    }
    expect(requests.flatMap((r) => r.eventIds)).toEqual(events.map((e) => e.id));
    expect(requests.flatMap((r) => JSON.parse(r.body).events)).toEqual(events);
    const ids = requests.map((r) => webhookRequestId("whk_1", r.eventIds));
    expect(new Set(ids).size).toBe(requests.length);
  });

  it("fills each body as far as the limit allows", () => {
    const events = Array.from({ length: 10 }, (_, i) =>
      webhookEventBody("prj_1", event({ id: `mev_${i}` }), message, null),
    );
    const one = byteLength(JSON.stringify(events[0]));
    const limit = byteLength('{"events":[]}') + 3 * one + 2;
    const requests = packWebhookRequests(events, limit);
    expect(requests.map((r) => r.eventIds.length)).toEqual([3, 3, 3, 1]);
    for (const request of requests) expect(byteLength(request.body)).toBeLessThanOrEqual(limit);
  });
});

describe("webhookRequestId", () => {
  it("is whr_ and the same for the same endpoint and events in any order", () => {
    const id = webhookRequestId("whk_1", ["mev_b", "mev_a"]);
    expect(id).toMatch(/^whr_/);
    expect(webhookRequestId("whk_1", ["mev_a", "mev_b"])).toBe(id);
    expect(webhookRequestId("whk_2", ["mev_a", "mev_b"])).not.toBe(id);
    expect(webhookRequestId("whk_1", ["mev_a"])).not.toBe(id);
  });
});

describe("sendWebhookEvents", () => {
  const key = new Uint8Array(32).fill(7);
  const earlier = new Uint8Array(32).fill(9);

  function recording(statuses: number[]) {
    const posts: Parameters<OutboundHttp["post"]>[0][] = [];
    const http: OutboundHttp = {
      post: async (request) => {
        posts.push(request);
        return { status: statuses[posts.length - 1] ?? 200, errorClass: null };
      },
    };
    return { http, posts };
  }

  it("signs each request with every key, by Standard Webhooks, at the clock's second", async () => {
    const clock = new ManualClock(1_700_000_000_999);
    const { http, posts } = recording([204]);
    const events = [webhookEventBody("prj_1", event(), message, null)];
    const sent = await sendWebhookEvents(
      { http, signer, clock },
      { endpointId: "whk_1", url: "https://hooks.example.test/in", keys: [key, earlier] },
      events,
    );
    expect(sent).toEqual({ delivered: true, status: 204 });
    const [post] = posts;
    const id = webhookRequestId("whk_1", ["mev_1"]);
    const signed = utf8ToBytes(`${id}.1700000000.${post!.body}`);
    expect(post).toEqual({
      url: "https://hooks.example.test/in",
      body: JSON.stringify({ events }),
      headers: {
        "content-type": "application/json",
        "user-agent": "Customer.lite-Webhooks",
        "webhook-id": id,
        "webhook-timestamp": "1700000000",
        "webhook-signature": [key, earlier]
          .map((k) => `v1,${bytesToBase64(hmac(sha256, k, signed))}`)
          .join(" "),
      },
    });
  });

  it("sends the requests one after another and stops at the first that is not 2xx", async () => {
    const events = Array.from({ length: WEBHOOK_BATCH_MAX_EVENTS }, (_, i) => maximalEvent(i));
    const { http, posts } = recording([200, 500]);
    const sent = await sendWebhookEvents(
      { http, signer, clock: new ManualClock(0) },
      { endpointId: "whk_1", url: "https://hooks.example.test/in", keys: [key] },
      events,
    );
    expect(sent).toEqual({ delivered: false, failure: { status: 500, errorClass: null } });
    expect(posts).toHaveLength(2);
  });

  it("is not delivered on a redirect or an error class", async () => {
    for (const result of [
      { status: 301, errorClass: null },
      { status: null, errorClass: "timeout" },
    ] as const) {
      const http: OutboundHttp = { post: async () => result };
      const sent = await sendWebhookEvents(
        { http, signer, clock: new ManualClock(0) },
        { endpointId: "whk_1", url: "https://hooks.example.test/in", keys: [key] },
        [webhookEventBody("prj_1", event(), message, null)],
      );
      expect(sent).toEqual({ delivered: false, failure: result });
    }
  });
});

describe("afterFailedWebhookAttempt", () => {
  it("retries on the ladder by attempt, and gives up at attempt 8", () => {
    expect(WEBHOOK_RETRY_DELAYS_SECONDS).toEqual([60, 300, 1_800, 7_200, 18_000, 36_000, 36_000]);
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(8);
    const delays = [1, 2, 3, 4, 5, 6, 7].map((n) => afterFailedWebhookAttempt(n));
    expect(delays).toEqual(
      WEBHOOK_RETRY_DELAYS_SECONDS.map((delaySeconds) => ({ ack: false, delaySeconds })),
    );
    expect(afterFailedWebhookAttempt(8)).toEqual({ ack: true });
    expect(afterFailedWebhookAttempt(21)).toEqual({ ack: true });
    // Every delay is within Cloudflare Queues' 24-hour limit.
    for (const delay of WEBHOOK_RETRY_DELAYS_SECONDS) expect(delay).toBeLessThanOrEqual(86_400);
  });
});

describe("parseWebhookBatchJob", () => {
  const job = {
    v: 1,
    kind: "webhook_batch",
    workspaceId: "ws_1",
    projectId: "prj_1",
    endpointId: "whk_1",
    events: [event()],
  };

  it("reads a version-1 batch, and keeps an event type this build does not know", () => {
    expect(parseWebhookBatchJob(job)).toEqual(job);
    const newer = { ...job, events: [event({ type: "message.newer" as never })] };
    expect(parseWebhookBatchJob(newer)).toEqual(newer);
  });

  it("reads every engagement the tracking queue records, a proxy's reason of any text included", () => {
    const engagement = {
      class: "proxied",
      reason: "Some Proxy/2.0 (beta)",
      classifierVersion: "v 1",
    };
    const clicked = {
      ...job,
      events: [event({ type: "message.clicked", engagement, linkIndex: 0 } as never)],
    };
    expect(parseWebhookBatchJob(clicked)).toEqual(clicked);
  });

  it("refuses anything else: another version, extra keys, an address, or too many events", () => {
    for (const body of [
      { ...job, v: 2 },
      { ...job, email: "ada@example.test" },
      { ...job, events: [] },
      { ...job, events: Array.from({ length: 101 }, () => event()) },
      { ...job, events: [{ ...event(), url: "https://example.test/" }] },
      { ...job, events: [event({ messageId: "ada@example.test" })] },
      { ...job, projectId: "" },
      null,
      "webhook_batch",
    ]) {
      expect(parseWebhookBatchJob(body)).toBeNull();
    }
  });
});

describe("clickedLinkUrls", () => {
  const origins = linkOrigins({
    appOrigin: "https://app.example.test",
    trackingOrigin: "https://t.example.test",
  });
  const html =
    '<a href="https://example.test/pricing?ref=newsletter&amp;id=42#top">Pricing</a>' +
    '<a href="https://example.test/docs/start">Docs</a>';

  it("is the link's origin and path only, by its index", () => {
    expect(clickedLinkUrls(html, origins).get(0) ?? null).toBe("https://example.test/pricing");
    expect(clickedLinkUrls(html, origins).get(1) ?? null).toBe("https://example.test/docs/start");
  });

  it("is null for an index with no tracked link", () => {
    expect(clickedLinkUrls(html, origins).get(2) ?? null).toBeNull();
    // A link tracking leaves (too long to track) has no index a click could carry.
    const long = `https://example.test/${"p".repeat(MAX_WEBHOOK_LINK_URL_LENGTH)}`;
    expect(clickedLinkUrls(`<a href="${long}">Long</a>`, origins).get(0) ?? null).toBeNull();
  });
});
