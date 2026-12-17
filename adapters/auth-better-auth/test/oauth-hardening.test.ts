// SPDX-License-Identifier: AGPL-3.0-only
import { isGrantRowLive } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthorizationServerStore } from "../src/authorization-server-store";
import type { RateLimitStore } from "../src/rate-limits";
import { db } from "./harness";
import {
  authorizePath,
  CLIENT_ID,
  clientDocument,
  connect,
  consentQuery,
  consentTo,
  exchange,
  grantOf,
  newUser,
  oauthHarness,
  pkce,
  refresh,
  REDIRECT_URI,
  RESOURCE,
  revoke,
  seedTenants,
  send,
  sha256Base64Url,
} from "./oauth";
import { controlPlane, type StatementHook, type TestStatement } from "./control-plane";

// The review round of ADR 0051 S1: cimd revalidation, the resource, consent
// limits and its refusals, revocation, re-signing, and the daily cron.

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setUp(h = oauthHarness()) {
  const t = await seedTenants();
  const user = await newUser(h, t, "admin");
  return { h, t, user };
}

const grantsOf = async (userId: string) =>
  (
    await db()
      .prepare("SELECT id, revoked_at, api_scopes FROM mcp_grants WHERE user_id = ?")
      .bind(userId)
      .all<{ id: string; revoked_at: number | null; api_scopes: string }>()
  ).results;

/** Moves the clock `ms` ahead for everything that reads Date.now. */
function later(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
}

/** Copies grant `grantId` and its token rows `n` times: the copies' ids are `${prefix}${i}`. */
async function copyGrant(grantId: string, prefix: string, n: number, grantRow = true) {
  const statements: TestStatement[] = [];
  for (let i = 0; i < n; i++) {
    const id = `${prefix}${i}`;
    if (grantRow) {
      statements.push(
        db()
          .prepare(
            `INSERT INTO mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,
               created_at, expires_at, revoked_at)
             SELECT ?, user_id, client_id, workspace_id, project_id, api_scopes, created_at,
               expires_at, revoked_at FROM mcp_grants WHERE id = ?`,
          )
          .bind(id, grantId),
      );
    }
    statements.push(
      db()
        .prepare(
          `INSERT INTO oauth_refresh_tokens (id, token, client_id, user_id, reference_id, expires_at,
             created_at, scopes)
           SELECT ?, ?, client_id, user_id, ?, expires_at, created_at, scopes
           FROM oauth_refresh_tokens WHERE reference_id = ? LIMIT 1`,
        )
        .bind(`rt_${id}`, `rt_${id}`, id, grantId),
      db()
        .prepare(
          `INSERT INTO oauth_access_tokens (id, token, client_id, user_id, reference_id, expires_at,
             created_at, scopes)
           SELECT ?, ?, client_id, user_id, ?, expires_at, created_at, scopes
           FROM oauth_access_tokens WHERE reference_id = ? LIMIT 1`,
        )
        .bind(`at_${id}`, `at_${id}`, id, grantId),
    );
  }
  await db().batch(statements);
}

/** How many token rows, of both kinds, name a reference starting with `prefix`. */
async function tokenRowsOf(prefix: string) {
  let n = 0;
  for (const table of ["oauth_access_tokens", "oauth_refresh_tokens"]) {
    const row = await db()
      .prepare(`SELECT count(*) AS n FROM ${table} WHERE reference_id LIKE ?`)
      .bind(`${prefix}%`)
      .first<{ n: number }>();
    n += row!.n;
  }
  return n;
}

/** A hook for the control plane's database, counting the statements run on it. */
function counted() {
  const count = { statements: 0 };
  const hook: StatementHook = () => void count.statements++;
  return { hook, count };
}

async function authorized(
  s: Awaited<ReturnType<typeof setUp>>,
  scope = "read write offline_access",
) {
  const { verifier, challenge } = await pkce();
  const response = await send(s.h, authorizePath({ challenge, scope }), { cookie: s.user.cookie });
  return { verifier, query: consentQuery(response) };
}

describe("the client's metadata document", () => {
  it("is revalidated with its ETag, and a 304 keeps the client authorizing", async () => {
    const answers: number[] = [];
    const h = oauthHarness();
    h.documents.set(CLIENT_ID, (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const conditional = new Headers(init?.headers).get("if-none-match") === '"v1"';
      answers.push(conditional ? 304 : 200);
      return conditional
        ? new Response(null, { status: 304, headers: { etag: '"v1"' } })
        : Response.json(clientDocument, {
            headers: { etag: '"v1"', "cache-control": "max-age=60" },
          });
    }) as typeof fetch);
    const s = await setUp(h);
    await authorized(s);
    later(2 * 60 * 60 * 1000);
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    expect(answers).toEqual([200, 304]);
    expect(c.grant.project.projectId).toBe(s.t.a1);
  });
});

describe("the resource", () => {
  it("must be named exactly once, at authorize and at the token endpoint", async () => {
    const s = await setUp();
    const { challenge } = await pkce();
    const twice = `${authorizePath({ challenge, scope: "read" })}&resource=${encodeURIComponent("https://elsewhere.example/mcp")}`;
    const response = await send(s.h, twice, { cookie: s.user.cookie });
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();

    const { verifier, query } = await authorized(s);
    const consented = await consentTo(s.h, s.user, query, { project: s.t.a1, scopes: ["read"] });
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
    });
    form.append("resource", RESOURCE);
    form.append("resource", "https://elsewhere.example/mcp");
    const token = await s.h.signIn.fetch(
      new Request("https://app.test/api/auth/oauth2/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "203.0.113.9",
        },
        body: form.toString(),
      }),
    );
    expect(token.status).toBe(400);
    expect(await token.json()).toMatchObject({ error: "invalid_target" });
    // Our resource named twice is refused too: exactly one value, not "includes ours".
    const { verifier: v2, query: q2 } = await authorized(s);
    const again = await consentTo(s.h, s.user, q2, { project: s.t.a1, scopes: ["read"] });
    const code2 = new URL(((await again.json()) as { url: string }).url).searchParams.get("code")!;
    const twiceOurs = new URLSearchParams({
      grant_type: "authorization_code",
      code: code2,
      code_verifier: v2,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
    });
    twiceOurs.append("resource", RESOURCE);
    twiceOurs.append("resource", RESOURCE);
    const doubled = await s.h.signIn.fetch(
      new Request("https://app.test/api/auth/oauth2/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "203.0.113.9",
        },
        body: twiceOurs.toString(),
      }),
    );
    expect(doubled.status).toBe(400);
    expect(await doubled.json()).toMatchObject({ error: "invalid_target" });
  });
});

describe("a refresh's resource", () => {
  it("may be left out, but never names another resource or two", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    for (const resources of [
      [RESOURCE, "https://elsewhere.example/mcp"],
      ["https://elsewhere.example/mcp"],
      [RESOURCE, RESOURCE],
    ]) {
      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: c.tokens.refresh_token!,
        client_id: CLIENT_ID,
      });
      for (const r of resources) form.append("resource", r);
      const response = await s.h.signIn.fetch(
        new Request("https://app.test/api/auth/oauth2/token", {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "cf-connecting-ip": "203.0.113.10",
          },
          body: form.toString(),
        }),
      );
      expect([resources, response.status]).toEqual([resources, 400]);
      expect(await response.json()).toMatchObject({ error: "invalid_target" });
    }
    // None of them was a use: the token still refreshes.
    expect((await refresh(s.h, c.tokens.refresh_token!)).status).toBe(200);
  });
});

describe("PKCE", () => {
  it("refuses a code exchanged without its verifier, or with another", async () => {
    const s = await setUp();
    const { query } = await authorized(s);
    const consented = await consentTo(s.h, s.user, query, { project: s.t.a1, scopes: ["read"] });
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    const without = await send(s.h, "/api/auth/oauth2/token", {
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        resource: RESOURCE,
      },
    });
    expect(without.status).toBe(400);
    const other = await exchange(s.h, code, (await pkce()).verifier);
    expect(other.status).toBe(400);
  });
});

describe("the consent POST", () => {
  it("stores only scopes the client requested: a choice beyond them is refused, writing no grant", async () => {
    const s = await setUp();
    const { query } = await authorized(s, "read offline_access");
    const response = await consentTo(s.h, s.user, query, {
      project: s.t.a1,
      scopes: ["read", "write"],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "scope_not_requested" });
    expect(await grantsOf(s.user.userId)).toEqual([]);
    const c = await connect(s.h, s.user, {
      project: s.t.a1,
      scope: "read offline_access",
      scopes: ["read"],
    });
    expect(c.grant.apiScopes).toEqual(["read"]);
  });

  it("is limited per user and per client IP before any grant is written", async () => {
    let refused: RegExp | null = null;
    const consumed: string[] = [];
    const rateLimits: RateLimitStore = {
      async consume(key) {
        consumed.push(key);
        return refused?.test(key)
          ? { allowed: false, retryAfter: 30 }
          : { allowed: true, retryAfter: null };
      },
    };
    const s = await setUp(oauthHarness({ rateLimits }));
    for (const pattern of [/^oauth-consent:user:/, /^oauth-consent:ip:198\.51\.100\.7$/]) {
      refused = pattern;
      const { query } = await authorized(s);
      const response = await send(s.h, "/api/auth/oauth2/consent", {
        cookie: s.user.cookie,
        ip: "198.51.100.7",
        json: { accept: true, oauth_query: query, project_id: s.t.a1, scopes: ["read"] },
      });
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: "rate_limited" });
      expect(response.headers.get("retry-after")).toBe("30");
    }
    expect(consumed).toContain(`oauth-consent:user:${s.user.userId}`);
    expect(consumed).toContain("oauth-consent:ip:198.51.100.7");
    expect(await grantsOf(s.user.userId)).toEqual([]);
  });

  it("ends the grant it wrote when the plugin answers without a code", async () => {
    const s = await setUp();
    const { query } = await authorized(s);
    await db().prepare("DELETE FROM oauth_clients WHERE client_id = ?").bind(CLIENT_ID).run();
    const response = await consentTo(s.h, s.user, query, { project: s.t.a1, scopes: ["read"] });
    const url = response.ok ? ((await response.clone().json()) as { url?: string }).url : undefined;
    expect(url === undefined || !new URL(url).searchParams.has("code")).toBe(true);
    const grants = await grantsOf(s.user.userId);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.revoked_at).not.toBeNull();
  });

  it("reports the plugin's own error when ending the grant fails too", async () => {
    const store = controlPlane().controlStore();
    const failing = Object.assign(new Error("end failed"), { name: "EndGrantFailure" });
    const s = await setUp(oauthHarness({}, { ...store, endGrant: () => Promise.reject(failing) }));
    const { query } = await authorized(s);
    await db().prepare("DELETE FROM oauth_clients WHERE client_id = ?").bind(CLIENT_ID).run();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await consentTo(s.h, s.user, query, { project: s.t.a1, scopes: ["read"] });
    expect(response.status).toBe(500);
    const logged = errors.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
    expect(logged).toContain("threw");
    expect(logged).toContain("ending an uncoded grant failed");
    expect(logged).not.toContain("EndGrantFailure");
    expect(logged).not.toContain("end failed");
  });

  it("answers an ended signature with request_expired and the request to sign again, writing no grant", async () => {
    const s = await setUp();
    const { query } = await authorized(s);
    later(61_000);
    for (const accept of [true, false]) {
      const response = await send(s.h, "/api/auth/oauth2/consent", {
        cookie: s.user.cookie,
        json: accept
          ? { accept, oauth_query: query, project_id: s.t.a1, scopes: ["read"] }
          : { accept, oauth_query: query },
      });
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string; restart: string };
      expect(body.error).toBe("request_expired");
      const restart = new URL(body.restart);
      expect(restart.origin + restart.pathname).toBe("https://app.test/api/auth/oauth2/authorize");
      for (const name of ["sig", "exp", "ba_iat", "ba_pl", "ba_param"]) {
        expect(restart.searchParams.has(name)).toBe(false);
      }
      expect(restart.searchParams.get("client_id")).toBe(CLIENT_ID);
      expect(restart.searchParams.get("code_challenge")).toBe(
        new URLSearchParams(query).get("code_challenge"),
      );
    }
    expect(await grantsOf(s.user.userId)).toEqual([]);
  });

  it("checks a denial's session and signature before the plugin hears it", async () => {
    const s = await setUp();
    const { query } = await authorized(s);
    const anonymous = await send(s.h, "/api/auth/oauth2/consent", {
      json: { accept: false, oauth_query: query },
    });
    expect(anonymous.status).toBe(401);
    // Ours, not the plugin's: the mount refused it before forwarding.
    expect(await anonymous.json()).toEqual({ error: "login_required" });
    const forged = await send(s.h, "/api/auth/oauth2/consent", {
      cookie: s.user.cookie,
      json: { accept: false, oauth_query: query.replace("state-123", "state-999") },
    });
    expect(forged.status).toBe(400);
    expect(((await forged.json()) as { error: string }).error).toBe("request_expired");
  });
});

describe("revocation", () => {
  it("answers a revoked refresh token invalid_grant, leaving the user's other grant", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const b = await connect(s.h, s.user, { project: s.t.a2 });
    expect((await revoke(s.h, a.tokens.refresh_token!)).status).toBe(200);
    const refused = await refresh(s.h, a.tokens.refresh_token!);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
    expect(await grantOf(s.h, a.tokens.access_token)).toBeNull();
    expect(await tokenRowsOf(a.grant.grantId)).toBe(0);
    expect((await refresh(s.h, b.tokens.refresh_token!)).status).toBe(200);
  });

  it("of an access token leaves its refresh token refreshing", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    expect((await revoke(s.h, a.tokens.access_token)).status).toBe(200);
    expect(await grantOf(s.h, a.tokens.access_token)).toBeNull();
    expect((await refresh(s.h, a.tokens.refresh_token!)).status).toBe(200);
  });

  it("of a refresh token rotated already ends its grant: the newer tokens are refused", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const next = (await (await refresh(s.h, a.tokens.refresh_token!)).json()) as {
      access_token: string;
      refresh_token: string;
    };
    // The client revokes the token it held when a rotation raced it.
    expect((await revoke(s.h, a.tokens.refresh_token!)).status).toBe(200);
    expect(await grantOf(s.h, next.access_token)).toBeNull();
    const refused = await refresh(s.h, next.refresh_token);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
    const [grant] = await grantsOf(s.user.userId);
    expect(grant!.revoked_at).not.toBeNull();
  });

  it("of the newest refresh token ends the access tokens issued earlier in the chain", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const next = (await (await refresh(s.h, a.tokens.refresh_token!)).json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(await grantOf(s.h, a.tokens.access_token)).not.toBeNull();
    expect((await revoke(s.h, next.refresh_token)).status).toBe(200);
    expect(await grantOf(s.h, a.tokens.access_token)).toBeNull();
    expect(await grantOf(s.h, next.access_token)).toBeNull();
  });

  it("of one token twice at once leaves the user's other grant through the same client", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const b = await connect(s.h, s.user, { project: s.t.a2 });
    const answers = await Promise.all([
      revoke(s.h, a.tokens.refresh_token!),
      revoke(s.h, a.tokens.refresh_token!),
    ]);
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect((await grantOf(s.h, b.tokens.access_token))?.grantId).toBe(b.grant.grantId);
    expect((await refresh(s.h, b.tokens.refresh_token!)).status).toBe(200);
  });

  it("still ends every chain of the user and client when a rotated token is reused after the window", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const b = await connect(s.h, s.user, { project: s.t.a2 });
    expect((await refresh(s.h, a.tokens.refresh_token!)).status).toBe(200);
    later(60_000);
    const reused = await refresh(s.h, a.tokens.refresh_token!);
    expect(reused.status).toBe(400);
    expect(await grantOf(s.h, b.tokens.access_token)).toBeNull();
    expect((await refresh(s.h, b.tokens.refresh_token!)).status).toBe(400);
    // Neither grant has a live token any more, so grants.list leaves both out once the
    // code-exchange window after their consent has passed (ADR 0051).
    const ids = [a.grant.grantId, b.grant.grantId];
    expect(
      await createAuthorizationServerStore(controlPlane().kysely()).grantsWithLiveTokens(
        ids,
        Date.now(),
      ),
    ).toEqual(new Set());
  });
});

describe("the daily cron", () => {
  it("deletes the tokens of a grant at its expiry, by core's isGrantRowLive", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    await db()
      .prepare("UPDATE mcp_grants SET expires_at = ? WHERE id = ?")
      .bind(now, c.grant.grantId)
      .run();
    // Core's rule: live while expires_at > now, so a grant expiring now is ended.
    expect(
      isGrantRowLive(
        {
          id: c.grant.grantId,
          userId: s.user.userId,
          clientId: CLIENT_ID,
          workspaceId: s.t.workspaceA,
          projectId: s.t.a1,
          apiScopes: ["read"],
          createdAt: 0,
          expiresAt: now,
          revokedAt: null,
          lastUsedAt: null,
        },
        now,
      ),
    ).toBe(false);
    await s.h.signIn.deleteExpiredRows();
    const left = await db()
      .prepare("SELECT count(*) AS n FROM oauth_access_tokens WHERE token = ?")
      .bind(await sha256Base64Url(c.tokens.access_token.slice(7)))
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it("deletes the tokens of over 100 ended grants in batches, keeping a live grant's", async () => {
    const { hook, count } = counted();
    const s = await setUp(oauthHarness({ db: controlPlane().kysely(hook) }));
    const ended = await connect(s.h, s.user, { project: s.t.a1 });
    const live = await connect(s.h, s.user, { project: s.t.a2 });
    const prefix = `grt_many_${Date.now()}_`;
    await copyGrant(ended.grant.grantId, prefix, 150);
    await db()
      .prepare("UPDATE mcp_grants SET revoked_at = ? WHERE id = ? OR id LIKE ?")
      .bind(Date.now(), ended.grant.grantId, `${prefix}%`)
      .run();
    expect(await tokenRowsOf(prefix)).toBe(300);
    count.statements = 0;
    await s.h.signIn.deleteExpiredRows();
    expect(await tokenRowsOf(prefix)).toBe(0);
    expect(await grantOf(s.h, ended.tokens.access_token)).toBeNull();
    // D1 caps the statements of one invocation: the ended grants' tokens go in chunks of
    // 100 references per table, not one statement per grant.
    expect(count.statements).toBeLessThan(20);
    expect((await grantOf(s.h, live.tokens.access_token))?.grantId).toBe(live.grant.grantId);
    expect((await refresh(s.h, live.tokens.refresh_token!)).status).toBe(200);
  });

  it("deletes the tokens whose grant row is missing", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const prefix = `grt_missing_${Date.now()}_`;
    await copyGrant(c.grant.grantId, prefix, 1, false);
    expect(await tokenRowsOf(prefix)).toBe(2);
    await s.h.signIn.deleteExpiredRows();
    expect(await tokenRowsOf(prefix)).toBe(0);
    expect((await grantOf(s.h, c.tokens.access_token))?.grantId).toBe(c.grant.grantId);
  });

  it("clears replay copies and client assertions before it asks for grants, so a failure there leaves them done", async () => {
    const control = controlPlane().controlStore();
    const s = await setUp(oauthHarness({}, control));
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const past = new Date(Date.now() - 1000).toISOString();
    const assertion = `asr_order_${Date.now()}`;
    await db()
      .prepare("INSERT INTO oauth_client_assertions (id, expires_at) VALUES (?, ?)")
      .bind(assertion, past)
      .run();
    await db()
      .prepare(
        `UPDATE oauth_refresh_tokens SET rotation_replay_response = 'copy',
           rotation_replay_expires_at = ? WHERE reference_id = ?`,
      )
      .bind(past, c.grant.grantId)
      .run();
    vi.spyOn(control, "findGrants").mockRejectedValue(new Error("D1 query limit"));
    await expect(s.h.signIn.deleteExpiredRows()).rejects.toThrow("D1 query limit");
    const left = await db()
      .prepare("SELECT count(*) AS n FROM oauth_client_assertions WHERE id = ?")
      .bind(assertion)
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
    const copies = await db()
      .prepare(
        "SELECT count(*) AS n FROM oauth_refresh_tokens WHERE reference_id = ? AND rotation_replay_response IS NOT NULL",
      )
      .bind(c.grant.grantId)
      .first<{ n: number }>();
    expect(copies!.n).toBe(0);
  });

  it("deletes expired client assertions and keeps live ones", async () => {
    const s = await setUp();
    const past = new Date(Date.now() - 1000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const [old, live] = [`asr_old_${Date.now()}`, `asr_live_${Date.now()}`];
    await db()
      .prepare("INSERT INTO oauth_client_assertions (id, expires_at) VALUES (?, ?), (?, ?)")
      .bind(old, past, live, future)
      .run();
    await s.h.signIn.deleteExpiredRows();
    const ids = (
      await db()
        .prepare("SELECT id FROM oauth_client_assertions WHERE id IN (?, ?)")
        .bind(old, live)
        .all<{ id: string }>()
    ).results.map((r) => r.id);
    expect(ids).toEqual([live]);
  });

  it("prunes a CIMD client only past its cache time and only when no token names it", async () => {
    const h = oauthHarness();
    const staleUnused = "https://stale-unused.example/client.json";
    const freshUnused = "https://fresh-unused.example/client.json";
    for (const id of [staleUnused, freshUnused]) {
      h.documents.set(id, { ...clientDocument, client_id: id });
    }
    const s = await setUp(h);
    for (const clientId of [staleUnused, freshUnused]) {
      const { challenge } = await pkce();
      await send(s.h, authorizePath({ challenge, scope: "read", clientId }), {
        cookie: s.user.cookie,
      });
    }
    // CLIENT_ID keeps only a refresh token: its access tokens are gone.
    await connect(s.h, s.user, { project: s.t.a1 });
    await db().prepare("DELETE FROM oauth_access_tokens WHERE client_id = ?").bind(CLIENT_ID).run();
    const stale = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const fresh = new Date(Date.now() - 60 * 1000).toISOString();
    await db()
      .prepare("UPDATE oauth_clients SET updated_at = ? WHERE client_id IN (?, ?)")
      .bind(stale, staleUnused, CLIENT_ID)
      .run();
    await db()
      .prepare("UPDATE oauth_clients SET updated_at = ? WHERE client_id = ?")
      .bind(fresh, freshUnused)
      .run();
    await s.h.signIn.deleteExpiredRows();
    const ids = (
      await db()
        .prepare("SELECT client_id FROM oauth_clients WHERE client_id IN (?, ?, ?)")
        .bind(staleUnused, freshUnused, CLIENT_ID)
        .all<{ client_id: string }>()
    ).results.map((r) => r.client_id);
    expect(ids.sort()).toEqual([CLIENT_ID, freshUnused].sort());
  });

  it("never prunes a known CIMD client's row, but prunes others on its host", async () => {
    const claudeCode = "https://claude.ai/oauth/claude-code-client-metadata";
    const nearMiss = `${claudeCode}-2`;
    const h = oauthHarness();
    const s = await setUp(h);
    const { challenge } = await pkce();
    for (const clientId of [claudeCode, nearMiss]) {
      h.documents.set(clientId, { ...clientDocument, client_id: clientId });
      await send(s.h, authorizePath({ challenge, scope: "read", clientId }), {
        cookie: s.user.cookie,
      });
    }
    const stale = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await db()
      .prepare("UPDATE oauth_clients SET updated_at = ? WHERE client_id IN (?, ?)")
      .bind(stale, claudeCode, nearMiss)
      .run();
    const stored = async () =>
      (
        await db()
          .prepare("SELECT client_id FROM oauth_clients WHERE client_id IN (?, ?)")
          .bind(claudeCode, nearMiss)
          .all<{ client_id: string }>()
      ).results.map((r) => r.client_id);
    expect((await stored()).sort()).toEqual([claudeCode, nearMiss]);
    await s.h.signIn.deleteExpiredRows();
    expect(await stored()).toEqual([claudeCode]);
  });
});
