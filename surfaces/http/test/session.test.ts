// SPDX-License-Identifier: AGPL-3.0-only
import {
  hashApiKey,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
  type ActionDeps,
  type SessionVerifier,
  StoreBusyError,
  unrestrictedApiAccess,
} from "@customer-lite/core";
import { probeApiAction, probeSessionAction } from "@customer-lite/core/testing";
import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "../src/index";

// Session authentication of `api` actions on REST (ADR 0040, ADR 0041): the
// cookie, the CSRF rule for writes, and the workspace and project headers.

const APP_ORIGIN = "https://app.test";
const VALID = "__Host-cl_session=valid";
const sessions: SessionVerifier = {
  verify: async (cookie) =>
    cookie === VALID ? { userId: "usr_ann", signInMethod: "email_code" as const } : null,
};
const KEY = "cl_sk_0123456789abcdefghij";
const projects = new Map([
  ["prj_a", { workspaceId: "wsp_a", projectId: "prj_a" }],
  ["prj_b", { workspaceId: "wsp_b", projectId: "prj_b" }],
]);
const deps = {
  controlStore: {
    findApiKey: async (hash: string) =>
      hash === hashApiKey(KEY)
        ? { keyId: "key_b", project: projects.get("prj_b")!, lastUsedAt: null }
        : null,
    recordApiKeyUse: async () => {},
    findMembershipRole: async (workspaceId: string, userId: string) =>
      workspaceId === "wsp_a" && userId === "usr_ann" ? "member" : null,
    findProjectRole: async (projectId: string, userId: string) => {
      const project = projects.get(projectId);
      return project?.workspaceId === "wsp_a" && userId === "usr_ann"
        ? { project, role: "member" }
        : null;
    },
  },
  clock: { now: () => 1 },
  apiAccess: unrestrictedApiAccess,
} as unknown as ActionDeps;

function app(method: "GET" | "POST", target: "actor" | "workspace" = "actor") {
  const probe = probeSessionAction(
    target === "actor" ? { target } : { target, role: "member" },
    method,
  );
  const http = createHttpApp(deps, {
    actions: [probe.action],
    session: { sessions, appOrigin: APP_ORIGIN },
  });
  const call = async (headers: Record<string, string>, body?: string) => {
    const response = await http.request("/api/session-probes", { method, headers, body });
    return {
      status: response.status,
      code: ((await response.json()) as { error?: { code?: string } }).error?.code,
    };
  };
  return { call, scopes: probe.scopes };
}

const sameOriginJson = { cookie: VALID, origin: APP_ORIGIN, "content-type": "application/json" };

describe("a session on REST", () => {
  it("runs a session-only action for the signed-in user", async () => {
    const { call, scopes } = app("GET");
    expect(await call({ cookie: VALID })).toEqual({ status: 200, code: undefined });
    expect(scopes).toEqual([{ userId: "usr_ann" }]);
  });

  it("answers unauthorized without a valid session", async () => {
    const { call, scopes } = app("GET");
    expect(await call({ cookie: "__Host-cl_session=forged" })).toMatchObject({ status: 401 });
    expect(await call({})).toMatchObject({ status: 401 });
    expect(scopes).toEqual([]);
  });

  it("never falls back to the session when an Authorization header is sent", async () => {
    const { call, scopes } = app("GET");
    const withBadKey = { cookie: VALID, authorization: "Bearer cl_sk_not-a-real-key-000000" };
    expect(await call(withBadKey)).toMatchObject({ status: 401 });
    expect(scopes).toEqual([]);
  });

  it("never falls back to the session when the Authorization header is empty", async () => {
    const { call, scopes } = app("GET");
    expect(await call({ cookie: VALID, authorization: "" })).toMatchObject({ status: 401 });
    expect(scopes).toEqual([]);
  });

  it("challenges a refused request with Bearer, without resource metadata, and error only for a bad token", async () => {
    const probe = probeSessionAction({ target: "actor" }, "GET");
    const http = createHttpApp(deps, {
      actions: [probe.action],
      session: { sessions, appOrigin: APP_ORIGIN },
    });
    const challenge = async (headers: Record<string, string>) => {
      const response = await http.request("/api/session-probes", { headers });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: { code: "unauthorized", message: "missing or invalid API key or session" },
      });
      return response.headers.get("www-authenticate");
    };
    expect(await challenge({})).toBe('Bearer realm="customer-lite"');
    expect(await challenge({ cookie: "__Host-cl_session=forged" })).toBe(
      'Bearer realm="customer-lite"',
    );
    expect(await challenge({ authorization: "Bearer cl_sk_unknownunknownunknown" })).toBe(
      'Bearer realm="customer-lite", error="invalid_token"',
    );
    expect(await challenge({ authorization: "bearer cl_sk_unknownunknownunknown" })).toBe(
      'Bearer realm="customer-lite", error="invalid_token"',
    );
    // Another scheme, or an empty header, presents no bearer token, and never falls back to the cookie.
    for (const authorization of ["Basic abc", "Bearerx abc", ""]) {
      expect(await challenge({ authorization, cookie: VALID })).toBe(
        'Bearer realm="customer-lite"',
      );
    }
  });

  it("sends no challenge on a request it accepts, or on one the CSRF rule refuses", async () => {
    const read = probeSessionAction({ target: "actor" }, "GET");
    const write = probeSessionAction({ target: "actor" }, "POST");
    const http = createHttpApp(deps, {
      actions: [read.action, write.action],
      session: { sessions, appOrigin: APP_ORIGIN },
    });
    const ok = await http.request("/api/session-probes", { headers: { cookie: VALID } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("www-authenticate")).toBeNull();
    const csrf = await http.request("/api/session-probes", {
      method: "POST",
      headers: { cookie: VALID, origin: "https://evil.test", "content-type": "application/json" },
      body: "{}",
    });
    expect(csrf.status).toBe(403);
    expect(csrf.headers.get("www-authenticate")).toBeNull();
  });

  it("answers rate_limited, with Retry-After when known, when the session read is rate limited", async () => {
    const probe = probeSessionAction({ target: "actor" }, "GET");
    const limited = (retryAfterSeconds: number | null) =>
      createHttpApp(deps, {
        actions: [probe.action],
        session: {
          sessions: { verify: async () => ({ rateLimited: { retryAfterSeconds } }) },
          appOrigin: APP_ORIGIN,
        },
      }).request("/api/session-probes", { headers: { cookie: VALID } });
    const response = await limited(42);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.json()).toEqual({
      error: {
        code: "rate_limited",
        message: "too many requests to read the session; try again later",
      },
    });
    // No header without a wait that is a whole number of seconds.
    for (const wait of [null, 0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      const response = await limited(wait);
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBeNull();
    }
    expect(probe.scopes).toEqual([]);
  });

  it("answers temporarily_unavailable with 503 and Retry-After when the session read finds a busy store", async () => {
    const probe = probeSessionAction({ target: "actor" }, "GET");
    const http = createHttpApp(deps, {
      actions: [probe.action],
      session: {
        sessions: { verify: () => Promise.reject(new StoreBusyError()) },
        appOrigin: APP_ORIGIN,
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await http.request("/api/session-probes", { headers: { cookie: VALID } });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual({
      error: { code: "temporarily_unavailable", message: "the service is busy; try again shortly" },
    });
    expect(probe.scopes).toEqual([]);
    errors.mockRestore();
  });

  it("answers 500 without its message when the session read fails", async () => {
    const probe = probeSessionAction({ target: "actor" }, "GET");
    const http = createHttpApp(deps, {
      actions: [probe.action],
      session: {
        sessions: {
          verify: async () => {
            throw new Error("the session store failed for ann@example.com");
          },
        },
        appOrigin: APP_ORIGIN,
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await http.request("/api/session-probes", { headers: { cookie: VALID } });
    expect(response.status).toBe(500);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "internal error" },
    });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(probe.scopes).toEqual([]);
    errors.mockRestore();
  });

  it("is not accepted where sessions are not wired", async () => {
    const probe = probeSessionAction({ target: "actor" }, "GET");
    const http = createHttpApp(deps, { actions: [probe.action] });
    const response = await http.request("/api/session-probes", { headers: { cookie: VALID } });
    expect(response.status).toBe(401);
    expect(probe.scopes).toEqual([]);
  });

  it("selects the workspace with the header, among the user's memberships only", async () => {
    const { call, scopes } = app("GET", "workspace");
    expect(await call({ cookie: VALID, [WORKSPACE_HEADER]: "wsp_a" })).toMatchObject({
      status: 200,
    });
    expect(await call({ cookie: VALID, [WORKSPACE_HEADER]: "wsp_b" })).toEqual({
      status: 404,
      code: "not_found",
    });
    expect(await call({ cookie: VALID })).toEqual({ status: 400, code: "validation_error" });
    expect(scopes).toEqual([{ workspaceId: "wsp_a", userId: "usr_ann" }]);
  });

  it("selects the project of an action open to any caller with the header, among the user's memberships only", async () => {
    const probe = probeApiAction({ principal: "any", scope: "read" });
    const http = createHttpApp(deps, {
      actions: [probe.action],
      session: { sessions, appOrigin: APP_ORIGIN },
    });
    const call = async (headers: Record<string, string>) => {
      const response = await http.request("/api/probes", {
        method: "POST",
        headers: { "content-type": "application/json", origin: APP_ORIGIN, ...headers },
        body: JSON.stringify({ n: 1 }),
      });
      return response.status;
    };
    expect(await call({ cookie: VALID, [PROJECT_HEADER]: "prj_a" })).toBe(200);
    expect(await call({ cookie: VALID, [PROJECT_HEADER]: "prj_b" })).toBe(404);
    expect(await call({ cookie: VALID, [WORKSPACE_HEADER]: "wsp_a" })).toBe(400);
    // A key acts on its own project, whatever the header names.
    expect(await call({ authorization: `Bearer ${KEY}`, [PROJECT_HEADER]: "prj_a" })).toBe(200);
    expect(probe.scopes).toEqual([
      { workspaceId: "wsp_a", projectId: "prj_a" },
      { workspaceId: "wsp_b", projectId: "prj_b" },
    ]);
  });
});

describe("the CSRF rule for a session's writes (ADR 0040)", () => {
  it("accepts a same-origin JSON write", async () => {
    const { call, scopes } = app("POST");
    expect(await call(sameOriginJson, "{}")).toMatchObject({ status: 200 });
    expect(scopes).toHaveLength(1);
  });

  it("refuses a foreign or missing Origin with 403", async () => {
    const { call, scopes } = app("POST");
    const foreign = { ...sameOriginJson, origin: "https://evil.test" };
    const { origin: _origin, ...missing } = sameOriginJson;
    expect(await call(foreign, "{}")).toEqual({ status: 403, code: "forbidden" });
    expect(await call(missing, "{}")).toEqual({ status: 403, code: "forbidden" });
    expect(scopes).toEqual([]);
  });

  it("verifies the session before the CSRF rule: a forged cookie from a foreign Origin gets 401", async () => {
    const { call, scopes } = app("POST");
    const forged = {
      ...sameOriginJson,
      cookie: "__Host-cl_session=forged",
      origin: "https://evil.test",
    };
    expect(await call(forged, "{}")).toEqual({ status: 401, code: "unauthorized" });
    expect(scopes).toEqual([]);
  });

  it("refuses a form or text body with 415", async () => {
    const { call, scopes } = app("POST");
    for (const type of ["application/x-www-form-urlencoded", "text/plain", "multipart/form-data"]) {
      expect(await call({ ...sameOriginJson, "content-type": type }, "a=1")).toEqual({
        status: 415,
        code: "unsupported_media_type",
      });
    }
    const { "content-type": _type, ...untyped } = sameOriginJson;
    expect(await call(untyped, "{}")).toMatchObject({ status: 415 });
    expect(scopes).toEqual([]);
  });
});
