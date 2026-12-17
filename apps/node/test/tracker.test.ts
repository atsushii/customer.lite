// SPDX-License-Identifier: AGPL-3.0-only
import {
  CLASSIFIER_LIST_DATA,
  signClickToken,
  signOpenToken,
  trackingKeyRing,
  type TrackingJob,
} from "@customer-lite/core";
import { ManualClock } from "@customer-lite/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trustedProxiesOf, type Forwarding } from "../src/client-address";
import { createInProcessEngagementDedupe } from "../src/engagement-dedupe";
import type { Environment } from "../src/environment";
import { createTrackerHandler, trackerLists } from "../src/tracker";

// The `tracker` service (ADR 0020; ADR 0079, decisions 17 and 19): composition's tracker on its
// own port, behind the client address this root reads, with no network number, and `/healthz`
// answered before any routing.

afterEach(() => vi.restoreAllMocks());

// Obviously fake test keys, never real secrets.
const KEY = { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" };
const KEYS = trackingKeyRing([KEY]);
const env: Environment = Object.freeze({ TRACKING_SIGNING_KEYS: JSON.stringify([KEY]) });
const CLAIMS = { projectId: "prj_one", messageId: "msg_one" };
const URL_ = "https://shop.example.test/pricing";

/** An address of Apple's Private Relay egress, from the lists the tracker classifies with. */
const RELAY_ADDRESS = CLASSIFIER_LIST_DATA.privateRelayRanges
  .find((range) => !range.includes(":"))!
  .split("/")[0]!;

/** `X-Forwarded-For` from the proxy at 10.0.0.2. */
const BEHIND_PROXY: Forwarding = {
  header: "x-forwarded-for",
  trustedProxies: trustedProxiesOf("10.0.0.2"),
};

function tracker(options: { forwarding?: Forwarding | null; healthy?: boolean } = {}) {
  const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
  const jobs: TrackingJob[] = [];
  const deferred: Promise<unknown>[] = [];
  const fetch = createTrackerHandler({
    environment: () => env,
    forwarding: options.forwarding ?? null,
    clock,
    lists: trackerLists(),
    trackingQueue: { send: async (job) => void jobs.push(job) },
    engagementDedupe: createInProcessEngagementDedupe(clock),
    healthy: async () => options.healthy ?? true,
    defer: (work) => void deferred.push(work),
  });
  return {
    clock,
    jobs,
    fetch,
    /** Every job the answers so far handed on, once recorded. */
    recorded: async () => {
      await Promise.all(deferred);
      return jobs;
    },
  };
}

const clickUrl = () =>
  `http://track.example.test:3001/c/${signClickToken(KEYS, { ...CLAIMS, linkIndex: 0, url: URL_ })}`;
const openUrl = () => `http://track.example.test:3001/o/${signOpenToken(KEYS, CLAIMS)}`;

describe("the tracker", () => {
  it("redirects a click, and records it once however often it is followed within the window", async () => {
    const t = tracker();
    const click = (method = "GET") =>
      t.fetch(
        new Request(clickUrl(), {
          method,
          headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" },
        }),
        "203.0.113.7",
      );
    // A link checker's HEAD redirects and records nothing.
    expect((await click("HEAD")).status).toBe(302);
    const first = await click();
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe(URL_);
    expect((await click()).status).toBe(302);
    expect(await t.recorded()).toEqual([
      expect.objectContaining({
        kind: "click",
        projectId: CLAIMS.projectId,
        messageId: CLAIMS.messageId,
        linkIndex: 0,
        class: "direct",
      }),
    ]);
  });

  it("ignores a forged forwarded header without CLIENT_IP_HEADER: the socket's address classifies", async () => {
    const t = tracker();
    const forged = {
      // Apple's mail proxy's user agent from Private Relay's egress is a machine's open.
      "user-agent": "Mozilla/5.0",
      "x-forwarded-for": RELAY_ADDRESS,
      "x-real-ip": RELAY_ADDRESS,
      "cf-connecting-ip": RELAY_ADDRESS,
      "x-customer-lite-client-address": RELAY_ADDRESS,
    };
    const pixel = await t.fetch(new Request(openUrl(), { headers: forged }), "203.0.113.7");
    expect(pixel.status).toBe(200);
    expect(await t.recorded()).toEqual([
      expect.objectContaining({ kind: "open", class: "direct" }),
    ]);
  });

  it("reads the right-most entry of CLIENT_IP_HEADER from a trusted proxy", async () => {
    const t = tracker({ forwarding: BEHIND_PROXY });
    const headers = {
      "user-agent": "Mozilla/5.0",
      "x-forwarded-for": `203.0.113.9, ${RELAY_ADDRESS}`,
    };
    await t.fetch(new Request(openUrl(), { headers }), "10.0.0.2");
    expect(await t.recorded()).toEqual([
      expect.objectContaining({ kind: "open", class: "machine", reason: "apple_mpp" }),
    ]);
  });

  it("ignores CLIENT_IP_HEADER from a peer that is not a trusted proxy: the socket's address classifies", async () => {
    const t = tracker({ forwarding: BEHIND_PROXY });
    const headers = { "user-agent": "Mozilla/5.0", "x-forwarded-for": RELAY_ADDRESS };
    await t.fetch(new Request(openUrl(), { headers }), "10.0.0.3");
    expect(await t.recorded()).toEqual([
      expect.objectContaining({ kind: "open", class: "direct" }),
    ]);
  });

  it("answers /healthz before any routing, with a fixed body", async () => {
    const up = await tracker().fetch(new Request("http://10.0.0.5:3001/healthz"), "10.0.0.1");
    expect(up.status).toBe(200);
    expect(await up.text()).toBe("ok\n");
    const down = await tracker({ healthy: false }).fetch(
      new Request("http://10.0.0.5:3001/healthz"),
      "10.0.0.1",
    );
    expect(down.status).toBe(503);
    expect(await down.text()).toBe("unavailable\n");
  });

  it("answers 503 and records nothing without TRACKING_SIGNING_KEYS", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = tracker();
    const fetch = createTrackerHandler({
      environment: () => Object.freeze({}),
      forwarding: null,
      clock: t.clock,
      lists: trackerLists(),
      trackingQueue: { send: async (job) => void t.jobs.push(job) },
      engagementDedupe: createInProcessEngagementDedupe(t.clock),
      healthy: async () => true,
      defer: () => {},
    });
    expect((await fetch(new Request(clickUrl()), "203.0.113.7")).status).toBe(503);
    expect(t.jobs).toEqual([]);
  });
});
