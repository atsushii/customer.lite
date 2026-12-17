// SPDX-License-Identifier: AGPL-3.0-only
import { env, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mcp, type TestProject } from "./fixture";
import { applyGrantEnv, GRANT_CLIENT_ID, grantFor, refreshed, type GrantHolder } from "./grants";
import { addMembership, asUser, signInUser, type SessionUser } from "./session";
import { envOverrides } from "./worker";

// grants.list and grants.revoke on the Worker (ADR 0051): a signed-in user lists the assistants
// they connected and revokes one; each revocation is refused on the next MCP call and at the next
// refresh, and takes the grant off the list. A user never sees or revokes another user's grant.

let ann: SessionUser;
let bob: SessionUser;
let annProject: TestProject;
let bobProject: TestProject;

interface ListedGrant {
  id: string;
  clientId: string;
  clientName: string | null;
  workspaceName: string;
  scopes: string[];
  lastUsedAt: number | null;
}

const listOf = async (user: SessionUser) => {
  const listed = await asUser(user, "GET", "/api/grants");
  expect(listed.status).toBe(200);
  return listed.body.grants as ListedGrant[];
};
const idsOf = async (user: SessionUser) => (await listOf(user)).map((g) => g.id);

async function workspaceOf(user: SessionUser, name: string): Promise<TestProject> {
  const created = await asUser(user, "POST", "/api/workspaces", { body: { name } });
  expect(created.status).toBe(200);
  return { workspaceId: created.body.id, projectId: created.body.projectId, apiKey: "", keyId: "" };
}

/** A refresh with the holder's refresh token, as the client makes it. */
async function refreshStatus(holder: GrantHolder): Promise<{ status: number; error?: string }> {
  const response = await SELF.fetch("https://api.test/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "cf-connecting-ip": "198.18.1.1",
    },
    body: new URLSearchParams({
      client_id: GRANT_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: holder.refreshToken,
    }).toString(),
  });
  const body = (await response.json()) as { error?: string };
  return { status: response.status, ...(body.error ? { error: body.error } : {}) };
}

const tokenRows = async (grantId: string) => {
  const counts = await Promise.all(
    ["oauth_access_tokens", "oauth_refresh_tokens"].map((table) =>
      env.CONTROL_DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE reference_id = ?`)
        .bind(grantId)
        .first<{ n: number }>(),
    ),
  );
  return counts.reduce((sum, row) => sum + (row?.n ?? 0), 0);
};

beforeEach(applyGrantEnv);

beforeAll(async () => {
  applyGrantEnv();
  [ann, bob] = [await signInUser("grants-ann"), await signInUser("grants-bob")];
  annProject = await workspaceOf(ann, "Ann's team");
  bobProject = await workspaceOf(bob, "Bob's team");
});

describe("grants.list", () => {
  it("lists the user's own grants, newest first, with the client's name and no token", async () => {
    const first = await grantFor(ann, annProject, ["read"]);
    const second = await grantFor(ann, annProject, ["read", "write"]);
    const bobs = await grantFor(bob, bobProject, ["read"]);
    const listed = await listOf(ann);
    expect(listed.slice(0, 2)).toEqual([
      {
        id: second.grantId,
        clientId: GRANT_CLIENT_ID,
        clientName: "Test Client",
        workspaceId: annProject.workspaceId,
        workspaceName: "Ann's team",
        projectId: annProject.projectId,
        scopes: ["read", "write"],
        createdAt: expect.any(Number),
        expiresAt: expect.any(Number),
        lastUsedAt: null,
      },
      expect.objectContaining({ id: first.grantId, scopes: ["read"] }),
    ]);
    expect(listed.map((g) => g.id)).not.toContain(bobs.grantId);
    const text = JSON.stringify(listed);
    for (const token of [first.apiKey, first.refreshToken, second.apiKey, second.refreshToken]) {
      expect(text).not.toContain(token.slice("cl_oat_".length));
    }
  });

  it("records when a grant was last used, and keeps that time on a use right after", async () => {
    const holder = await grantFor(ann, annProject, ["read"]);
    expect((await mcp(holder, "tools/list")).status).toBe(200);
    const used = (await listOf(ann)).find((g) => g.id === holder.grantId)?.lastUsedAt;
    expect(used).toEqual(expect.any(Number));
    expect((await mcp(holder, "tools/list")).status).toBe(200);
    expect((await listOf(ann)).find((g) => g.id === holder.grantId)?.lastUsedAt).toBe(used);
  });

  it("takes a grant off the list when the client revokes its refresh token itself", async () => {
    const holder = await grantFor(ann, annProject, ["read"]);
    const response = await SELF.fetch("https://api.test/api/auth/oauth2/revoke", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": "198.18.1.2",
      },
      body: new URLSearchParams({
        client_id: GRANT_CLIENT_ID,
        token: holder.refreshToken,
      }).toString(),
    });
    expect(response.status).toBe(200);
    expect(await idsOf(ann)).not.toContain(holder.grantId);
  });

  it("does not list a grant whose user left its workspace", async () => {
    const leaver = await signInUser("grants-leaver");
    await addMembership(annProject.workspaceId, leaver.userId, "member");
    const holder = await grantFor(leaver, annProject, ["read"]);
    expect(await idsOf(leaver)).toEqual([holder.grantId]);
    await env.CONTROL_DB.prepare("DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?")
      .bind(annProject.workspaceId, leaver.userId)
      .run();
    expect(await idsOf(leaver)).toEqual([]);
  });
});

describe("grants.revoke", () => {
  it("refuses the grant's access token on /mcp and its refresh token at once, and unlists it", async () => {
    const holder = await refreshed(await grantFor(ann, annProject, ["read"]));
    expect((await mcp(holder, "tools/list")).status).toBe(200);
    const revoked = await asUser(ann, "POST", `/api/grants/${holder.grantId}/revoke`);
    expect(revoked).toEqual({ status: 200, body: { id: holder.grantId, revoked: true } });
    expect((await mcp(holder, "tools/list")).status).toBe(401);
    expect(await refreshStatus(holder)).toEqual({ status: 400, error: "invalid_grant" });
    expect(await tokenRows(holder.grantId)).toBe(0);
    expect(await idsOf(ann)).not.toContain(holder.grantId);
    // A retry succeeds and changes nothing.
    expect((await asUser(ann, "POST", `/api/grants/${holder.grantId}/revoke`)).status).toBe(200);
  });

  it("answers not_found for another user's grant, which keeps working", async () => {
    const bobs = await grantFor(bob, bobProject, ["read"]);
    const refused = await asUser(ann, "POST", `/api/grants/${bobs.grantId}/revoke`);
    expect(refused).toEqual({
      status: 404,
      body: {
        error: {
          code: "not_found",
          message: "grant not found; grants.list shows the IDs of the caller's own grants",
        },
      },
    });
    expect((await mcp(bobs, "tools/list")).status).toBe(200);
    expect(await idsOf(bob)).toContain(bobs.grantId);
    expect((await asUser(ann, "POST", "/api/grants/grt_unknown/revoke")).status).toBe(404);
    expect((await asUser(ann, "POST", "/api/grants/key_1/revoke")).status).toBe(400);
  });

  // The one way its user can end a grant while the operator has the flag off (ADR 0051).
  it("ends a grant while MCP_OAUTH is off, which stays ended once it is on again", async () => {
    const holder = await refreshed(await grantFor(ann, annProject, ["read"]));
    envOverrides.MCP_OAUTH = "false";
    expect((await mcp(holder, "tools/list")).status).toBe(401);
    expect((await refreshStatus(holder)).status).toBe(404);
    expect(await idsOf(ann)).toContain(holder.grantId);
    const revoked = await asUser(ann, "POST", `/api/grants/${holder.grantId}/revoke`);
    expect(revoked).toEqual({ status: 200, body: { id: holder.grantId, revoked: true } });
    envOverrides.MCP_OAUTH = "true";
    expect((await mcp(holder, "tools/list")).status).toBe(401);
    expect(await refreshStatus(holder)).toEqual({ status: 400, error: "invalid_grant" });
    expect(await idsOf(ann)).not.toContain(holder.grantId);
  });

  it("leaves the user's other grants working", async () => {
    const kept = await grantFor(ann, annProject, ["read"]);
    const ended = await grantFor(ann, annProject, ["read"]);
    expect((await asUser(ann, "POST", `/api/grants/${ended.grantId}/revoke`)).status).toBe(200);
    expect((await mcp(kept, "tools/list")).status).toBe(200);
    expect(await idsOf(ann)).toContain(kept.grantId);
  });
});
