// SPDX-License-Identifier: AGPL-3.0-only
import {
  CLASSIFIER_LIST_DATA,
  compileClassifierLists,
  signClickToken,
  signOpenToken,
  trackingKeyRing,
  type TrackingJob,
} from "@customer-lite/core";
import { describe, expect, it, vi } from "vitest";
import { createTracker, TRACKER_KEYS_PATH, type EngagementRecording } from "../src/index";

// The tracker (ADR 0020, ADR 0055): it redirects only to the URL inside a token
// this installation signed, answers every other link the same 404, and logs nothing.

// Obviously fake test keys, never real secrets.
const OLD = { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" };
const NEW = { kid: "k2", secret: "test-only-fake-signing-key-two-0000000000" };
const keys = trackingKeyRing([NEW, OLD]);
const ORIGIN = "https://track.example.test";
const claims = {
  projectId: "prj_1",
  messageId: "msg_1",
  linkIndex: 2,
  url: "https://shop.example.test/pricing?plan=pro",
};

function tracker(blocked: string[] = []) {
  return createTracker({ keys, blockedProjects: new Set(blocked) });
}

function get(handler: ReturnType<typeof tracker>, path: string, init?: RequestInit) {
  return handler(new Request(`${ORIGIN}${path}`, init), () => {});
}

const signed = signClickToken(keys, claims);

describe("the tracker's click redirect", () => {
  it("redirects a signed link to the URL in its token, uncached, unindexed, and without a referrer", () => {
    const response = get(tracker(), `/c/${signed}`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(claims.url);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("answers HEAD with the same redirect", () => {
    const response = get(tracker(), `/c/${signed}`, { method: "HEAD" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(claims.url);
  });

  it("verifies with every listed key, and refuses a token of a key that was removed", () => {
    const signedWithOld = signClickToken(trackingKeyRing([OLD]), claims);
    expect(get(tracker(), `/c/${signedWithOld}`).status).toBe(302);
    const retired = createTracker({ keys: trackingKeyRing([NEW]), blockedProjects: new Set() });
    expect(get(retired, `/c/${signedWithOld}`).status).toBe(404);
  });

  it("never takes a destination from the request: query, fragment, and headers are ignored", () => {
    const response = get(
      tracker(),
      `/c/${signed}?url=https://evil.example.test&next=//evil.example.test`,
      {
        headers: { referer: "https://evil.example.test", "x-forwarded-host": "evil.example.test" },
      },
    );
    expect(response.headers.get("location")).toBe(claims.url);
  });

  describe("one 404 for every link that does not redirect", () => {
    const forged = signClickToken(
      trackingKeyRing([{ kid: "k2", secret: "test-only-fake-attacker-key-0000000000000" }]),
      { ...claims, url: "https://evil.example.test/" },
    );
    const [payload, signature] = signed.split(".") as [string, string];
    const cases: Array<[string, string]> = [
      ["a token signed with a key the tracker does not have", `/c/${forged}`],
      ["a token whose signature was cut", `/c/${payload}.${signature.slice(1)}`],
      ["a token whose payload was swapped", `/c/${forged.split(".")[0]}.${signature}`],
      ["an open token on the click route", `/c/${signOpenToken(keys, claims)}`],
      ["a token with a path after it", `/c/${signed}/x`],
      ["a token encoded again", `/c/${encodeURIComponent(`${signed}%`)}`],
      ["no token", "/c/"],
      ["the root", "/"],
      ["an unknown path", "/redirect?to=https://evil.example.test"],
    ];

    it.each(cases)("for %s", (_case, path) => {
      const response = get(tracker(), path);
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it("for a project on the blocked list, with the same body as a forged token", async () => {
      const blocked = get(tracker(["prj_1"]), `/c/${signed}`);
      const forgedResponse = get(tracker(["prj_1"]), `/c/${forged}`);
      expect(blocked.status).toBe(404);
      expect(await blocked.text()).toBe(await forgedResponse.text());
      expect(get(tracker(["prj_other"]), `/c/${signed}`).status).toBe(302);
    });
  });

  it("answers any method but GET and HEAD with 405", () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const response = get(tracker(), `/c/${signed}`, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("logs nothing, for a redirect or a refusal", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    get(tracker(), `/c/${signed}`);
    get(tracker(["prj_1"]), `/c/${signed}`);
    get(tracker(), "/c/not-a-token");
    const calls = [...logged.mock.calls, ...warned.mock.calls, ...info.mock.calls];
    logged.mockRestore();
    warned.mockRestore();
    info.mockRestore();
    expect(calls).toEqual([]);
  });
});

describe("the tracker's open pixel (ADR 0046)", () => {
  const opened = signOpenToken(keys, { projectId: "prj_1", messageId: "msg_1" });

  async function expectPixel(response: Response) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/gif");
    expect(response.headers.get("cache-control")).toBe("no-store, private");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body).toHaveLength(43);
    expect(new TextDecoder().decode(body.slice(0, 6))).toBe("GIF89a");
  }

  it("answers a signed pixel with a transparent 1x1 GIF, never cached", async () => {
    await expectPixel(get(tracker(), `/o/${opened}`));
  });

  it("answers every pixel it will not record with the same image, so it tells nobody which tokens exist", async () => {
    const forged = signOpenToken(
      trackingKeyRing([{ kid: "k2", secret: "test-only-fake-attacker-key-0000000000000" }]),
      { projectId: "prj_1", messageId: "msg_1" },
    );
    for (const path of [`/o/${forged}`, `/o/${signed}`, `/o/${opened}x`, `/o/${opened}/x`, "/o/"]) {
      await expectPixel(get(tracker(), path));
    }
    await expectPixel(get(tracker(["prj_1"]), `/o/${opened}`));
    await expectPixel(get(tracker(), `/o/${opened}`, { method: "HEAD" }));
  });

  it("refuses an open token on the click route, and any method but GET and HEAD", () => {
    expect(get(tracker(), `/c/${opened}`).status).toBe(404);
    const response = get(tracker(), `/o/${opened}`, { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });
});

describe("the tracker's key IDs (the deploy check of ADR 0055)", () => {
  it("lists the IDs of the keys it verifies, never a key", async () => {
    const response = get(tracker(), TRACKER_KEYS_PATH);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ kids: ["k2", "k1"] });
    expect(body).not.toContain(NEW.secret);
    expect(body).not.toContain(OLD.secret);
  });
});

describe("the tracker's recording of a click (ADR 0046)", () => {
  const lists = compileClassifierLists(CLASSIFIER_LIST_DATA);
  const SAFARI =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

  function recorded(options: { firstSeen?: boolean; send?: () => Promise<void> } = {}) {
    const sent: TrackingJob[] = [];
    const deferred: Promise<unknown>[] = [];
    const dedupeKeys: string[] = [];
    const networkOf = vi.fn((_request: Request) => ({ ip: "192.0.2.10", asn: 64500 }));
    const recording: EngagementRecording = {
      lists,
      ids: { next: (prefix) => `${prefix}_1`, secret: () => "unused" },
      clock: { now: () => 1_700_000_000_000 },
      queue: {
        send: async (job) => {
          await options.send?.();
          sent.push(job);
        },
      },
      dedupe: {
        claim: async (key, windowSeconds) => {
          dedupeKeys.push(`${key}@${windowSeconds}`);
          return options.firstSeen ?? true;
        },
      },
      dedupeWindowSeconds: 10,
      networkOf,
    };
    const handler = createTracker({ keys, blockedProjects: new Set(["prj_blocked"]), recording });
    const answer = (path: string, init?: RequestInit) =>
      handler(new Request(`${ORIGIN}${path}`, init), (work) => void deferred.push(work));
    const settled = () => Promise.all(deferred);
    return { answer, settled, sent, dedupeKeys, networkOf };
  }

  it("redirects first, then hands the click to the tracking queue with IDs, time, and class only", async () => {
    const r = recorded();
    const response = r.answer(`/c/${signed}`, { headers: { "user-agent": SAFARI } });
    expect(response.status).toBe(302);
    await r.settled();
    expect(r.sent).toEqual([
      {
        v: 1,
        kind: "click",
        eventId: "evt_1",
        projectId: "prj_1",
        messageId: "msg_1",
        linkIndex: 2,
        at: 1_700_000_000_000,
        class: "direct",
        reason: null,
        classifierVersion: CLASSIFIER_LIST_DATA.version,
      },
    ]);
    expect(JSON.stringify(r.sent)).not.toMatch(/192\.0\.2\.10|Safari|shop\.example/);
    expect(r.dedupeKeys).toEqual(["prj_1/msg_1/click/2/direct@10"]);
  });

  it("classifies the request from its user agent and network", async () => {
    const r = recorded();
    r.networkOf.mockReturnValue({ ip: "192.0.2.10", asn: 8075 });
    r.answer(`/c/${signed}`, { headers: { "user-agent": "python-requests/2.31" } });
    await r.settled();
    expect(r.sent[0]).toMatchObject({ class: "machine", reason: "scanner" });
    expect(r.dedupeKeys).toEqual(["prj_1/msg_1/click/2/machine@10"]);
  });

  it("drops a click the edge already saw within the window", async () => {
    const r = recorded({ firstSeen: false });
    expect(r.answer(`/c/${signed}`).status).toBe(302);
    await r.settled();
    expect(r.sent).toEqual([]);
  });

  it("records nothing for HEAD, a refused token, or a blocked project, and never reads their network", async () => {
    const r = recorded();
    const blocked = signClickToken(keys, { ...claims, projectId: "prj_blocked" });
    expect(r.answer(`/c/${signed}`, { method: "HEAD" }).status).toBe(302);
    expect(r.answer(`/c/${signed}x`).status).toBe(404);
    expect(r.answer(`/c/${blocked}`).status).toBe(404);
    await r.settled();
    expect(r.sent).toEqual([]);
    expect(r.networkOf).not.toHaveBeenCalled();
  });

  it("still redirects when the queue fails, and logs no address, user agent, or URL", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = recorded({ send: () => Promise.reject(new Error("queue unavailable")) });
    expect(r.answer(`/c/${signed}`, { headers: { "user-agent": SAFARI } }).status).toBe(302);
    await r.settled();
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("recording a click failed");
    expect(logged).not.toMatch(/192\.0\.2\.10|Safari|shop\.example/);
    errors.mockRestore();
  });

  it("still redirects when classifying the request throws", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = recorded();
    r.networkOf.mockImplementation(() => {
      throw new Error("no network data");
    });
    expect(r.answer(`/c/${signed}`).status).toBe(302);
    await r.settled();
    expect(r.sent).toEqual([]);
    expect(JSON.stringify(errors.mock.calls)).toContain("recording a click failed (message msg_1)");
    errors.mockRestore();
  });
});

describe("the tracker's recording of an open (ADR 0046)", () => {
  const lists = compileClassifierLists(CLASSIFIER_LIST_DATA);
  const opened = signOpenToken(keys, { projectId: "prj_1", messageId: "msg_1" });
  const blocked = signOpenToken(keys, { projectId: "prj_blocked", messageId: "msg_1" });
  // An address on Apple's egress list, whatever the list holds when it is regenerated.
  const RELAY = CLASSIFIER_LIST_DATA.privateRelayRanges[0]!.split("/")[0]!;

  function recorded(send: () => Promise<void> = async () => {}) {
    const sent: TrackingJob[] = [];
    const deferred: Promise<unknown>[] = [];
    const dedupeKeys: string[] = [];
    const networkOf = vi.fn((_request: Request) => ({ ip: RELAY, asn: 13335 }));
    const recording: EngagementRecording = {
      lists,
      ids: { next: (prefix) => `${prefix}_1`, secret: () => "unused" },
      clock: { now: () => 1_700_000_000_000 },
      queue: {
        send: async (job) => {
          await send();
          sent.push(job);
        },
      },
      dedupe: {
        claim: async (key) => {
          dedupeKeys.push(key);
          return true;
        },
      },
      dedupeWindowSeconds: 10,
      networkOf,
    };
    const handler = createTracker({ keys, blockedProjects: new Set(["prj_blocked"]), recording });
    const answer = (path: string, init?: RequestInit) =>
      handler(new Request(`${ORIGIN}${path}`, init), (work) => void deferred.push(work));
    return { answer, settled: () => Promise.all(deferred), sent, dedupeKeys, networkOf };
  }

  it("answers first, then hands the open to the tracking queue, Apple's mail proxy classified as a machine", async () => {
    const r = recorded();
    expect(r.answer(`/o/${opened}`, { headers: { "user-agent": "Mozilla/5.0" } }).status).toBe(200);
    await r.settled();
    expect(r.sent).toEqual([
      {
        v: 1,
        kind: "open",
        eventId: "evt_1",
        projectId: "prj_1",
        messageId: "msg_1",
        at: 1_700_000_000_000,
        class: "machine",
        reason: "apple_mpp",
        classifierVersion: CLASSIFIER_LIST_DATA.version,
      },
    ]);
    expect(JSON.stringify(r.sent)).not.toContain(RELAY);
    expect(r.dedupeKeys).toEqual(["prj_1/msg_1/open/machine"]);
  });

  it("records nothing for HEAD, a refused token, or a blocked project, and never reads their network", async () => {
    const r = recorded();
    r.answer(`/o/${opened}`, { method: "HEAD" });
    r.answer(`/o/${opened}x`);
    r.answer(`/o/${blocked}`);
    await r.settled();
    expect(r.sent).toEqual([]);
    expect(r.networkOf).not.toHaveBeenCalled();
  });

  it("still answers with the image when the queue fails, and logs only the message ID", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = recorded(() => Promise.reject(new Error("queue unavailable")));
    expect(r.answer(`/o/${opened}`, { headers: { "user-agent": "Mozilla/5.0" } }).status).toBe(200);
    await r.settled();
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("recording an open failed (message msg_1)");
    expect(logged).not.toContain(RELAY);
    errors.mockRestore();
  });
});
