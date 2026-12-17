// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { ORIGIN } from "./harness";
import {
  authorizePath,
  CLIENT_ID,
  clientDocument,
  connect,
  consentQuery,
  consentTo,
  exchange,
  grantOf,
  ISSUER,
  newUser,
  oauthHarness,
  pkce,
  REDIRECT_URI,
  RESOURCE,
  revoke,
  seedTenants,
  send,
} from "./oauth";

// The authorization code flow through the mount (ADR 0051): PKCE S256, the
// resource rules, the code prefix, and the token endpoint's form bodies.

const errorOf = async (response: Response) => {
  const location = response.headers.get("location");
  if (location !== null) return new URL(location, ORIGIN).searchParams.get("error");
  return ((await response.json()) as { error: string }).error;
};

async function setUp() {
  const h = oauthHarness();
  const t = await seedTenants();
  const user = await newUser(h, t);
  return { h, t, user };
}

/** A code from a full consent, not yet exchanged. */
async function codeFor(s: Awaited<ReturnType<typeof setUp>>) {
  const { verifier, challenge } = await pkce();
  const authorized = await send(s.h, authorizePath({ challenge, scope: "read" }), {
    cookie: s.user.cookie,
  });
  const consented = await consentTo(s.h, s.user, consentQuery(authorized), {
    project: s.t.a1,
    scopes: ["read"],
  });
  const callback = new URL(((await consented.json()) as { url: string }).url);
  return { code: callback.searchParams.get("code")!, verifier };
}

describe("an authorization", () => {
  it("issues a cl_oac_ code with iss and state, then cl_oat_ and cl_ort_ tokens for the grant", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    expect(c.code).toMatch(/^cl_oac_[A-Za-z0-9_-]{32,}$/);
    expect(c.tokens.access_token).toMatch(/^cl_oat_[A-Za-z0-9_-]{43}$/);
    expect(c.tokens.refresh_token).toMatch(/^cl_ort_[A-Za-z0-9_-]{43}$/);
    expect(c.tokens.expires_in).toBe(3600);
    expect(c.callback.origin + c.callback.pathname).toBe("http://127.0.0.1:33418/callback");
    expect(c.callback.searchParams.get("iss")).toBe(ISSUER);
    expect(c.callback.searchParams.get("state")).toBe("state-123");
    expect(c.grant).toMatchObject({
      userId: s.user.userId,
      project: { workspaceId: s.t.workspaceA, projectId: s.t.a1 },
      apiScopes: ["read", "write"],
    });
  });

  it("refuses plain PKCE and a missing challenge", async () => {
    const s = await setUp();
    const plain = await send(
      s.h,
      authorizePath({ challenge: "x".repeat(43), method: "plain", scope: "read" }),
      { cookie: s.user.cookie },
    );
    expect(await errorOf(plain)).toBe("invalid_request");
    const path = authorizePath({ challenge: "", scope: "read" }).replace(
      /&code_challenge=[^&]*&code_challenge_method=S256/,
      "",
    );
    expect(await errorOf(await send(s.h, path, { cookie: s.user.cookie }))).toBe("invalid_request");
  });

  it("answers an authorize request without resource with a page on our origin, not a redirect", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const response = await send(s.h, authorizePath({ challenge, scope: "read", resource: null }), {
      cookie: s.user.cookie,
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("refuses another resource with invalid_target", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const response = await send(
      s.h,
      authorizePath({ challenge, scope: "read", resource: "https://elsewhere.example/mcp" }),
      { cookie: s.user.cookie },
    );
    expect(await errorOf(response)).toBe("invalid_target");
  });

  it("takes only the resource on MCP's origin where MCP has one of its own (ADR 0053)", async () => {
    const h = oauthHarness({}, undefined, {
      mcpOrigin: "https://mcp.test",
      ownOrigins: [ORIGIN, "https://mcp.test"],
    });
    // A client of its own: one registered while MCP was on the app's origin keeps that resource.
    const clientId = "https://split.example/client.json";
    h.documents.set(clientId, { ...clientDocument, client_id: clientId });
    const user = await newUser(h, await seedTenants());
    const authorize = async (resource: string) => {
      const { challenge } = await pkce();
      return send(h, authorizePath({ challenge, scope: "read", clientId, resource }), {
        cookie: user.cookie,
      });
    };
    expect(await errorOf(await authorize(RESOURCE))).toBe("invalid_target");
    const onMcp = await authorize("https://mcp.test/mcp");
    expect(new URL(onMcp.headers.get("location")!, ORIGIN).pathname).toBe("/oauth/consent");
  });

  it("answers a code exchange without resource with invalid_target, and the code still works", async () => {
    const s = await setUp();
    const { code, verifier } = await codeFor(s);
    const form = {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
    };
    const missing = await send(s.h, "/api/auth/oauth2/token", { form });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "invalid_target" });
    expect((await exchange(s.h, code, verifier)).status).toBe(200);
  });

  it("answers a code without its cl_oac_ prefix with invalid_grant", async () => {
    const s = await setUp();
    const { code, verifier } = await codeFor(s);
    const bare = await exchange(s.h, code.slice("cl_oac_".length), verifier);
    expect(bare.status).toBe(400);
    expect(await bare.json()).toEqual({ error: "invalid_grant" });
  });

  it("refuses a wrong verifier, and redeems a code once", async () => {
    const s = await setUp();
    const wrong = await codeFor(s);
    const refused = await exchange(s.h, wrong.code, "w".repeat(43));
    expect(await errorOf(refused)).toBe("invalid_grant");
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const replay = await exchange(s.h, c.code, c.verifier);
    expect(await errorOf(replay)).toBe("invalid_grant");
    // RFC 6749 §4.1.2: a replayed code revokes what it issued.
    expect(await grantOf(s.h, c.tokens.access_token)).toBeNull();
  });

  it("accepts form bodies only at the token and revocation endpoints", async () => {
    const s = await setUp();
    const { code, verifier } = await codeFor(s);
    const body = {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      resource: RESOURCE,
    };
    for (const path of ["/api/auth/oauth2/token", "/api/auth/oauth2/revoke"]) {
      const json = await send(s.h, path, { json: body });
      expect(json.status).toBe(400);
      expect(await json.json()).toEqual({ error: "invalid_request" });
    }
    // The JSON attempt consumed nothing: the code still works as a form.
    expect((await exchange(s.h, code, verifier)).status).toBe(200);
  });

  it("answers the token and revocation endpoints and the metadata with CORS *", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const unknown = await revoke(s.h, "cl_oat_unknown");
    const token = await exchange(s.h, c.code, c.verifier);
    for (const response of [unknown, token]) {
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    }
  });

  it("gives no refresh token unless the client asks for offline_access", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1, scope: "read write" });
    expect(c.tokens.refresh_token).toBeUndefined();
    expect(c.tokens.scope).toBe("read write");
  });

  it("puts in the token and the grant only the scopes both the client asked for and the user chose", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, {
      project: s.t.a1,
      scope: "read admin offline_access",
      scopes: ["read"],
    });
    expect(c.tokens.scope.split(" ").sort()).toEqual(["offline_access", "read"]);
    // The grant holds only what was both requested and chosen: /mcp enforces it.
    expect(c.grant.apiScopes).toEqual(["read"]);
  });
});
