// SPDX-License-Identifier: AGPL-3.0-only
import { GRANT_CODE_EXCHANGE_MS, GRANT_USE_RESOLUTION_MS } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthorizationServerStore } from "../src/authorization-server-store";
import { MCP_OAUTH_LIFETIMES } from "../src/mcp-oauth";
import { db } from "./harness";
import { CLIENT_ID, connect, grantOf, newUser, oauthHarness, revoke, seedTenants } from "./oauth";
import { controlPlane } from "./control-plane";

// The authorization server's rows as core reads and ends them (ADR 0051), and the grant
// verifier's coarse record of a grant's last use.

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const store = () => createAuthorizationServerStore(controlPlane().kysely());

async function setUp(h = oauthHarness()) {
  const t = await seedTenants();
  const user = await newUser(h, t, "admin");
  return { h, t, user };
}

const lastUsedOf = async (grantId: string) =>
  (
    await db()
      .prepare("SELECT last_used_at FROM mcp_grants WHERE id = ?")
      .bind(grantId)
      .first<{ last_used_at: number | null }>()
  )?.last_used_at;

describe("the authorization server store", () => {
  it("finds the grants with a live access or refresh token", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const b = await connect(s.h, s.user, { project: s.t.a2 });
    const ids = [a.grant.grantId, b.grant.grantId, "grt_unknown"];
    expect(await store().grantsWithLiveTokens(ids, Date.now())).toEqual(
      new Set([a.grant.grantId, b.grant.grantId]),
    );
    // An access token revoked alone leaves its refresh token, so the grant can still be used.
    expect((await revoke(s.h, a.tokens.access_token)).status).toBe(200);
    expect(await store().grantsWithLiveTokens(ids, Date.now())).toContain(a.grant.grantId);
    // Every token past its end: none is live.
    expect(await store().grantsWithLiveTokens(ids, Date.now() + 400 * 24 * 60 * 60 * 1000)).toEqual(
      new Set(),
    );
    expect(await store().grantsWithLiveTokens([], Date.now())).toEqual(new Set());
  });

  it("answers past one statement's parameters", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const ids = [...Array.from({ length: 250 }, (_, i) => `grt_unknown_${i}`), a.grant.grantId];
    expect(await store().grantsWithLiveTokens(ids, Date.now())).toEqual(new Set([a.grant.grantId]));
  });

  it("names a client by its metadata, and leaves out one it does not know", async () => {
    const s = await setUp();
    await connect(s.h, s.user, { project: s.t.a1 });
    expect(await store().clientNames([CLIENT_ID, "https://unknown.test/client.json"])).toEqual(
      new Map([[CLIENT_ID, "Test Client"]]),
    );
  });

  it("deletes one grant's tokens and no other's", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const b = await connect(s.h, s.user, { project: s.t.a2 });
    await store().deleteTokensOf(a.grant.grantId);
    const ids = [a.grant.grantId, b.grant.grantId];
    expect(await store().grantsWithLiveTokens(ids, Date.now())).toEqual(new Set([b.grant.grantId]));
    expect(await grantOf(s.h, a.tokens.access_token)).toBeNull();
    expect(await grantOf(s.h, b.tokens.access_token)).not.toBeNull();
  });
});

it("gives core's window for a code exchange the code's lifetime plus a minute", () => {
  // grants.list keeps a grant with no token this long after consent (ADR 0051).
  expect(GRANT_CODE_EXCHANGE_MS).toBe((MCP_OAUTH_LIFETIMES.code + 60) * 1000);
});

describe("the grant verifier's record of use", () => {
  it("records a use when a token verifies, then at most once per resolution", async () => {
    const s = await setUp();
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    const first = await lastUsedOf(a.grant.grantId);
    expect(first).toEqual(expect.any(Number));
    await grantOf(s.h, a.tokens.access_token);
    expect(await lastUsedOf(a.grant.grantId)).toBe(first);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(first! + GRANT_USE_RESOLUTION_MS);
    await grantOf(s.h, a.tokens.access_token);
    expect(await lastUsedOf(a.grant.grantId)).toBe(first);
    vi.setSystemTime(first! + GRANT_USE_RESOLUTION_MS + 1);
    await grantOf(s.h, a.tokens.access_token);
    expect(await lastUsedOf(a.grant.grantId)).toBe(first! + GRANT_USE_RESOLUTION_MS + 1);
  });

  it("admits the call and logs, without the grant's ID, when recording the use fails", async () => {
    const control = controlPlane().controlStore();
    const failing = {
      ...control,
      recordGrantUse: () => Promise.reject(new Error("D1 unavailable")),
    };
    const s = await setUp(oauthHarness({}, failing));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await connect(s.h, s.user, { project: s.t.a1 });
    expect(await grantOf(s.h, a.tokens.access_token)).toMatchObject({ grantId: a.grant.grantId });
    const logged = errors.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
    expect(logged).toContain("recording a grant's use failed");
    expect(logged).not.toContain(a.grant.grantId);
    expect(await lastUsedOf(a.grant.grantId)).toBeNull();
  });
});
