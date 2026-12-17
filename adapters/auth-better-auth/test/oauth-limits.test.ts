// SPDX-License-Identifier: AGPL-3.0-only
import { unrestrictedApiAccess } from "@customer-lite/core";
import { hmacSha256Hex } from "@customer-lite/adapter-webcrypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cimdDiscovery, createFetchAdmission, KNOWN_CIMD_CLIENT_IDS } from "../src/mcp-oauth";
import { createRateLimitStore, type RateLimitRule, type RateLimitStore } from "../src/rate-limits";
import { db, failingStatements, newHarnessState, signInOptions, SINGLE_ORIGIN } from "./harness";
import {
  authorizePath,
  CLIENT_ID,
  clientDocument,
  connect,
  newUser,
  oauthHarness,
  pkce,
  refresh,
  seedTenants,
} from "./oauth";
import { controlPlane } from "./control-plane";

// ADR 0051's D1 limits: the authorize endpoint per client IP, and the CIMD
// fetch of a client not yet stored per client IP and, but for a known one, per
// client host. The prerequisite of MCP_OAUTH on any publicly reachable deployment.

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Claude Code's client_id, which the authorization server knows by name (#99). */
const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata";

// The file's tests share one database: each starts with Claude Code never connected, and with
// no limit spent (the flood below leaves claude.ai's spent, in a window that starts later).
beforeEach(async () => {
  await db().prepare("DELETE FROM oauth_clients WHERE client_id = ?").bind(CLAUDE_CODE).run();
  await db().prepare("DELETE FROM auth_rate_limits").run();
});

/** A store that refuses the keys `refused` matches and records every key and rule it is asked about. */
function refusing() {
  const state = {
    refused: null as RegExp | null,
    consumed: [] as Array<[string, RateLimitRule]>,
  };
  const rateLimits: RateLimitStore = {
    async consume(key, rule) {
      state.consumed.push([key, rule]);
      return state.refused?.test(key)
        ? { allowed: false, retryAfter: 42 }
        : { allowed: true, retryAfter: null };
    },
  };
  const keys = () => state.consumed.map(([key]) => key);
  return { state, rateLimits, keys };
}

async function setUp(h = oauthHarness()) {
  const t = await seedTenants();
  const user = await newUser(h, t);
  return { h, t, user };
}

async function authorizeAs(
  s: Awaited<ReturnType<typeof setUp>>,
  ip: string,
  clientId = CLIENT_ID,
  headers: Record<string, string> = {},
): Promise<Response> {
  const { challenge } = await pkce();
  const request = new Request(
    `https://app.test${authorizePath({ challenge, scope: "read", clientId })}`,
    { headers: { cookie: s.user.cookie, "cf-connecting-ip": ip, ...headers }, redirect: "manual" },
  );
  return s.h.signIn.fetch(request);
}

/** A client document at `id`, served by the harness's network. */
function serve(h: ReturnType<typeof oauthHarness>, id: string) {
  h.documents.set(id, { ...clientDocument, client_id: id });
}

describe("the authorize endpoint's limit", () => {
  it("is consumed per client IP only, with its pinned rule, before the plugin runs", async () => {
    const { state, rateLimits, keys } = refusing();
    const s = await setUp(oauthHarness({ rateLimits }));
    await authorizeAs(s, "198.51.100.11");
    expect(state.consumed).toContainEqual([
      "oauth-authorize:ip:198.51.100.11",
      { window: 600, max: 30 },
    ]);
    expect(keys().filter((k) => k.startsWith("oauth-authorize:"))).toEqual([
      "oauth-authorize:ip:198.51.100.11",
    ]);
  });

  it("answers 429 past it, with no redirect and no fetch", async () => {
    const { state, rateLimits } = refusing();
    const s = await setUp(oauthHarness({ rateLimits }));
    state.refused = /^oauth-authorize:ip:198\.51\.100\.12$/;
    const response = await authorizeAs(s, "198.51.100.12");
    expect(response.status).toBe(429);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(s.h.fetched).toEqual([]);
  });

  it("keys on the platform's client IP header, never a forwarded one", async () => {
    const { rateLimits, keys } = refusing();
    const s = await setUp(oauthHarness({ rateLimits }));
    await authorizeAs(s, "198.51.100.13", CLIENT_ID, { "x-forwarded-for": "203.0.113.66" });
    expect(keys()).toContain("oauth-authorize:ip:198.51.100.13");
    expect(keys().some((k) => k.includes("203.0.113.66"))).toBe(false);
  });

  it("keys IPv6 clients by their /64", async () => {
    const { rateLimits, keys } = refusing();
    const s = await setUp(oauthHarness({ rateLimits }));
    await authorizeAs(s, "2001:db8:a:b::1");
    await authorizeAs(s, "2001:db8:a:b:ffff::2");
    const ipKeys = keys().filter((k) => k.startsWith("oauth-authorize:ip:"));
    expect(ipKeys).toHaveLength(2);
    expect(ipKeys[1]).toBe(ipKeys[0]);
  });

  it("holds in D1: 30 requests from one IP in ten minutes pass, the 31st waits about ten minutes", async () => {
    const s = await setUp();
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) statuses.push((await authorizeAs(s, "198.51.100.30")).status);
    expect(statuses.every((status) => status !== 429)).toBe(true);
    const refused = await authorizeAs(s, "198.51.100.30");
    expect(refused.status).toBe(429);
    const retryAfter = Number(refused.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(590);
    expect(retryAfter).toBeLessThanOrEqual(600);
    // Another address is not held by it.
    expect((await authorizeAs(s, "198.51.100.31")).status).not.toBe(429);
  });
});

describe("the CIMD fetch's limits", () => {
  it("are consumed for a client not yet stored, per client IP and then per host, with pinned rules", async () => {
    const { state, rateLimits } = refusing();
    const h = oauthHarness({ rateLimits });
    serve(h, "https://fresh.example/c.json");
    const s = await setUp(h);
    expect((await authorizeAs(s, "198.51.100.40", "https://fresh.example/c.json")).status).toBe(
      302,
    );
    const fetchLimits = state.consumed.filter(([key]) => key.startsWith("cimd-fetch:"));
    expect(fetchLimits).toEqual([
      ["cimd-fetch:ip:198.51.100.40", { window: 3600, max: 20 }],
      ["cimd-fetch:host:fresh.example", { window: 3600, max: 60 }],
    ]);
    expect(h.fetched).toHaveLength(1);
  });

  it("key two IPv6 addresses in one /64 alike, and another /64 apart", async () => {
    const { rateLimits, keys } = refusing();
    const h = oauthHarness({ rateLimits });
    const s = await setUp(h);
    for (const [ip, path] of [
      ["2001:db8:1:2::1", "a"],
      ["2001:db8:1:2:ffff::9", "b"],
      ["2001:db8:1:3::1", "c"],
    ] as const) {
      serve(h, `https://v6.example/${path}.json`);
      await authorizeAs(s, ip, `https://v6.example/${path}.json`);
    }
    const ipKeys = keys().filter((k) => k.startsWith("cimd-fetch:ip:"));
    expect(ipKeys).toHaveLength(3);
    expect(ipKeys[0]).toBe(ipKeys[1]);
    expect(ipKeys[2]).not.toBe(ipKeys[0]);
    expect(ipKeys[0]).not.toContain("ffff");
  });

  it("leave a stored client alone: its document is fetched again without them", async () => {
    const stored = "https://stored.example/c.json";
    const first = oauthHarness();
    serve(first, stored);
    const s = await setUp(first);
    await connect(first, s.user, { project: s.t.a1, clientId: stored });
    // Another isolate, with an empty cache: it fetches the document again.
    const { rateLimits, keys } = refusing();
    const cold = oauthHarness({ rateLimits });
    serve(cold, stored);
    const response = await authorizeAs({ ...s, h: cold }, "198.51.100.41", stored);
    expect(response.status).toBe(302);
    expect(cold.fetched.map((f) => f.url)).toEqual([stored]);
    expect(keys().filter((k) => k.startsWith("cimd-fetch:"))).toEqual([]);
  });

  for (const [what, pattern] of [
    ["client IP", /^cimd-fetch:ip:198\.51\.100\.42$/],
    ["client host", /^cimd-fetch:host:refused\.example$/],
  ] as const) {
    it(`refuse a new client past the ${what}'s limit without fetching`, async () => {
      const { state, rateLimits } = refusing();
      const h = oauthHarness({ rateLimits });
      serve(h, "https://refused.example/c.json");
      const s = await setUp(h);
      state.refused = pattern;
      const response = await authorizeAs(s, "198.51.100.42", "https://refused.example/c.json");
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(((await response.json()) as { error: string }).error).toBe("invalid_client");
      expect(h.fetched).toEqual([]);
    });
  }

  it("never consume the host's limit once the client IP's is refused", async () => {
    const { state, rateLimits, keys } = refusing();
    const h = oauthHarness({ rateLimits });
    serve(h, "https://order.example/c.json");
    const s = await setUp(h);
    state.refused = /^cimd-fetch:ip:/;
    await authorizeAs(s, "198.51.100.43", "https://order.example/c.json");
    expect(keys()).toContain("cimd-fetch:ip:198.51.100.43");
    expect(keys().some((k) => k.startsWith("cimd-fetch:host:"))).toBe(false);
  });

  it("are asked before cimd()'s own budget, so refused fetches leave that budget alone", async () => {
    const { state, rateLimits } = refusing();
    const h = oauthHarness({ rateLimits });
    const s = await setUp(h);
    state.refused = /^cimd-fetch:ip:/;
    // More than cimd()'s 30 a minute to one origin, all refused by our limits.
    for (let i = 0; i < 35; i++) {
      const response = await authorizeAs(s, "198.51.100.45", `https://quiet.example/r${i}.json`);
      expect(response.status).toBe(400);
    }
    state.refused = null;
    serve(h, "https://quiet.example/late.json");
    expect((await authorizeAs(s, "198.51.100.46", "https://quiet.example/late.json")).status).toBe(
      302,
    );
    expect(h.fetched.map((f) => f.url)).toEqual(["https://quiet.example/late.json"]);
  });

  it("consume only the client IP's limit for a known client not yet stored", async () => {
    expect(KNOWN_CIMD_CLIENT_IDS.has(CLAUDE_CODE)).toBe(true);
    const { state, rateLimits } = refusing();
    const h = oauthHarness({ rateLimits });
    serve(h, CLAUDE_CODE);
    const s = await setUp(h);
    state.refused = /^cimd-fetch:host:/;
    expect((await authorizeAs(s, "198.51.100.47", CLAUDE_CODE)).status).toBe(302);
    expect(state.consumed.filter(([key]) => key.startsWith("cimd-fetch:"))).toEqual([
      ["cimd-fetch:ip:198.51.100.47", { window: 3600, max: 20 }],
    ]);
  });

  it("refuse a known client not yet stored past the client IP's limit", async () => {
    const { state, rateLimits } = refusing();
    const h = oauthHarness({ rateLimits });
    serve(h, CLAUDE_CODE);
    const s = await setUp(h);
    state.refused = /^cimd-fetch:ip:198\.51\.100\.48$/;
    const response = await authorizeAs(s, "198.51.100.48", CLAUDE_CODE);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("invalid_client");
    expect(h.fetched).toEqual([]);
  });

  it("charge the host's limit for every client_id that is not exactly a known one", async () => {
    const { rateLimits, keys } = refusing();
    const admit = createFetchAdmission({
      db: controlPlane().kysely(),
      rateLimits,
      clientIpHeader: "cf-connecting-ip",
    });
    const headers = new Headers({ "cf-connecting-ip": "198.51.100.49" });
    for (const nearMiss of [
      `${CLAUDE_CODE}/x`,
      `${CLAUDE_CODE}/`,
      `${CLAUDE_CODE}?r=1`,
      `${CLAUDE_CODE}#a`,
      "https://CLAUDE.ai/oauth/claude-code-client-metadata",
      "https://claude.ai./oauth/claude-code-client-metadata",
      "https://claude.ai/oauth/Claude-Code-Client-Metadata",
    ]) {
      const before = keys().length;
      await admit(nearMiss, headers);
      expect(keys().slice(before), nearMiss).toContain("cimd-fetch:host:claude.ai");
    }
  });

  it("hold in D1: one IP fetches 20 new clients' documents an hour, not 21", async () => {
    const h = oauthHarness();
    const ids = Array.from({ length: 21 }, (_, i) => `https://c${i}.per-ip.example/c.json`);
    for (const id of ids) serve(h, id);
    const s = await setUp(h);
    const statuses: number[] = [];
    for (const id of ids) statuses.push((await authorizeAs(s, "198.51.100.44", id)).status);
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(302));
    expect(statuses[20]).toBe(400);
    expect(h.fetched).toHaveLength(20);
  });
});

describe("a shared client's host", () => {
  const REAL = "https://shared.example/claude-code.json";

  it("cannot be locked by random paths: the stored client still authorizes and refreshes", async () => {
    const first = oauthHarness();
    serve(first, REAL);
    const s = await setUp(first);
    const connected = await connect(first, s.user, { project: s.t.a1, clientId: REAL });
    // Four addresses, 20 random paths each, past the host's 60 an hour.
    for (let ip = 0; ip < 4; ip++) {
      const flood = oauthHarness();
      for (let i = 0; i < 20; i++) {
        await authorizeAs(
          { ...s, h: flood },
          `203.0.113.${10 + ip}`,
          `https://shared.example/r${ip}-${i}.json`,
        );
      }
    }
    const cold = oauthHarness();
    serve(cold, REAL);
    serve(cold, "https://shared.example/new.json");
    // The host's limit is spent for clients not yet stored...
    expect(
      (await authorizeAs({ ...s, h: cold }, "198.51.100.50", "https://shared.example/new.json"))
        .status,
    ).toBe(400);
    // ...but not for the stored one, which a cold isolate fetches again.
    expect((await authorizeAs({ ...s, h: cold }, "198.51.100.51", REAL)).status).toBe(302);
    const refreshed = await refresh(cold, connected.tokens.refresh_token!, { client_id: REAL });
    expect(refreshed.status).toBe(200);
  });

  it(
    "spends a host's limit over several windows, and a known client still connects for the first time in each",
    { timeout: 20_000 },
    async () => {
      const s = await setUp(oauthHarness());
      vi.useFakeTimers({ toFake: ["Date"] });
      const start = Date.now();
      // Three windows, each with four addresses sending 20 random paths, past the host's 60.
      for (let window = 0; window < 3; window++) {
        vi.setSystemTime(start + window * 60 * 60 * 1000 + 1000);
        const flood = oauthHarness();
        for (let ip = 0; ip < 4; ip++) {
          for (let i = 0; i < 20; i++) {
            await authorizeAs(
              { ...s, h: flood },
              `203.0.113.${30 + ip}`,
              `https://claude.ai/r${window}-${ip}-${i}`,
            );
          }
        }
        const cold = oauthHarness();
        serve(cold, CLAUDE_CODE);
        serve(cold, "https://claude.ai/late");
        // The host's budget is spent for a random path...
        const late = await authorizeAs(
          { ...s, h: cold },
          "198.51.100.55",
          "https://claude.ai/late",
        );
        expect(late.status).toBe(400);
        expect(((await late.json()) as { error: string }).error).toBe("invalid_client");
        // ...but Claude Code, not stored, connects, and refreshes.
        await db().prepare("DELETE FROM oauth_clients WHERE client_id = ?").bind(CLAUDE_CODE).run();
        const connected = await connect(cold, s.user, { project: s.t.a1, clientId: CLAUDE_CODE });
        const refreshed = await refresh(cold, connected.tokens.refresh_token!, {
          client_id: CLAUDE_CODE,
        });
        expect(refreshed.status).toBe(200);
      }
    },
  );

  it("lets a known client connect elsewhere after one isolate's budget refused it many times", async () => {
    const s = await setUp(oauthHarness());
    // One isolate: 30 random paths in a minute spend cimd()'s budget for claude.ai there...
    const busy = oauthHarness();
    serve(busy, CLAUDE_CODE);
    for (let i = 0; i < 30; i++) {
      await authorizeAs({ ...s, h: busy }, `203.0.113.${40 + (i % 2)}`, `https://claude.ai/b${i}`);
    }
    // ...so Claude Code's first connections there get 429, from many addresses.
    for (let i = 0; i < 60; i++) {
      const refused = await authorizeAs({ ...s, h: busy }, `198.51.100.${100 + i}`, CLAUDE_CODE);
      expect(refused.status).toBe(429);
    }
    // Another isolate still connects it: nothing global was spent.
    const other = oauthHarness();
    serve(other, CLAUDE_CODE);
    const connected = await connect(other, s.user, { project: s.t.a1, clientId: CLAUDE_CODE });
    expect(connected.tokens.access_token).toBeTruthy();
  });

  it("serves the stored client when the admission's own lookup fails during its refetch", async () => {
    const stored = "https://lookup.example/claude-code.json";
    const first = oauthHarness();
    serve(first, stored);
    const s = await setUp(first);
    const connected = await connect(first, s.user, { project: s.t.a1, clientId: stored });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // The admission's lookup of the stored row fails; the plugin's own queries do not.
    const { hook } = failingStatements(/^select "id" from "oauth_clients"/);
    const cold = oauthHarness({ db: controlPlane().kysely(hook) });
    serve(cold, stored);
    expect((await authorizeAs({ ...s, h: cold }, "198.51.100.54", stored)).status).toBe(302);
    expect(cold.fetched).toEqual([]);
    const refreshed = await refresh(cold, connected.tokens.refresh_token!, { client_id: stored });
    expect(refreshed.status).toBe(200);
    expect(errors.mock.calls.map((c) => c.join(" ")).join("\n")).toContain("threw Error");
  });

  it("serves the stored client when its refetch is refused by cimd()'s own budget", async () => {
    const stored = "https://budget.example/claude-code.json";
    const first = oauthHarness();
    serve(first, stored);
    const s = await setUp(first);
    const connected = await connect(first, s.user, { project: s.t.a1, clientId: stored });
    // One isolate: 30 fetches to one origin in a minute spend cimd()'s per-origin budget.
    const cold = oauthHarness();
    serve(cold, stored);
    for (let i = 0; i < 30; i++) {
      await authorizeAs(
        { ...s, h: cold },
        `203.0.113.${20 + (i % 2)}`,
        `https://budget.example/r${i}.json`,
      );
    }
    expect(
      (await authorizeAs({ ...s, h: cold }, "198.51.100.52", "https://budget.example/late.json"))
        .status,
    ).toBe(429);
    expect((await authorizeAs({ ...s, h: cold }, "198.51.100.53", stored)).status).toBe(302);
    const refreshed = await refresh(cold, connected.tokens.refresh_token!, { client_id: stored });
    expect(refreshed.status).toBe(200);
  });
});

describe("the fetch admission", () => {
  const db = () => controlPlane().kysely();

  it("refuses, and logs it, a request without a usable client IP", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rateLimits, keys } = refusing();
    const admit = createFetchAdmission({
      db: db(),
      rateLimits,
      clientIpHeader: "cf-connecting-ip",
    });
    expect(await admit("https://no-ip.example/c.json", undefined)).toBe(false);
    expect(await admit("https://no-ip.example/c.json", new Headers())).toBe(false);
    expect(keys()).toEqual([]);
    expect(errors.mock.calls.map((c) => c.join(" ")).join("\n")).toContain("without a client IP");
  });

  it("refuses when the limits' store fails, logging the error's name only", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = Object.assign(new Error("D1 said row-detail-7731 and more"), {
      name: "D1Failure",
    });
    const rateLimits: RateLimitStore = { consume: () => Promise.reject(failing) };
    const admit = createFetchAdmission({
      db: db(),
      rateLimits,
      clientIpHeader: "cf-connecting-ip",
    });
    const headers = new Headers({ "cf-connecting-ip": "198.51.100.60" });
    expect(await admit("https://store-fails.example/c.json", headers)).toBe(false);
    const logged = errors.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("D1Failure");
    expect(logged).not.toContain("row-detail-7731");
  });

  it("refuses a client_id that is not an https URL, consuming no key", async () => {
    const { rateLimits, keys } = refusing();
    const admit = createFetchAdmission({
      db: db(),
      rateLimits,
      clientIpHeader: "cf-connecting-ip",
    });
    const headers = new Headers({ "cf-connecting-ip": "198.51.100.61" });
    expect(await admit("http://plain.example/c.json", headers)).toBe(false);
    expect(await admit("not a url", headers)).toBe(false);
    expect(keys()).toEqual([]);
  });

  it("does not gate the client's JWKS, which goes through the same transport", async () => {
    const { state, rateLimits, keys } = refusing();
    state.refused = /./;
    const fetched: string[] = [];
    const discovery = cimdDiscovery(
      { ...signInOptions(newHarnessState()), rateLimits },
      {
        control: controlPlane().controlStore(),
        apiAccess: unrestrictedApiAccess,
        network: (async (input: RequestInfo | URL) => {
          fetched.push(String(input));
          return Response.json({ keys: [] });
        }) as typeof fetch,
        ...SINGLE_ORIGIN,
      },
    );
    const response = await discovery.fetchClientMetadataResource!(
      "https://jwks.example/jwks.json",
      {},
    );
    expect(response.status).toBe(200);
    expect(fetched).toEqual(["https://jwks.example/jwks.json"]);
    expect(keys()).toEqual([]);
  });
});

describe("the store", () => {
  it("stops counting a key once it is past its limit", async () => {
    const secret = "a-secret-for-the-store-test-only";
    const store = createRateLimitStore(controlPlane().kysely(), secret);
    const rule = { window: 600, max: 2 };
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push((await store.consume("capped:key", rule)).allowed);
    expect(answers).toEqual([true, true, false, false, false]);
    const row = await db()
      .prepare("SELECT count FROM auth_rate_limits WHERE key_hash = ?")
      .bind(await hmacSha256Hex(secret, "rl:capped:key"))
      .first<{ count: number }>();
    expect(row?.count).toBe(3);
  });
});
