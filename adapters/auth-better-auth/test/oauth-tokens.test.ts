// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, harness, listOf, SINGLE_ORIGIN } from "./harness";
import {
  CLIENT_ID,
  clientDocument,
  connect,
  dumpTables,
  exchange,
  grantOf,
  newUser,
  oauthHarness,
  refresh,
  revoke,
  seedTenants,
  send,
  sha256Base64Url,
  type TokenResponse,
} from "./oauth";
import { unrestrictedApiAccess } from "@customer-lite/core";
import { controlPlane } from "./control-plane";

// ADR 0051's tokens: refresh and its replay copies, revocation, the verifier's
// rules, hashed storage, sign-out, and logs.

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setUp() {
  const h = oauthHarness();
  const t = await seedTenants();
  const user = await newUser(h, t);
  return { h, t, user };
}

const tokensOf = async (response: Response) => (await response.json()) as TokenResponse;

const replayCopies = async (grantId: string) =>
  (await db()
    .prepare(
      "SELECT count(*) AS n FROM oauth_refresh_tokens WHERE reference_id = ? AND rotation_replay_response IS NOT NULL",
    )
    .bind(grantId)
    .first<{ n: number }>())!.n;

/** Ends every replay window now, as if the reuse interval had passed. */
const endReplayWindows = () =>
  db()
    .prepare(
      "UPDATE oauth_refresh_tokens SET rotation_replay_expires_at = ? WHERE rotation_replay_expires_at IS NOT NULL",
    )
    .bind(new Date(Date.now() - 1000).toISOString())
    .run();

describe("refresh", () => {
  it("rotates, keeps the grant, and answers a retry within the window with the same tokens", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    // A replay answers expires_in as the seconds left until expires_at, so the clock is
    // fixed: on a real one, a second boundary between the two calls takes one off.
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await tokensOf(await refresh(s.h, c.tokens.refresh_token!));
    const retry = await tokensOf(await refresh(s.h, c.tokens.refresh_token!));
    expect(first.refresh_token).not.toBe(c.tokens.refresh_token);
    expect(retry).toEqual(first);
    vi.setSystemTime(Date.now() + 1000);
    const later = await tokensOf(await refresh(s.h, c.tokens.refresh_token!));
    expect(later).toEqual({ ...first, expires_in: first.expires_in - 1 });
    vi.useRealTimers();
    expect((await grantOf(s.h, first.access_token))?.grantId).toBe(c.grant.grantId);
    // A refresh may leave out resource; its token is still for /mcp.
    const bare = await send(s.h, "/api/auth/oauth2/token", {
      form: {
        grant_type: "refresh_token",
        refresh_token: first.refresh_token!,
        client_id: CLIENT_ID,
      },
    });
    expect(bare.status).toBe(200);
    expect((await grantOf(s.h, (await tokensOf(bare)).access_token))?.grantId).toBe(
      c.grant.grantId,
    );
  });

  it("rotates once under concurrent refreshes of one token", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => refresh(s.h, c.tokens.refresh_token!)),
    );
    const ok = await Promise.all(results.filter((r) => r.status === 200).map(tokensOf));
    expect(new Set(ok.map((t) => t.refresh_token)).size).toBe(1);
    const live = await db()
      .prepare(
        "SELECT count(*) AS n FROM oauth_refresh_tokens WHERE reference_id = ? AND revoked IS NULL",
      )
      .bind(c.grant.grantId)
      .first<{ n: number }>();
    expect(live!.n).toBe(1);
  });

  it("clears the chain's expired replay copies on its next refresh", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const next = await tokensOf(await refresh(s.h, c.tokens.refresh_token!));
    expect(await replayCopies(c.grant.grantId)).toBe(1);
    await endReplayWindows();
    const after = await refresh(s.h, next.refresh_token!);
    expect(after.status).toBe(200);
    // The copy of the refresh just made is within its window; the older one is gone.
    expect(await replayCopies(c.grant.grantId)).toBe(1);
    const old = await db()
      .prepare("SELECT rotation_replay_response AS r FROM oauth_refresh_tokens WHERE token = ?")
      .bind(await sha256Base64Url(c.tokens.refresh_token!.slice(7)))
      .first<{ r: string | null }>();
    expect(old!.r).toBeNull();
  });

  it("leaves no replay copy past its window after the daily cron", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    await refresh(s.h, c.tokens.refresh_token!);
    expect(await replayCopies(c.grant.grantId)).toBe(1);
    await endReplayWindows();
    await s.h.signIn.deleteExpiredRows();
    expect(await replayCopies(c.grant.grantId)).toBe(0);
  });
});

describe("a refresh of an ended grant", () => {
  it("answers invalid_grant, for a revoked or expired grant and a user off the list", async () => {
    const s = await setUp();
    for (const end of ["revoked_at = 1", "expires_at = 1"]) {
      const c = await connect(s.h, s.user, {
        project: s.t.a1,
        scope: "read offline_access",
        scopes: ["read"],
      });
      await db().prepare(`UPDATE mcp_grants SET ${end} WHERE id = ?`).bind(c.grant.grantId).run();
      const refused = await refresh(s.h, c.tokens.refresh_token!);
      expect(refused.status, end).toBe(400);
      expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
    }
    const c = await connect(s.h, s.user, {
      project: s.t.a1,
      scope: "read offline_access",
      scopes: ["read"],
    });
    const unlisted = await refresh(
      oauthHarnessWith(listOf("someone-else@example.com")),
      c.tokens.refresh_token!,
    );
    expect(unlisted.status).toBe(400);
    expect(await unlisted.json()).toMatchObject({ error: "invalid_grant" });
    const listed = await refresh(oauthHarnessWith(listOf(s.user.email)), c.tokens.refresh_token!);
    expect(listed.status).toBe(200);
  });
});

describe("revocation", () => {
  it("answers 200 to an unknown token, and to a token revoked already without ending the family", async () => {
    const s = await setUp();
    expect((await revoke(s.h, "cl_oat_unknown")).status).toBe(200);
    expect((await revoke(s.h, "cl_ort_unknown")).status).toBe(200);
    expect((await revoke(s.h, "something-else")).status).toBe(200);
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const b = await connect(s.h, s.user, { project: s.t.a2 });
    expect((await revoke(s.h, a.tokens.refresh_token!)).status).toBe(200);
    expect((await revoke(s.h, a.tokens.refresh_token!)).status).toBe(200);
    // The second revocation never reached the plugin, which would have ended grant B's tokens too.
    expect((await grantOf(s.h, b.tokens.access_token))?.grantId).toBe(b.grant.grantId);
    expect((await refresh(s.h, b.tokens.refresh_token!)).status).toBe(200);
  });

  it("refuses a revocation by another client, and ends a token for its own", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const foreign = await revoke(s.h, c.tokens.access_token, "https://elsewhere.example/c.json");
    expect(foreign.status).toBe(401);
    expect(await grantOf(s.h, c.tokens.access_token)).not.toBeNull();
    const foreignRefresh = await revoke(
      s.h,
      c.tokens.refresh_token!,
      "https://elsewhere.example/c.json",
    );
    expect(foreignRefresh.status).toBe(401);
    expect(await grantOf(s.h, c.tokens.access_token)).not.toBeNull();
    expect((await revoke(s.h, c.tokens.access_token)).status).toBe(200);
    expect(await grantOf(s.h, c.tokens.access_token)).toBeNull();
    expect((await revoke(s.h, c.tokens.access_token)).status).toBe(200);
  });
});

describe("the grant verifier", () => {
  it("refuses a revoked or expired grant, a token past its time, and a token of another resource", async () => {
    const s = await setUp();
    const revoked = await connect(s.h, s.user, { project: s.t.a1 });
    await db()
      .prepare("UPDATE mcp_grants SET revoked_at = 1 WHERE id = ?")
      .bind(revoked.grant.grantId)
      .run();
    expect(await grantOf(s.h, revoked.tokens.access_token)).toBeNull();

    const expired = await connect(s.h, s.user, { project: s.t.a1 });
    await db()
      .prepare("UPDATE mcp_grants SET expires_at = 1 WHERE id = ?")
      .bind(expired.grant.grantId)
      .run();
    expect(await grantOf(s.h, expired.tokens.access_token)).toBeNull();

    const old = await connect(s.h, s.user, { project: s.t.a1 });
    await db()
      .prepare("UPDATE oauth_access_tokens SET expires_at = ? WHERE token = ?")
      .bind(
        new Date(Date.now() - 1000).toISOString(),
        await sha256Base64Url(old.tokens.access_token.slice(7)),
      )
      .run();
    expect(await grantOf(s.h, old.tokens.access_token)).toBeNull();

    const other = await connect(s.h, s.user, { project: s.t.a1 });
    await db()
      .prepare("UPDATE oauth_access_tokens SET resources = ? WHERE token = ?")
      .bind(
        JSON.stringify(["https://elsewhere.example/mcp"]),
        await sha256Base64Url(other.tokens.access_token.slice(7)),
      )
      .run();
    expect(await grantOf(s.h, other.tokens.access_token)).toBeNull();
    expect(await grantOf(s.h, "cl_oat_unknown")).toBeNull();
    expect(await grantOf(s.h, "cl_sk_not_a_grant")).toBeNull();
  });

  it("refuses at once a self-hosted user whose address left the list", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const listed = (allowlist: ReturnType<typeof listOf>) =>
      oauthHarnessWith(allowlist).signIn.grantVerifier!.verify(c.tokens.access_token);
    expect(await listed(listOf(s.user.email))).not.toBeNull();
    expect(await listed(listOf("someone-else@example.com"))).toBeNull();
  });

  it("keeps the grant of an unlisted user an invitation lets in, on use and refresh, until it does not", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, {
      project: s.t.a1,
      scope: "read offline_access",
      scopes: ["read"],
    });
    let admits = true;
    const asked: string[] = [];
    const invited = oauthHarnessWith(listOf("someone-else@example.com"), async (email) => {
      asked.push(email);
      return admits;
    });
    expect(await invited.signIn.grantVerifier!.verify(c.tokens.access_token)).not.toBeNull();
    const refreshed = await refresh(invited, c.tokens.refresh_token!);
    expect(refreshed.status).toBe(200);
    expect(new Set(asked)).toEqual(new Set([s.user.email]));
    const next = await tokensOf(refreshed);
    admits = false;
    expect(await invited.signIn.grantVerifier!.verify(next.access_token)).toBeNull();
    const ended = await refresh(invited, next.refresh_token!);
    expect(ended.status).toBe(400);
    expect(await ended.json()).toMatchObject({ error: "invalid_grant" });
  });
});

/** Another adapter over the same tables, with a self-hosted list and what lets an unlisted address in. */
function oauthHarnessWith(
  allowlist: ReturnType<typeof listOf>,
  admitsUnlisted: (email: string) => Promise<boolean> = async () => false,
) {
  return harness({
    allowlist,
    admitsUnlisted,
    mcpOAuth: {
      control: controlPlane().controlStore(),
      network: (async () => Response.json(clientDocument)) as typeof fetch,
      apiAccess: unrestrictedApiAccess,
      ...SINGLE_ORIGIN,
    },
  });
}

describe("storage", () => {
  it("keeps no raw cl_oat_, cl_ort_, or cl_oac_ value in any table through authorization, refresh, reuse, and revocation", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const next = await tokensOf(await refresh(s.h, c.tokens.refresh_token!));
    await refresh(s.h, c.tokens.refresh_token!);
    const beforeRevoke = await dumpTables();
    await revoke(s.h, next.access_token);
    await revoke(s.h, next.refresh_token!);
    const dump = `${beforeRevoke}\n${await dumpTables()}`;
    for (const value of [
      c.code,
      c.tokens.access_token,
      c.tokens.refresh_token!,
      next.access_token,
      next.refresh_token!,
    ]) {
      expect(dump).not.toContain(value.slice(7));
    }
    // What is stored is the SHA-256, base64url, of the value without its prefix.
    expect(beforeRevoke).toContain(await sha256Base64Url(next.access_token.slice(7)));
    expect(beforeRevoke).toContain(await sha256Base64Url(next.refresh_token!.slice(7)));
  });

  it("keeps an unredeemed code only as a hash", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    // A second code, never exchanged: connect() exchanged the first.
    const { authorizePath, consentQuery, consentTo, pkce } = await import("./oauth");
    const { challenge } = await pkce();
    const q = consentQuery(
      await send(s.h, authorizePath({ challenge, scope: "read" }), { cookie: s.user.cookie }),
    );
    const consented = await consentTo(s.h, s.user, q, { project: s.t.a1, scopes: ["read"] });
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    const dump = await dumpTables();
    expect(dump).not.toContain(code.slice(7));
    // Its row's identifier is the plugin's hash, keyed again by sign-in's identifier HMAC (ADR 0040).
    expect(dump).not.toContain(await sha256Base64Url(code.slice(7)));
    expect(dump).toMatch(/verifications: .*authorization_code/);
    expect(c.code).not.toBe(code);
  });
});

describe("signing out of the dashboard", () => {
  it("ends the consenting session's access token; its offline_access refresh token still works", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const out = await send(s.h, "/api/auth/sign-out", { cookie: s.user.cookie, json: {} });
    expect(out.status).toBe(200);
    expect(await grantOf(s.h, c.tokens.access_token)).toBeNull();
    const refreshed = await refresh(s.h, c.tokens.refresh_token!);
    expect(refreshed.status).toBe(200);
    expect((await grantOf(s.h, (await tokensOf(refreshed)).access_token))?.grantId).toBe(
      c.grant.grantId,
    );
  });
});

// The limits ADR 0051's production amendment states. `grants.revoke` is not among them
// (apps/workers/test/grant-management.test.ts).
describe("known limits of turning MCP OAuth off and on again", () => {
  it("does not take a client's revocation while off: the grant works again once on", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const refused = await revoke(harness(), c.tokens.refresh_token!);
    expect(refused.status).toBe(404);
    const on = oauthHarness();
    expect((await grantOf(on, c.tokens.access_token))?.grantId).toBe(c.grant.grantId);
    expect((await refresh(on, c.tokens.refresh_token!)).status).toBe(200);
  });

  it("does not end the consenting session's access token when it signs out while off", async () => {
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const off = harness();
    expect((await refresh(off, c.tokens.refresh_token!)).status).toBe(404);
    expect(await off.signIn.sessionVerifier.verify(s.user.cookie)).not.toBeNull();
    const out = await send(off, "/api/auth/sign-out", { cookie: s.user.cookie, json: {} });
    expect(out.status).toBe(200);
    expect(await off.signIn.sessionVerifier.verify(s.user.cookie)).toBeNull();
    const on = oauthHarness();
    expect((await grantOf(on, c.tokens.access_token))?.grantId).toBe(c.grant.grantId);
  });
});

describe("the daily cron", () => {
  it("deletes expired tokens and the tokens of ended grants, and keeps live ones", async () => {
    const s = await setUp();
    const live = await connect(s.h, s.user, { project: s.t.a1 });
    const ended = await connect(s.h, s.user, { project: s.t.a2 });
    await db()
      .prepare("UPDATE mcp_grants SET revoked_at = 1 WHERE id = ?")
      .bind(ended.grant.grantId)
      .run();
    await s.h.signIn.deleteExpiredRows();
    const count = async (table: string, grantId: string) =>
      (await db()
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE reference_id = ?`)
        .bind(grantId)
        .first<{ n: number }>())!.n;
    expect(await count("oauth_access_tokens", ended.grant.grantId)).toBe(0);
    expect(await count("oauth_refresh_tokens", ended.grant.grantId)).toBe(0);
    expect(await count("oauth_access_tokens", live.grant.grantId)).toBe(1);
    expect(await grantOf(s.h, live.tokens.access_token)).not.toBeNull();
  });
});

describe("logs", () => {
  it("carry no token, code, address, or IP address through an authorization, refresh, reuse, errors, and revocation", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((a) => (a instanceof Error ? `${a.stack}` : String(a))).join(" "));
      });
    }
    const s = await setUp();
    const c = await connect(s.h, s.user, { project: s.t.a1 });
    const next = await tokensOf(await refresh(s.h, c.tokens.refresh_token!));
    await refresh(s.h, c.tokens.refresh_token!);
    await refresh(s.h, "cl_ort_garbage");
    await exchange(s.h, c.code, c.verifier);
    await exchange(s.h, "cl_oac_garbage", c.verifier);
    await endReplayWindows();
    await refresh(s.h, c.tokens.refresh_token!);
    await revoke(s.h, next.refresh_token!);
    await revoke(s.h, next.access_token, "https://elsewhere.example/c.json");
    const all = lines.join("\n");
    for (const value of [
      c.code,
      c.tokens.access_token,
      c.tokens.refresh_token!,
      next.access_token,
      next.refresh_token!,
    ]) {
      expect(all).not.toContain(value.slice(7));
    }
    expect(all).not.toContain(s.user.email);
    expect(all).not.toMatch(/198\.51\.\d+\.\d+/);
  });
});
