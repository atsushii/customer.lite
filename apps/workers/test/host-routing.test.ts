// SPDX-License-Identifier: AGPL-3.0-only
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedIsolationFixture, type TestProject } from "./fixture";
import { applyGrantEnv, grantFor } from "./grants";
import { addMembership, signInUser, type SessionUser } from "./session";
import { envOverrides } from "./worker";

// Routing by host (ADR 0053): with API_ORIGIN or MCP_ORIGIN apart from
// APP_ORIGIN, each host serves only its own paths, the API's and MCP's hosts
// ignore the session cookie, and no other host is served. No answer, on any
// host, is indexed (ADR 0053's amendment of 2026-12-10).
// The test bindings' APP_ORIGIN is https://api.test, the app's host here.

const APP = "https://api.test";
const API = "https://rest.test";
const MCP = "https://mcp.test";
const SPA_MARKER = "dashboard test stand-in";
const PRM = "/.well-known/oauth-protected-resource/mcp";
const AS_METADATA = "/.well-known/oauth-authorization-server/api/auth";

const SPLIT = { API_ORIGIN: API, MCP_ORIGIN: MCP };
const split = () => Object.assign(envOverrides, SPLIT);

const get = (url: string, headers: Record<string, string> = {}) =>
  SELF.fetch(url, { headers: { accept: "text/html", ...headers } });

/** A JSON-RPC `tools/list` to `/mcp` on `origin`, with `token` as the bearer. */
const toolsList = (origin: string, token?: string) =>
  SELF.fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

/**
 * Requests to paths only the API's host serves, whose answers the split must not
 * change there. Inbound webhooks have no route yet (composition/test/hosts.test.ts covers `/in/*`).
 */
const API_ONLY_REQUESTS: Array<[string, RequestInit]> = [
  ["/provider-events/fake", { method: "POST", body: "{}" }],
  ["/operator/sender-replicas/resync", { method: "POST", body: "{}" }],
];

async function expectNotFound(response: Response, what: string) {
  expect(response.status, what).toBe(404);
  expect(await response.json(), what).toEqual({
    error: { code: "not_found", message: "not found" },
  });
}

describe("every answer", () => {
  // One request per way the fetch handler answers: served or refused, on each kind of host.
  it.each<[string, Record<string, string | undefined>, string, RequestInit?]>([
    ["the dashboard on a single origin", {}, `${APP}/workflows`],
    ["the dashboard on a single origin, any host", {}, "https://elsewhere.test/sign-in"],
    ["the dashboard", SPLIT, `${APP}/sign-in`],
    ["the dashboard's 404", SPLIT, `${APP}/no-such-page`],
    ["the consent page", SPLIT, `${APP}/oauth/consent?client_id=x`],
    ["the unsubscribe page", SPLIT, `${APP}/u/prj_x/msg_x/token`],
    ["sign-in's API", SPLIT, `${APP}/api/auth/get-session`],
    ["the API on the app's host", SPLIT, `${APP}/api/openapi.json`],
    ["the API's host", SPLIT, `${API}/api/openapi.json`],
    ["the API's host's 404", SPLIT, `${API}/`],
    ["MCP's host", SPLIT, `${MCP}/mcp`, { method: "POST", body: "{}" }],
    ["MCP's host's 404", SPLIT, `${MCP}/`],
    ["an unconfigured host's 404", SPLIT, "https://elsewhere.test/"],
    ["a refused origin setting's 500", { API_ORIGIN: "https://rest.test/v1" }, `${APP}/`],
  ])("keeps %s out of search results", async (_label, set, url, init) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(envOverrides, set);
    const response = await SELF.fetch(url, { headers: { accept: "text/html" }, ...init });
    log.mockRestore();
    expect(response.headers.get("x-robots-tag"), url).toBe("noindex");
  });
});

describe("on a single origin", () => {
  it.each([
    ["unset", {}],
    ["equal to APP_ORIGIN", { API_ORIGIN: APP, MCP_ORIGIN: APP }],
  ])("with API_ORIGIN and MCP_ORIGIN %s, serves every path on any host", async (_label, set) => {
    // Someone who may sign in, so sign-in, which serves the metadata, is configured.
    await signInUser("single-origin");
    applyGrantEnv();
    Object.assign(envOverrides, set);
    for (const origin of [APP, "https://elsewhere.test"]) {
      const spa = await get(`${origin}/workflows`);
      expect(await spa.text(), origin).toContain(SPA_MARKER);
      expect((await get(`${origin}/api/openapi.json`)).status, origin).toBe(200);
      expect((await toolsList(origin)).status, origin).toBe(401);
      expect((await get(`${origin}${PRM}`)).status, origin).toBe(200);
      for (const [path, init] of API_ONLY_REQUESTS) {
        expect((await SELF.fetch(`${origin}${path}`, init)).status, path).not.toBe(404);
      }
    }
  });
});

describe("with API_ORIGIN and MCP_ORIGIN apart from APP_ORIGIN", () => {
  let user: SessionUser;
  let p1: TestProject;

  beforeEach(async () => {
    ({ p1 } = await seedIsolationFixture());
    user = await signInUser("host-routing");
    await addMembership(p1.workspaceId, user.userId, "admin");
    applyGrantEnv();
    split();
  });

  describe("the app's host", () => {
    it("serves the dashboard, sign-in, the OAuth server metadata, and /api/* with the session", async () => {
      expect(await (await get(`${APP}/workflows`)).text()).toContain(SPA_MARKER);
      expect((await get(`${APP}/oauth/consent?client_id=x`)).status).toBe(200);
      expect((await get(`${APP}${AS_METADATA}`)).status).toBe(200);
      const session = await get(`${APP}/api/auth/get-session`, {
        cookie: user.cookie,
        "cf-connecting-ip": "192.0.2.10",
      });
      expect(await session.json()).toMatchObject({ user: { id: user.userId } });
      expect((await get(`${APP}/api/workspaces`, { cookie: user.cookie })).status).toBe(200);
    });

    it("answers 404 to /mcp, its metadata, and the paths only the API's host serves", async () => {
      await expectNotFound(await toolsList(APP, p1.apiKey), "/mcp");
      await expectNotFound(await get(`${APP}${PRM}`), PRM);
      for (const [path, init] of API_ONLY_REQUESTS) {
        await expectNotFound(await SELF.fetch(`${APP}${path}`, init), path);
      }
    });
  });

  describe("the API's host", () => {
    it("serves /api/* with a project key", async () => {
      const response = await get(`${API}/api/metrics`, { authorization: `Bearer ${p1.apiKey}` });
      expect(response.status).toBe(200);
      const openapi = await get(`${API}/api/openapi.json`);
      expect(await openapi.json()).toHaveProperty("openapi");
    });

    it("answers inbound webhooks, provider events, and the operator endpoints as one origin does", async () => {
      for (const [path, init] of API_ONLY_REQUESTS) {
        const onApi = await SELF.fetch(`${API}${path}`, init);
        delete envOverrides.API_ORIGIN;
        delete envOverrides.MCP_ORIGIN;
        const unsplit = await SELF.fetch(`${APP}${path}`, init);
        split();
        expect({ path, status: onApi.status }).toEqual({ path, status: unsplit.status });
      }
    });

    it("ignores the session cookie", async () => {
      const response = await get(`${API}/api/workspaces`, { cookie: user.cookie });
      expect(response.status).toBe(401);
    });

    it.each([
      "/",
      "/workflows",
      "/assets/app.css",
      "/api/auth/get-session",
      "/api/auth/sign-in/email-otp",
      "/approvals/prj_x/apl_x",
      "/u/prj_x/msg_x/token",
      "/oauth/consent",
      "/mcp",
      PRM,
      AS_METADATA,
    ])("answers 404 to %s", async (path) => {
      const response = await get(`${API}${path}`, { cookie: user.cookie });
      await expectNotFound(response, path);
    });
  });

  describe("MCP's host", () => {
    it("serves /mcp with a project key", async () => {
      const response = await toolsList(MCP, p1.apiKey);
      expect(response.status).toBe(200);
    });

    it("serves the protected resource's metadata, naming the resource there and the issuer on the app's host", async () => {
      const response = await get(`${MCP}${PRM}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toMatchObject({
        resource: `${MCP}/mcp`,
        authorization_servers: [`${APP}/api/auth`],
      });
    });

    it("ignores the session cookie", async () => {
      const response = await SELF.fetch(`${MCP}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(401);
    });

    it("names its own metadata in the challenge", async () => {
      const response = await toolsList(MCP);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(
        `resource_metadata="${MCP}${PRM}"`,
      );
    });

    it("serves a grant for its /mcp, and refuses one for the app's /mcp", async () => {
      const grant = await grantFor(user, p1, ["read"], MCP);
      split();
      expect((await toolsList(MCP, grant.apiKey)).status).toBe(200);
      // The authorize endpoint refuses the app's resource (invalid_target) instead of asking for consent.
      await expect(grantFor(user, p1, ["read"], APP)).rejects.toThrow(/^authorize answered/);
    });

    it("refuses a grant issued while MCP was on the app's origin", async () => {
      delete envOverrides.API_ORIGIN;
      delete envOverrides.MCP_ORIGIN;
      const before = await grantFor(user, p1, ["read"]);
      expect((await toolsList(APP, before.apiKey)).status).toBe(200);
      split();
      const refused = await toolsList(MCP, before.apiKey);
      expect(refused.status).toBe(401);
      expect(refused.headers.get("www-authenticate")).toContain('error="invalid_token"');
    });

    it.each([
      "/",
      "/workflows",
      "/api/openapi.json",
      "/api/auth/get-session",
      AS_METADATA,
      "/in/x",
    ])("answers 404 to %s", async (path) => {
      const response = await get(`${MCP}${path}`);
      await expectNotFound(response, path);
    });
  });

  it("answers 404 on any other host", async () => {
    for (const path of ["/", "/api/openapi.json", "/mcp", PRM, "/api/auth/get-session"]) {
      const response = await get(`https://elsewhere.test${path}`);
      await expectNotFound(response, path);
    }
  });
});

describe("with only one of them apart", () => {
  beforeEach(applyGrantEnv);

  it("keeps /mcp on the app's host when only API_ORIGIN is apart", async () => {
    envOverrides.API_ORIGIN = API;
    expect((await toolsList(APP)).status).toBe(401);
    await expectNotFound(await toolsList(API), "/mcp on the API's host");
    await expectNotFound(
      await SELF.fetch(`${APP}/provider-events/fake`, { method: "POST" }),
      "/provider-events/fake on the app's host",
    );
  });

  it("keeps the API's paths on the app's host when only MCP_ORIGIN is apart", async () => {
    envOverrides.MCP_ORIGIN = MCP;
    const [path, init] = API_ONLY_REQUESTS[0]!;
    expect((await SELF.fetch(`${APP}${path}`, init)).status).not.toBe(404);
    await expectNotFound(await toolsList(APP), "/mcp on the app's host");
    expect((await toolsList(MCP)).status).toBe(401);
  });

  it("serves the API and MCP on one host of their own", async () => {
    Object.assign(envOverrides, { API_ORIGIN: API, MCP_ORIGIN: API });
    expect((await toolsList(API)).status).toBe(401);
    expect((await get(`${API}/api/openapi.json`)).status).toBe(200);
    await expectNotFound(await get(`${API}/workflows`), "the SPA on the shared host");
  });
});

describe("a refused origin setting", () => {
  it.each([
    [{ API_ORIGIN: "https://rest.test/v1" }, "API_ORIGIN must be an http(s) origin without a path"],
    [{ MCP_ORIGIN: "mcp.test" }, "MCP_ORIGIN is not a URL"],
    // The URL parser lets a quote through in a host; core's origin reader, shared with the
    // tracking origin, does not (#146).
    [{ MCP_ORIGIN: 'https://a"b&c.test' }, "MCP_ORIGIN must be an http(s) origin without a path"],
    [
      { API_ORIGIN: "https://user@rest.test" },
      "API_ORIGIN must be an http(s) origin without a path",
    ],
    [{ MCP_ORIGIN: MCP, APP_ORIGIN: undefined }, "APP_ORIGIN is not set"],
  ])("refuses every request on every host, naming the variable", async (set, problem) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(envOverrides, set);
    for (const url of [`${APP}/workflows`, `${MCP}/mcp`, `${API}/api/openapi.json`]) {
      const response = await get(url);
      expect({ url, status: response.status }).toEqual({ url, status: 500 });
    }
    expect(log.mock.calls).toEqual([0, 1, 2].map(() => [`refusing to serve: ${problem}`]));
    log.mockRestore();
    expect(env.APP_ORIGIN).toBe(APP);
  });
});
