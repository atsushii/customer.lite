// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { call, db, ORIGIN, requestCode, signInWithCode, cookieHeader } from "./harness";
import {
  authorizePath,
  clientDocument,
  connect,
  consentQuery,
  consentTo,
  exchange,
  grantOf,
  ISSUER,
  locationOf,
  newUser,
  oauthHarness,
  pkce,
  seedTenants,
  send,
} from "./oauth";
import { controlPlane } from "./control-plane";

// ADR 0051's consent: no code without our consent POST, core's checks before
// any grant, one grant per consent, and only the mount's routes reachable.

async function setUp(role: "admin" | "member" = "admin") {
  const h = oauthHarness();
  const t = await seedTenants();
  const user = await newUser(h, t, role);
  return { h, t, user };
}

const grantCount = async (userId: string) =>
  (await db()
    .prepare("SELECT count(*) AS n FROM mcp_grants WHERE user_id = ?")
    .bind(userId)
    .first<{ n: number }>())!.n;

const codeIn = (response: Response) => {
  const location = response.headers.get("location");
  return location === null ? null : new URL(location, ORIGIN).searchParams.get("code");
};

describe("no code without our consent POST", () => {
  it("asks again for a client the user consented to before", async () => {
    const s = await setUp();
    await connect(s.h, s.user, { project: s.t.a1 });
    const { challenge } = await pkce();
    const again = await send(s.h, authorizePath({ challenge, scope: "read write" }), {
      cookie: s.user.cookie,
    });
    expect(codeIn(again)).toBeNull();
    expect(locationOf(again).pathname).toBe("/oauth/consent");
  });

  it("answers prompt=none with consent_required and iss, even after an earlier consent", async () => {
    const s = await setUp();
    await connect(s.h, s.user, { project: s.t.a1, scope: "read", scopes: ["read"] });
    const { challenge } = await pkce();
    const response = await send(s.h, authorizePath({ challenge, scope: "read", prompt: "none" }), {
      cookie: s.user.cookie,
    });
    const url = locationOf(response);
    expect(url.searchParams.get("code")).toBeNull();
    expect(url.searchParams.get("error")).toBe("consent_required");
    expect(url.searchParams.get("iss")).toBe(ISSUER);
  });

  it("gives a client row with skipConsent set no token: its code's exchange is refused", async () => {
    const s = await setUp();
    const first = await connect(s.h, s.user, { project: s.t.a1 });
    await db()
      .prepare("UPDATE oauth_clients SET skip_consent = ?")
      .bind(controlPlane().bool(true))
      .run();
    const { verifier, challenge } = await pkce();
    const authorized = await send(s.h, authorizePath({ challenge, scope: "read" }), {
      cookie: s.user.cookie,
    });
    const code = codeIn(authorized);
    await db().prepare("UPDATE oauth_clients SET skip_consent = NULL").run();
    expect(code).toMatch(/^cl_oac_/);
    // The code names no grant, so its token would reach nothing; the exchange is refused (ADR 0076).
    const exchanged = await exchange(s.h, code!, verifier);
    expect(exchanged.status).toBe(400);
    expect(await exchanged.json()).toMatchObject({ error: "invalid_grant" });
    expect(await grantOf(s.h, first.tokens.access_token)).not.toBeNull();
  });

  it("sends a signed-out user to the consent page, which signs in and consents to the same request", async () => {
    const s = await setUp();
    const { verifier, challenge } = await pkce();
    const signedOut = await send(s.h, authorizePath({ challenge, scope: "read" }));
    const page = locationOf(signedOut);
    expect(page.origin).toBe(ORIGIN);
    expect(page.pathname).toBe("/oauth/consent");
    expect(page.searchParams.get("code")).toBeNull();
    const signedIn = await signInWithCode(s.h, s.user.email);
    const consented = await consentTo(
      s.h,
      { ...s.user, cookie: cookieHeader(signedIn) },
      page.search.slice(1),
      { project: s.t.a1, scopes: ["read"] },
    );
    expect(consented.status).toBe(200);
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    expect((await exchange(s.h, code, verifier)).status).toBe(200);
  });
});

describe("the consent POST", () => {
  it("writes no grant and issues no code when core refuses it", async () => {
    const s = await setUp("member");
    const { challenge } = await pkce();
    const q = consentQuery(
      await send(s.h, authorizePath({ challenge, scope: "read write send admin" }), {
        cookie: s.user.cookie,
      }),
    );
    const refusals = [
      [{ project: s.t.b1, scopes: ["read"] }, 403, "not_found"],
      [{ project: "prj_unknown", scopes: ["read"] }, 403, "not_found"],
      [{ project: s.t.a1, scopes: ["admin"] }, 403, "scope_not_allowed"],
      [{ project: s.t.a1, scopes: [] }, 400, "invalid_scopes"],
      [{ project: s.t.a1, scopes: ["read", "openid"] }, 400, "invalid_scopes"],
    ] as const;
    for (const [choice, status, error] of refusals) {
      const response = await consentTo(s.h, s.user, q, { ...choice, scopes: [...choice.scopes] });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
    }
    expect(await grantCount(s.user.userId)).toBe(0);
  });

  it("refuses a choice that has no scope in common with the request, writing no grant", async () => {
    const s = await setUp("admin");
    const { challenge } = await pkce();
    const q = consentQuery(
      await send(s.h, authorizePath({ challenge, scope: "admin offline_access" }), {
        cookie: s.user.cookie,
      }),
    );
    const response = await consentTo(s.h, s.user, q, { project: s.t.a1, scopes: ["read"] });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "scope_not_requested" });
    expect(await grantCount(s.user.userId)).toBe(0);
  });

  it("refuses a query that is not the one the authorize endpoint signed", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const q = consentQuery(
      await send(s.h, authorizePath({ challenge, scope: "read" }), { cookie: s.user.cookie }),
    );
    const forged = await consentTo(s.h, s.user, q.replace("scope=read", "scope=admin"), {
      project: s.t.a1,
      scopes: ["read"],
    });
    expect(forged.status).toBe(400);
    expect(await grantCount(s.user.userId)).toBe(0);
  });

  it("refuses a consent POST without our Origin or without a session, writing no grant", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const q = consentQuery(
      await send(s.h, authorizePath({ challenge, scope: "read" }), { cookie: s.user.cookie }),
    );
    const json = { accept: true, oauth_query: q, project_id: s.t.a1, scopes: ["read"] };
    for (const origin of ["https://elsewhere.example", null]) {
      const response = await send(s.h, "/api/auth/oauth2/consent", {
        cookie: s.user.cookie,
        json,
        origin,
      });
      expect(response.status).toBe(403);
    }
    const form = await send(s.h, "/api/auth/oauth2/consent", {
      cookie: s.user.cookie,
      json,
      contentType: "text/plain",
    });
    expect(form.status).toBe(415);
    const anonymous = await send(s.h, "/api/auth/oauth2/consent", { json });
    expect(anonymous.status).toBe(401);
    expect(await grantCount(s.user.userId)).toBe(0);
  });

  it("answers a denial with access_denied and iss, writing no grant", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const q = consentQuery(
      await send(s.h, authorizePath({ challenge, scope: "read" }), { cookie: s.user.cookie }),
    );
    const response = await send(s.h, "/api/auth/oauth2/consent", {
      cookie: s.user.cookie,
      json: { accept: false, oauth_query: q },
    });
    const url = new URL(((await response.json()) as { url: string }).url);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("iss")).toBe(ISSUER);
    expect(url.searchParams.get("code")).toBeNull();
    expect(await grantCount(s.user.userId)).toBe(0);
  });

  // The consent POST answers a URL the dashboard sends the browser to, after the user's choice.
  // It may leave our origin, unlike authorize's answers: a remote client gets its code there. It
  // goes only to the redirect URI the authorize endpoint validated and signed, never another.
  it("sends a remote client's code and denial only to the redirect URI the authorize endpoint signed", async () => {
    const s = await setUp();
    const clientId = "https://other.example/client.json";
    const redirectUri = "https://other.example/cb";
    const registered = "https://other.example/cb2";
    s.h.documents.set(clientId, {
      ...clientDocument,
      client_id: clientId,
      redirect_uris: [redirectUri, registered],
    });
    const answerTo = async (oauthQuery: string, accept: boolean) => {
      const response = await send(s.h, "/api/auth/oauth2/consent", {
        cookie: s.user.cookie,
        json: { accept, oauth_query: oauthQuery, project_id: s.t.a1, scopes: ["read"] },
      });
      return { status: response.status, body: (await response.json()) as Record<string, string> };
    };
    const signed = async () => {
      const { challenge } = await pkce();
      const authorized = await send(
        s.h,
        authorizePath({ challenge, scope: "read", clientId, redirectUri }),
        { cookie: s.user.cookie },
      );
      return consentQuery(authorized);
    };
    const target = (url: string) => {
      const u = new URL(url);
      return `${u.origin}${u.pathname}`;
    };

    const code = await answerTo(await signed(), true);
    expect(target(code.body.url!)).toBe(redirectUri);
    expect(new URL(code.body.url!).searchParams.get("code")).toMatch(/^cl_oac_/);
    const denial = await answerTo(await signed(), false);
    expect(target(denial.body.url!)).toBe(redirectUri);
    expect(new URL(denial.body.url!).searchParams.get("error")).toBe("access_denied");

    // Another redirect URI in the signed query breaks its signature, even one the client also
    // registered: no URL to it, only our origin's restart.
    for (const accept of [true, false]) {
      const q = new URLSearchParams(await signed());
      q.set("redirect_uri", registered);
      const forged = await answerTo(q.toString(), accept);
      expect(forged.status).toBe(400);
      expect(forged.body.url).toBeUndefined();
      expect(new URL(forged.body.restart!).origin).toBe(ORIGIN);
    }
  });

  it("gives each of two concurrent consents of one user and client its own grant", async () => {
    const s = await setUp();
    const [one, two] = await Promise.all([
      connect(s.h, s.user, { project: s.t.a1 }),
      connect(s.h, s.user, { project: s.t.a2 }),
    ]);
    expect(one.grant.project.projectId).toBe(s.t.a1);
    expect(two.grant.project.projectId).toBe(s.t.a2);
    expect(one.grant.grantId).not.toBe(two.grant.grantId);
    const rows = await db()
      .prepare("SELECT id, project_id FROM mcp_grants WHERE user_id = ? ORDER BY project_id")
      .bind(s.user.userId)
      .all<{ id: string; project_id: string }>();
    expect(rows.results.map((r) => [r.id, r.project_id]).sort()).toEqual(
      [
        [one.grant.grantId, s.t.a1],
        [two.grant.grantId, s.t.a2],
      ].sort(),
    );
  });
});

describe("the mount's route table", () => {
  // The plugin runs authorize after any sign-in whose body names a signed `oauth_query`, and a
  // Google sign-in's callback then redirects wherever authorize answers, unchecked by the mount.
  // No sign-in of ours sends one (the consent page signs in, then posts its own consent), so the
  // mount refuses it on every route it forwards.
  it("refuses an oauth_query in the body of every sign-in route it forwards", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const q = locationOf(await send(s.h, authorizePath({ challenge, scope: "read" }))).search.slice(
      1,
    );
    const bodies: Array<[string, Record<string, unknown>]> = [
      ["/api/auth/email-otp/send-verification-otp", { email: s.user.email, type: "sign-in" }],
      [
        "/api/auth/sign-in/email-otp",
        { email: s.user.email, otp: await requestCode(s.h, s.user.email) },
      ],
      ["/api/auth/sign-in/social", { provider: "google", callbackURL: "/" }],
      ["/api/auth/sign-out", {}],
      [
        "/api/auth/bootstrap",
        { token: "cl_boot_placeholder_token_0123456789abcdefghij", email: s.user.email },
      ],
    ];
    for (const [path, body] of bodies) {
      const response = await call(s.h, path, {
        body: { ...body, oauth_query: q },
        cookie: s.user.cookie,
      });
      expect([path, response.status]).toEqual([path, 400]);
      expect(response.headers.get("location")).toBeNull();
      expect(((await response.json()) as { url?: string }).url).toBeUndefined();
    }
  });

  it("answers 404 to every plugin endpoint outside it", async () => {
    const h = oauthHarness();
    const endpoints = [
      "continue",
      "register",
      "create-client",
      "get-client",
      "get-clients",
      "update-client",
      "delete-client",
      "public-client",
      "public-client-prelogin",
      "client",
      "get-consent",
      "get-consents",
      "update-consent",
      "delete-consent",
      "resources",
      "introspect",
      "userinfo",
      "end-session",
    ];
    for (const endpoint of endpoints) {
      for (const method of ["GET", "POST"]) {
        const response = await send(h, `/api/auth/oauth2/${endpoint}`, { method });
        expect(response.status, `${method} ${endpoint}`).toBe(404);
      }
    }
    // The plugin's own consent endpoint by GET, and its routes by the wrong method.
    expect((await send(h, "/api/auth/oauth2/consent")).status).toBe(404);
    expect((await send(h, "/api/auth/oauth2/token")).status).toBe(404);
    expect((await send(h, "/api/auth/oauth2/authorize", { method: "POST" })).status).toBe(404);
  });
});
