// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import {
  CLASSIFIER_LIST_DATA,
  verifyClickToken,
  trackingKeyRing,
  type TrackingJob,
} from "@customer-lite/core";
import { describeFrozenClickToken } from "@customer-lite/testing-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileAtStart, createTrackerWorker, type TrackerEnv } from "../src/tracker";
import {
  api,
  makeLive,
  DAY_MS,
  messagesOf,
  operator,
  passTime,
  seedIsolationFixture,
  waitForDelivery,
} from "./fixture";
import { clock, envOverrides, sentEmails } from "./worker";

// Click tracking on Cloudflare (ADR 0020, ADR 0055): the `api` Worker's delivery
// rewrites links to the tracker's origin, and the separate `tracker` Worker
// redirects a signed link to its URL.

afterEach(() => vi.restoreAllMocks());

// Obviously fake test keys, never real secrets.
const KEY = { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" };
const KEYS = JSON.stringify([KEY]);
const TRACKING_ORIGIN = "https://track.test";
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

/** A tracking queue that keeps nothing, for the tests of the tracker's own settings. */
const noQueue = { send: async () => {} } as unknown as Queue<TrackingJob>;

function trackerFetch(env: TrackerEnv, url: string, init?: RequestInit) {
  const tracker = createTrackerWorker();
  return tracker.fetch!(
    new Request(url, init) as Parameters<NonNullable<typeof tracker.fetch>>[0],
    env,
    ctx,
  );
}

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
        html: '<p>Hello, see <a href="https://shop.example.test/pricing">our pricing</a>.</p>',
      },
    ],
  },
};

describeFrozenClickToken("workerd");

describe("tracked links through the Workers", () => {
  it("rewrites a marketing link to the tracker, which redirects it to the link's URL", async () => {
    Object.assign(envOverrides, { TRACKING_ORIGIN, TRACKING_SIGNING_KEYS: KEYS });
    const { p1 } = await seedIsolationFixture();
    expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
    await makeLive(p1, "welcome");
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    expect(
      (await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" })).status,
    ).toBe(200);
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");

    const sent = sentEmails.filter((s) => s.tags.projectId === p1.projectId);
    expect(sent).toHaveLength(1);
    const href = /href="([^"]+)"/.exec(sent[0]!.email.html!)![1]!;
    expect(href.startsWith(`${TRACKING_ORIGIN}/c/`)).toBe(true);
    const token = href.slice(`${TRACKING_ORIGIN}/c/`.length);
    expect(verifyClickToken(trackingKeyRing([KEY]), token)).toMatchObject({
      projectId: p1.projectId,
      linkIndex: 0,
      url: "https://shop.example.test/pricing",
    });
    // The unsubscribe header still points to the app, and the text part is as written.
    expect(sent[0]!.email.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.test\/u\//);
    expect(sent[0]!.email.text).toBe("Hello");

    const redirect = await trackerFetch({ TRACKING_SIGNING_KEYS: KEYS }, href, {
      redirect: "manual",
    });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("https://shop.example.test/pricing");
    expect(redirect.headers.get("cache-control")).toBe("no-store");

    // Blocked, the same link answers 404 (ADR 0055).
    const blocked = await trackerFetch(
      { TRACKING_SIGNING_KEYS: KEYS, TRACKER_BLOCKED_PROJECTS: p1.projectId },
      href,
    );
    expect(blocked.status).toBe(404);
    expect(await messagesOf(p1, "ada")).toHaveLength(1);
  });

  it("records a click the tracker redirected, through the tracking queue, in the message's project (ADR 0046)", async () => {
    Object.assign(envOverrides, { TRACKING_ORIGIN, TRACKING_SIGNING_KEYS: KEYS });
    const { p1, p2 } = await seedIsolationFixture();
    expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
    await makeLive(p1, "welcome");
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    const [message] = await messagesOf(p1, "ada");
    const sent = sentEmails.filter((s) => s.tags.projectId === p1.projectId);
    const href = /href="([^"]+)"/.exec(sent[0]!.email.html!)![1]!;

    // A person clicks a few minutes after the mail arrived; the HEAD a link checker sends records nothing.
    clock.advance(5 * 60_000);
    const deferred: Promise<unknown>[] = [];
    const tracker = createTrackerWorker({ clock });
    const answer = (method: string) =>
      tracker.fetch!(
        new Request(href, {
          method,
          headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" },
        }) as Parameters<NonNullable<typeof tracker.fetch>>[0],
        { TRACKING_SIGNING_KEYS: KEYS, TRACKING: env.TRACKING },
        { ...ctx, waitUntil: (work: Promise<unknown>) => void deferred.push(work) },
      );
    expect((await answer("HEAD")).status).toBe(302);
    expect((await answer("GET")).status).toBe(302);
    await Promise.all(deferred);

    await vi.waitFor(
      async () => {
        const got = await api(p1, "GET", `/api/messages/${message!.id}`);
        expect(got.body).toMatchObject({
          facts: { firstClickAt: clock.now(), firstHumanClickAt: clock.now() },
          engagements: [{ kind: "click", linkIndex: 0, class: "direct", reason: null }],
        });
      },
      { timeout: 10_000, interval: 50 },
    );
    // Another project's key cannot read it.
    expect((await api(p2, "GET", `/api/messages/${message!.id}`)).status).toBe(404);
  });

  it("still redirects a closed workspace's link, and records nothing of the click (ADR 0064)", async () => {
    Object.assign(envOverrides, { TRACKING_ORIGIN, TRACKING_SIGNING_KEYS: KEYS });
    const { p1 } = await seedIsolationFixture();
    expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
    await makeLive(p1, "welcome");
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    const [message] = await messagesOf(p1, "ada");
    const sent = sentEmails.filter((s) => s.tags.projectId === p1.projectId);
    const href = /href="([^"]+)"/.exec(sent[0]!.email.html!)![1]!;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await operator("POST", `/operator/workspaces/${p1.workspaceId}/close`)).status).toBe(
      200,
    );

    clock.advance(5 * 60_000);
    const deferred: Promise<unknown>[] = [];
    const tracker = createTrackerWorker({ clock });
    const answer = await tracker.fetch!(
      new Request(href, {
        headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" },
      }) as Parameters<NonNullable<typeof tracker.fetch>>[0],
      { TRACKING_SIGNING_KEYS: KEYS, TRACKING: env.TRACKING },
      { ...ctx, waitUntil: (work: Promise<unknown>) => void deferred.push(work) },
    );
    expect(answer.status).toBe(302);
    expect(answer.headers.get("location")).toBe("https://shop.example.test/pricing");
    await Promise.all(deferred);
    // The tracking queue's consumer reached the closed store, which dropped the click.
    await vi.waitFor(
      () =>
        expect(log.mock.calls.flat().join("\n")).toMatch(
          /recorded clicks and opens of project \S+: its workspace is closed/,
        ),
      { timeout: 4_000, interval: 50 },
    );
    expect((await operator("POST", `/operator/workspaces/${p1.workspaceId}/reopen`)).status).toBe(
      200,
    );
    expect((await api(p1, "GET", `/api/messages/${message!.id}`)).body).toMatchObject({
      facts: { firstClickAt: null },
      engagements: [],
    });
  });

  it("adds the open pixel, and records its opens through the tracking queue, Apple's mail proxy as a machine (ADR 0046)", async () => {
    Object.assign(envOverrides, { TRACKING_ORIGIN, TRACKING_SIGNING_KEYS: KEYS });
    const { p1 } = await seedIsolationFixture();
    expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
    await makeLive(p1, "welcome");
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    const [message] = await messagesOf(p1, "ada");
    const sent = sentEmails.filter((s) => s.tags.projectId === p1.projectId);
    const src = /<img src="([^"]+)"/.exec(sent[0]!.email.html!)![1]!;
    expect(src.startsWith(`${TRACKING_ORIGIN}/o/`)).toBe(true);

    const deferred: Promise<unknown>[] = [];
    const tracker = createTrackerWorker({ clock });
    const fetchPixel = (headers: Record<string, string>) =>
      tracker.fetch!(
        new Request(src, { headers }) as Parameters<NonNullable<typeof tracker.fetch>>[0],
        { TRACKING_SIGNING_KEYS: KEYS, TRACKING: env.TRACKING },
        { ...ctx, waitUntil: (work: Promise<unknown>) => void deferred.push(work) },
      );
    // Apple's mail proxy fetches it through a Private Relay egress, with the bare user agent.
    clock.advance(5 * 60_000);
    const proxyAt = clock.now();
    const relay = CLASSIFIER_LIST_DATA.privateRelayRanges[0]!.split("/")[0]!;
    const proxied = await fetchPixel({ "user-agent": "Mozilla/5.0", "cf-connecting-ip": relay });
    expect(proxied.status).toBe(200);
    expect(proxied.headers.get("content-type")).toBe("image/gif");
    // Then a person opens it in a browser-like mail app.
    clock.advance(60_000);
    await fetchPixel({ "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" });
    await Promise.all(deferred);

    await vi.waitFor(
      async () => {
        const got = await api(p1, "GET", `/api/messages/${message!.id}`);
        expect(got.body).toMatchObject({
          facts: { firstOpenAt: proxyAt, firstHumanOpenAt: clock.now(), firstClickAt: null },
          engagements: [
            { kind: "open", linkIndex: null, class: "machine", reason: "apple_mpp" },
            { kind: "open", linkIndex: null, class: "direct", reason: null },
          ],
        });
      },
      { timeout: 10_000, interval: 50 },
    );
  });

  it("sends the HTML as written while TRACKING_ORIGIN is unset", async () => {
    Object.assign(envOverrides, { TRACKING_SIGNING_KEYS: KEYS });
    const { p1 } = await seedIsolationFixture();
    expect((await api(p1, "PUT", "/api/workflows/welcome", linkedWorkflow)).status).toBe(200);
    await makeLive(p1, "welcome");
    await api(p1, "PUT", "/api/customers/ada", { email: "ada@example.test" });
    await api(p1, "POST", "/api/events", { customerId: "ada", name: "signup" });
    await passTime(p1, DAY_MS);
    await waitForDelivery(p1, "ada");
    const sent = sentEmails.filter((s) => s.tags.projectId === p1.projectId);
    expect(sent[0]!.email.html).toBe(linkedWorkflow.definition.steps[0]!.html);
  });
});

describe("compiling the classifier lists when the tracker starts", () => {
  it("keeps the compiled lists", () => {
    const compiled = compileAtStart(CLASSIFIER_LIST_DATA);
    expect("lists" in compiled && compiled.lists.version).toBe(CLASSIFIER_LIST_DATA.version);
  });

  it("keeps why they could not be compiled, rather than throwing", () => {
    expect(
      compileAtStart({ ...CLASSIFIER_LIST_DATA, privateRelayRanges: ["192.0.2.0/33"] }),
    ).toEqual({ error: 'classifier lists: "192.0.2.0/33" is not a CIDR range' });
  });
});

describe("the tracker Worker's configuration", () => {
  it.each<[string, TrackerEnv, string]>([
    ["no keys", {}, "TRACKING_SIGNING_KEYS is not set"],
    [
      "keys that are not JSON",
      { TRACKING_SIGNING_KEYS: "k1:secret" },
      "TRACKING_SIGNING_KEYS is not JSON",
    ],
  ])("answers 503 with %s, and logs the variable, never a value", async (_case, env, problem) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await trackerFetch(env, `${TRACKING_ORIGIN}/c/anything`);
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(log.mock.calls).toEqual([[`refusing to serve: ${problem}`]]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret"');
  });

  it("still answers a pixel with the image while it refuses to serve links, so no mail shows a broken image", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await trackerFetch({}, `${TRACKING_ORIGIN}/o/anything`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/gif");
  });

  it("follows a changed blocked list at once, and reports a bad entry once per configuration", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { signClickToken } = await import("@customer-lite/core");
    const url = `${TRACKING_ORIGIN}/c/${signClickToken(trackingKeyRing([KEY]), {
      projectId: "prj_1",
      messageId: "msg_1",
      linkIndex: 0,
      url: "https://shop.example.test/",
    })}`;
    const tracker = createTrackerWorker();
    const fetchWith = (blocked: string) =>
      tracker.fetch!(
        new Request(url) as Parameters<NonNullable<typeof tracker.fetch>>[0],
        { TRACKING_SIGNING_KEYS: KEYS, TRACKER_BLOCKED_PROJECTS: blocked, TRACKING: noQueue },
        ctx,
      );
    expect((await fetchWith("prj 2")).status).toBe(302);
    expect((await fetchWith("prj 2")).status).toBe(302);
    expect((await fetchWith("prj 2, prj_1")).status).toBe(404);
    expect((await fetchWith("")).status).toBe(302);
    expect(log.mock.calls).toEqual([
      ["TRACKER_BLOCKED_PROJECTS entry 1 is not a project ID; it blocks nothing"],
      ["TRACKER_BLOCKED_PROJECTS entry 1 is not a project ID; it blocks nothing"],
    ]);
  });

  it("redirects without recording, and says so once, while the TRACKING queue is not bound", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { signClickToken } = await import("@customer-lite/core");
    const url = `${TRACKING_ORIGIN}/c/${signClickToken(trackingKeyRing([KEY]), {
      projectId: "prj_1",
      messageId: "msg_1",
      linkIndex: 0,
      url: "https://shop.example.test/",
    })}`;
    const tracker = createTrackerWorker();
    for (let i = 0; i < 2; i += 1) {
      const response = await tracker.fetch!(
        new Request(url) as Parameters<NonNullable<typeof tracker.fetch>>[0],
        { TRACKING_SIGNING_KEYS: KEYS },
        ctx,
      );
      expect(response.status).toBe(302);
    }
    expect(log.mock.calls).toEqual([
      ["recording no clicks or opens: the TRACKING queue is not bound"],
    ]);
  });

  it("still redirects, recording nothing, with a TRACKER_DEDUPE_WINDOW that is not a positive integer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => {});
    const { signClickToken } = await import("@customer-lite/core");
    const token = signClickToken(trackingKeyRing([KEY]), {
      projectId: "prj_1",
      messageId: "msg_1",
      linkIndex: 0,
      url: "https://shop.example.test/",
    });
    const response = await trackerFetch(
      {
        TRACKING_SIGNING_KEYS: KEYS,
        TRACKING: { send } as unknown as Queue<TrackingJob>,
        TRACKER_DEDUPE_WINDOW: "10s",
      },
      `${TRACKING_ORIGIN}/c/${token}`,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://shop.example.test/");
    expect(send).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      ["recording no clicks or opens: TRACKER_DEDUPE_WINDOW must be a positive integer"],
    ]);
  });

  it("still redirects, recording nothing, when the classifier lists could not be compiled at start", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => {});
    const { signClickToken } = await import("@customer-lite/core");
    const token = signClickToken(trackingKeyRing([KEY]), {
      projectId: "prj_1",
      messageId: "msg_1",
      linkIndex: 0,
      url: "https://shop.example.test/",
    });
    const tracker = createTrackerWorker({
      lists: { error: 'classifier lists: "192.0.2.0/33" is not a CIDR range' },
    });
    const env = {
      TRACKING_SIGNING_KEYS: KEYS,
      TRACKING: { send } as unknown as Queue<TrackingJob>,
    };
    for (let i = 0; i < 2; i += 1) {
      const response = await tracker.fetch!(
        new Request(`${TRACKING_ORIGIN}/c/${token}`) as Parameters<
          NonNullable<typeof tracker.fetch>
        >[0],
        env,
        ctx,
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://shop.example.test/");
    }
    expect(send).not.toHaveBeenCalled();
    // logError masks the address in the message (ADR 0032).
    expect(log.mock.calls).toEqual([
      ['recording no clicks or opens: classifier lists: "[ip]/33" is not a CIDR range'],
    ]);
  });

  it("keeps blocking the readable entries of a list with one it cannot read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { signClickToken } = await import("@customer-lite/core");
    const token = signClickToken(trackingKeyRing([KEY]), {
      projectId: "prj_1",
      messageId: "msg_1",
      linkIndex: 0,
      url: "https://shop.example.test/",
    });
    const response = await trackerFetch(
      { TRACKING_SIGNING_KEYS: KEYS, TRACKER_BLOCKED_PROJECTS: "prj 2, prj_1", TRACKING: noQueue },
      `${TRACKING_ORIGIN}/c/${token}`,
    );
    expect(response.status).toBe(404);
    expect(log.mock.calls).toEqual([
      ["TRACKER_BLOCKED_PROJECTS entry 1 is not a project ID; it blocks nothing"],
    ]);
  });
});
