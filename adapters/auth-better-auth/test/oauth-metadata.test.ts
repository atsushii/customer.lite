// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { db, harness } from "./harness";
import { authorizePath, oauthHarness, pkce, send } from "./oauth";

// ADR 0051's discovery: the two metadata documents at the locations RFC 8414
// and RFC 9728 derive, and nothing else under /.well-known/.

describe("the metadata documents", () => {
  it("match the snapshot: the authorization server's", async () => {
    const response = await send(oauthHarness(), "/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toMatchInlineSnapshot(`
      {
        "authorization_endpoint": "https://app.test/api/auth/oauth2/authorize",
        "authorization_response_iss_parameter_supported": true,
        "backchannel_logout_session_supported": false,
        "backchannel_logout_supported": false,
        "client_id_metadata_document_supported": true,
        "code_challenge_methods_supported": [
          "S256",
        ],
        "dpop_signing_alg_values_supported": [
          "EdDSA",
          "ES256",
          "ES512",
          "PS256",
          "RS256",
        ],
        "grant_types_supported": [
          "authorization_code",
          "refresh_token",
        ],
        "introspection_endpoint": "https://app.test/api/auth/oauth2/introspect",
        "introspection_endpoint_auth_methods_supported": [
          "client_secret_basic",
          "client_secret_post",
          "private_key_jwt",
        ],
        "introspection_endpoint_auth_signing_alg_values_supported": [
          "RS256",
          "RS384",
          "RS512",
          "PS256",
          "PS384",
          "PS512",
          "ES256",
          "ES384",
          "ES512",
          "EdDSA",
        ],
        "issuer": "https://app.test/api/auth",
        "response_modes_supported": [
          "query",
        ],
        "response_types_supported": [
          "code",
        ],
        "revocation_endpoint": "https://app.test/api/auth/oauth2/revoke",
        "revocation_endpoint_auth_methods_supported": [
          "client_secret_basic",
          "client_secret_post",
          "private_key_jwt",
        ],
        "revocation_endpoint_auth_signing_alg_values_supported": [
          "RS256",
          "RS384",
          "RS512",
          "PS256",
          "PS384",
          "PS512",
          "ES256",
          "ES384",
          "ES512",
          "EdDSA",
        ],
        "scopes_supported": [
          "read",
          "write",
          "send",
          "admin",
          "offline_access",
        ],
        "token_endpoint": "https://app.test/api/auth/oauth2/token",
        "token_endpoint_auth_methods_supported": [
          "none",
          "client_secret_basic",
          "client_secret_post",
          "private_key_jwt",
        ],
        "token_endpoint_auth_signing_alg_values_supported": [
          "RS256",
          "RS384",
          "RS512",
          "PS256",
          "PS384",
          "PS512",
          "ES256",
          "ES384",
          "ES512",
          "EdDSA",
        ],
      }
    `);
  });

  it("match the snapshot: the protected resource's", async () => {
    const response = await send(oauthHarness(), "/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toMatchInlineSnapshot(`
      {
        "authorization_servers": [
          "https://app.test/api/auth",
        ],
        "bearer_methods_supported": [
          "header",
        ],
        "dpop_signing_alg_values_supported": [
          "EdDSA",
          "ES256",
          "ES512",
          "PS256",
          "RS256",
        ],
        "resource": "https://app.test/mcp",
        "scopes_supported": [
          "read",
          "write",
          "send",
          "admin",
        ],
      }
    `);
  });

  it("are served nowhere else, and not by POST", async () => {
    const h = oauthHarness();
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
      "/api/auth/.well-known/oauth-authorization-server",
      "/api/auth/.well-known/openid-configuration",
      "/api/auth/.well-known/oauth-protected-resource",
    ]) {
      expect((await send(h, path)).status, path).toBe(404);
    }
    const post = await send(h, "/.well-known/oauth-protected-resource/mcp", { method: "POST" });
    expect(post.status).toBe(404);
  });
});

describe("with MCP on an origin of its own (ADR 0053)", () => {
  it("names the resource on MCP's origin and the authorization server on the app's", async () => {
    const h = oauthHarness({}, undefined, {
      mcpOrigin: "https://mcp.test",
      ownOrigins: ["https://app.test", "https://mcp.test"],
    });
    const response = await send(h, "/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      resource: "https://mcp.test/mcp",
      authorization_servers: ["https://app.test/api/auth"],
    });
    const server = await send(h, "/.well-known/oauth-authorization-server/api/auth");
    expect(await server.json()).toMatchObject({ issuer: "https://app.test/api/auth" });
  });
});

describe("with MCP OAuth off", () => {
  it("answers 404 to the metadata documents and the OAuth routes, and has no grant verifier", async () => {
    const h = harness();
    expect(h.signIn.grantVerifier).toBeNull();
    const { challenge } = await pkce();
    for (const [path, method] of [
      ["/.well-known/oauth-authorization-server/api/auth", "GET"],
      ["/.well-known/oauth-protected-resource/mcp", "GET"],
      [authorizePath({ challenge, scope: "read" }), "GET"],
      ["/api/auth/oauth2/token", "POST"],
      ["/api/auth/oauth2/revoke", "POST"],
      ["/api/auth/oauth2/consent", "POST"],
    ] as const) {
      const response = await send(h, path, {
        method,
        ...(method === "POST" ? { form: { token: "x" } } : {}),
      });
      expect(response.status, path).toBe(404);
    }
  });
});

describe("initialization", () => {
  // On Workers a request awaiting I/O an earlier, finished request began hangs
  // (ADR 0051's spike), so the request that creates the instance finishes it.
  it("is finished before any answer, a 404 or an unlisted path's included", async () => {
    for (const [method, path] of [
      ["GET", "/api/auth/unknown"],
      ["GET", "/.well-known/oauth-protected-resource/mcp"],
      ["POST", "/api/auth/oauth2/consent"],
    ] as const) {
      await db().prepare("DELETE FROM oauth_resources").run();
      const answer = await send(oauthHarness(), path, {
        method,
        origin: "https://elsewhere.example",
      });
      expect(answer.status, path).toBeGreaterThanOrEqual(200);
      const row = await db()
        .prepare("SELECT count(*) AS n FROM oauth_resources")
        .first<{ n: number }>();
      expect(row!.n, path).toBe(1);
    }
  });
});
