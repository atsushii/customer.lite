// SPDX-License-Identifier: AGPL-3.0-only
import type { ApiAccessEntitlement, ControlStore } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { db, SINGLE_ORIGIN } from "./harness";
import {
  authorizePath,
  connect,
  consentQuery,
  consentTo,
  exchange,
  newUser,
  oauthHarness,
  pkce,
  refresh,
  revoke,
  seedTenants,
  send,
  type TokenResponse,
} from "./oauth";
import { controlPlane } from "./control-plane";

// ADR 0076 in the mount: a grant is consented to, its code exchanged, and its tokens refreshed only
// while its workspace may be reached through the API, which the managed service grants by the
// organization's paid period. Each use of its access token is checked at dispatch, in core.
// Revocation is never checked, and a check that throws refuses.

/** An entitlement over workspaces marked paid, each in an organization `org_<workspace>`. */
function paidWorkspaces() {
  const paid = new Set<string>();
  let broken = false;
  const apiAccess: ApiAccessEntitlement = {
    checkOrganization: async () => {
      throw new Error("no organization is checked here");
    },
    check: async (workspaceId) => {
      if (broken) throw new Error("the control plane is unreachable");
      return paid.has(workspaceId)
        ? { outcome: "entitled" }
        : { outcome: "subscription_required", organizationId: `org_${workspaceId}` };
    },
  };
  return { paid, apiAccess, breakIt: (value: boolean) => (broken = value) };
}

/** The control plane, with the users in `admins` as admins of every organization. */
function controlWithAdmins(admins: Set<string>): ControlStore {
  const control = controlPlane().controlStore();
  return { ...control, isOrganizationAdmin: async (_, userId) => admins.has(userId) };
}

async function setUp() {
  const access = paidWorkspaces();
  const admins = new Set<string>();
  const h = oauthHarness({}, controlWithAdmins(admins), SINGLE_ORIGIN, access.apiAccess);
  const t = await seedTenants();
  return { h, t, admins, ...access };
}

const grantCount = async (userId: string) =>
  (await db()
    .prepare("SELECT count(*) AS n FROM mcp_grants WHERE user_id = ? AND revoked_at IS NULL")
    .bind(userId)
    .first<{ n: number }>())!.n;

/** Authorize and consent; the consent's answer. */
async function consent(s: Awaited<ReturnType<typeof setUp>>, user: { cookie: string }) {
  const { verifier, challenge } = await pkce();
  const authorized = await send(s.h, authorizePath({ challenge, scope: "read write" }), {
    cookie: user.cookie,
  });
  const consented = await consentTo(s.h, user as never, consentQuery(authorized), {
    project: s.t.a1,
    scopes: ["read"],
  });
  return { consented, verifier };
}

describe("consent", () => {
  it("refuses a project whose organization is in no paid period, naming it to its admin only", async () => {
    const s = await setUp();
    const admin = await newUser(s.h, s.t, "admin");
    s.admins.add(admin.userId);
    const member = await newUser(s.h, s.t, "member");
    const forAdmin = (await consent(s, admin)).consented;
    expect(forAdmin.status).toBe(402);
    expect(await forAdmin.json()).toEqual({
      error: "subscription_required",
      organization_id: `org_${s.t.workspaceA}`,
    });
    const forMember = (await consent(s, member)).consented;
    expect(forMember.status).toBe(402);
    expect(await forMember.json()).toEqual({ error: "subscription_required" });
    expect(await grantCount(admin.userId)).toBe(0);
    expect(await grantCount(member.userId)).toBe(0);
  });

  it("gives a code once the organization is in a paid period, to a member too", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    const member = await newUser(s.h, s.t, "member");
    const c = await connect(s.h, member, { project: s.t.a1, scopes: ["read"], scope: "read" });
    expect(c.grant.project.workspaceId).toBe(s.t.workspaceA);
  });

  it("refuses with 503, writing nothing, when the paid period cannot be read", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    s.breakIt(true);
    const user = await newUser(s.h, s.t);
    const { consented } = await consent(s, user);
    expect(consented.status).toBe(503);
    expect(await consented.json()).toEqual({ error: "api_access_unavailable" });
    expect(await grantCount(user.userId)).toBe(0);
  });
});

describe("the code's exchange", () => {
  it("is refused, and the grant ended, when the paid period ended after consent", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    const user = await newUser(s.h, s.t);
    const { consented, verifier } = await consent(s, user);
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    expect(await grantCount(user.userId)).toBe(1);
    s.paid.delete(s.t.workspaceA);
    const exchanged = await exchange(s.h, code, verifier);
    expect(exchanged.status).toBe(400);
    expect(await exchanged.json()).toMatchObject({ error: "invalid_grant" });
    expect(await grantCount(user.userId)).toBe(0);
    const tokens = await db()
      .prepare("SELECT count(*) AS n FROM oauth_access_tokens WHERE user_id = ?")
      .bind(user.userId)
      .first<{ n: number }>();
    expect(tokens!.n).toBe(0);
  });

  it("is refused, and the grant ended, when the paid period cannot be read: the code is spent", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    const user = await newUser(s.h, s.t);
    const { consented, verifier } = await consent(s, user);
    const code = new URL(((await consented.json()) as { url: string }).url).searchParams.get(
      "code",
    )!;
    s.breakIt(true);
    expect(await (await exchange(s.h, code, verifier)).json()).toMatchObject({
      error: "invalid_grant",
    });
    expect(await grantCount(user.userId)).toBe(0);
  });
});

describe("refresh", () => {
  it("is refused while the paid period is over, and works again once it is paid, the grant kept", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    const user = await newUser(s.h, s.t);
    const c = await connect(s.h, user, { project: s.t.a1 });
    s.paid.delete(s.t.workspaceA);
    const refused = await refresh(s.h, c.tokens.refresh_token!);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
    expect(await grantCount(user.userId)).toBe(1);
    s.paid.add(s.t.workspaceA);
    const again = await refresh(s.h, c.tokens.refresh_token!);
    expect(again.status).toBe(200);
    expect(((await again.json()) as TokenResponse).access_token).toMatch(/^cl_oat_/);
  });

  it("is refused with a 503 the client may retry when the paid period cannot be read", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    const user = await newUser(s.h, s.t);
    const c = await connect(s.h, user, { project: s.t.a1 });
    s.breakIt(true);
    const unread = await refresh(s.h, c.tokens.refresh_token!);
    expect(unread.status).toBe(503);
    expect(await unread.json()).toMatchObject({ error: "temporarily_unavailable" });
    s.breakIt(false);
    expect((await refresh(s.h, c.tokens.refresh_token!)).status).toBe(200);
  });
});

describe("revocation", () => {
  it("still ends the grant once the paid period is over, or cannot be read", async () => {
    const s = await setUp();
    s.paid.add(s.t.workspaceA);
    const user = await newUser(s.h, s.t);
    const first = await connect(s.h, user, { project: s.t.a1 });
    const second = await connect(s.h, user, { project: s.t.a1 });
    s.paid.delete(s.t.workspaceA);
    expect((await revoke(s.h, first.tokens.refresh_token!)).status).toBe(200);
    s.breakIt(true);
    expect((await revoke(s.h, second.tokens.refresh_token!)).status).toBe(200);
    expect(await grantCount(user.userId)).toBe(0);
  });
});
