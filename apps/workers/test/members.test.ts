// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { openSignUpTestEnv } from "./turnstile";
import { beforeEach, describe, expect, it } from "vitest";
import { cloudModeTestEnv } from "./fixture";
import { applySessionEnv, asUser, signInUser, type SessionUser } from "./session";
import { clock, envOverrides } from "./worker";

// Member management on the Worker (ADR 0041): an admin's session adds, lists,
// re-roles, and removes members of the workspace its header selects; a member
// only lists; a workspace always keeps an admin; no one reaches another
// workspace's members. workspaces.test.ts checks that keys and MCP get forbidden.
// Each test makes its own users and workspaces.

beforeEach(applySessionEnv);

const members = (user: SessionUser, workspace: string) =>
  asUser(user, "GET", "/api/workspace/members", { workspace });
const add = (user: SessionUser, workspace: string, email: string, role: string) =>
  asUser(user, "POST", "/api/workspace/members", { workspace, body: { email, role } });
const setRole = (user: SessionUser, workspace: string, userId: string, role: string) =>
  asUser(user, "PUT", `/api/workspace/members/${userId}/role`, { workspace, body: { role } });
const remove = (user: SessionUser, workspace: string, userId: string) =>
  asUser(user, "POST", `/api/workspace/members/${userId}/remove`, { workspace });

/** The roles of a workspace's members, read from the control plane. */
async function roles(workspace: string): Promise<Record<string, string>> {
  const { results } = await env.CONTROL_DB.prepare(
    "SELECT user_id, role FROM memberships WHERE workspace_id = ?",
  )
    .bind(workspace)
    .all<{ user_id: string; role: string }>();
  return Object.fromEntries(results.map((r) => [r.user_id, r.role]));
}

/** A new workspace with a new admin, and new users added to it with the given roles. */
async function team(...roles: Array<"admin" | "member">) {
  const admin = await signInUser("admin");
  const created = await asUser(admin, "POST", "/api/workspaces", { body: { name: "Team" } });
  const id = created.body.id as string;
  const others: SessionUser[] = [];
  for (const role of roles) {
    const user = await signInUser(role);
    expect((await add(admin, id, user.email, role)).status).toBe(200);
    others.push(user);
  }
  return { id, admin, others };
}

const forbidden = { status: 403, body: { error: { code: "forbidden" } } };
const conflict = { status: 409, body: { error: { code: "conflict" } } };

describe("an admin manages the members", () => {
  it("adds a signed-in user by address, and every member sees the list", async () => {
    const { id, admin } = await team();
    const bob = await signInUser("bob");
    clock.advance(1_000); // so Bob joins after the admin
    expect(await add(admin, id, bob.email.toUpperCase(), "member")).toEqual({
      status: 200,
      body: { userId: bob.userId, email: bob.email, role: "member", createdAt: expect.any(Number) },
    });
    const listed = await members(bob, id);
    expect(listed.status).toBe(200);
    expect(listed.body.members.map((m: { email: string }) => m.email)).toEqual([
      admin.email,
      bob.email,
    ]);
    const bobsWorkspaces = (await asUser(bob, "GET", "/api/workspaces")).body.workspaces;
    expect(bobsWorkspaces).toEqual([expect.objectContaining({ id, role: "member" })]);
  });

  it("returns the member on a retry with the same role, and answers conflict with another", async () => {
    const { id, admin, others } = await team("member");
    const [bob] = others as [SessionUser];
    expect((await add(admin, id, bob.email, "member")).status).toBe(200);
    expect(await add(admin, id, bob.email, "admin")).toMatchObject(conflict);
    // An admin adding their own address with another role, too.
    expect(await add(admin, id, admin.email, "member")).toMatchObject(conflict);
    expect(await roles(id)).toEqual({ [admin.userId]: "admin", [bob.userId]: "member" });
  });

  it("adds one membership for concurrent adds of one address with different roles", async () => {
    const { id, admin } = await team();
    const bob = await signInUser("bob");
    const results = await Promise.all([
      add(admin, id, bob.email, "member"),
      add(admin, id, bob.email, "admin"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(Object.keys(await roles(id))).toHaveLength(2);
  });

  it("answers not_found for an address no user signed in with, and never echoes it", async () => {
    const { id, admin } = await team();
    const refused = await add(admin, id, "stranger@example.test", "member");
    expect(refused).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(JSON.stringify(refused.body)).not.toContain("stranger");
  });

  it("refuses a member every change, and lets them list", async () => {
    const { id, admin, others } = await team("member");
    const [bob] = others as [SessionUser];
    const carl = await signInUser("carl");
    for (const refused of [
      await add(bob, id, carl.email, "member"),
      await setRole(bob, id, bob.userId, "admin"),
      await remove(bob, id, admin.userId),
    ]) {
      expect(refused).toMatchObject(forbidden);
    }
    expect((await members(bob, id)).status).toBe(200);
    expect(await roles(id)).toEqual({ [admin.userId]: "admin", [bob.userId]: "member" });
  });

  it("never demotes or removes the last admin", async () => {
    const { id, admin } = await team();
    expect(await setRole(admin, id, admin.userId, "member")).toMatchObject(conflict);
    expect(await remove(admin, id, admin.userId)).toMatchObject(conflict);
    expect(await roles(id)).toEqual({ [admin.userId]: "admin" });
  });

  it("leaves an admin when two admins demote each other at once", async () => {
    const { id, admin, others } = await team("admin");
    const [bob] = others as [SessionUser];
    const results = await Promise.all([
      setRole(admin, id, bob.userId, "member"),
      setRole(bob, id, admin.userId, "member"),
    ]);
    // The other call meets either a lost admin role (403) or the last-admin rule (409).
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(Object.values(await roles(id)).filter((r) => r === "admin")).toHaveLength(1);
  });

  it("leaves an admin when two admins demote themselves at once", async () => {
    const { id, admin, others } = await team("admin");
    const [bob] = others as [SessionUser];
    const results = await Promise.all([
      setRole(admin, id, admin.userId, "member"),
      setRole(bob, id, bob.userId, "member"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(Object.values(await roles(id)).filter((r) => r === "admin")).toHaveLength(1);
  });

  it("applies a removal on the removed user's next request", async () => {
    const { id, admin, others } = await team("member");
    const [bob] = others as [SessionUser];
    expect(await remove(admin, id, bob.userId)).toEqual({
      status: 200,
      body: { userId: bob.userId, removed: true },
    });
    expect(await members(bob, id)).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: "workspace not found" } },
    });
    expect(await remove(admin, id, bob.userId)).toMatchObject({ status: 404 });
    expect((await add(admin, id, bob.email, "member")).status).toBe(200);
  });
});

describe("while anyone may sign in", () => {
  it("refuses members.add with forbidden naming invitations, and adds no one", async () => {
    const { id, admin } = await team();
    const bob = await signInUser("bob");
    // The managed service with open sign-in: no list of addresses.
    Object.assign(envOverrides, cloudModeTestEnv, {
      ...openSignUpTestEnv,
      ALLOWED_EMAILS: undefined,
    });
    const refused = await add(admin, id, bob.email, "member");
    expect(refused).toMatchObject({
      status: 403,
      body: { error: { code: "forbidden", message: expect.stringContaining("invitations") } },
    });
    expect(JSON.stringify(refused.body)).not.toContain(bob.email);
    expect(await roles(id)).toEqual({ [admin.userId]: "admin" });
    // The other member actions stay open to the admin.
    expect((await members(admin, id)).status).toBe(200);
  });
});

describe("isolation: no one reaches another workspace's members", () => {
  it("answers not_found to a non-member for every member action, and changes nothing", async () => {
    const ours = await team("member");
    const outsider = await signInUser("outsider");
    const before = await roles(ours.id);
    for (const response of [
      await members(outsider, ours.id),
      await add(outsider, ours.id, outsider.email, "admin"),
      await setRole(outsider, ours.id, ours.admin.userId, "member"),
      await remove(outsider, ours.id, ours.admin.userId),
    ]) {
      expect(response).toEqual({
        status: 404,
        body: { error: { code: "not_found", message: "workspace not found" } },
      });
    }
    expect(await roles(ours.id)).toEqual(before);
  });

  it("answers not_found for a non-admin member of another workspace named in the path", async () => {
    const [ours, theirs] = [await team(), await team("member")];
    const [x] = theirs.others as [SessionUser];
    for (const response of [
      await setRole(ours.admin, ours.id, x.userId, "admin"),
      await remove(ours.admin, ours.id, x.userId),
    ]) {
      expect(response).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    }
    expect(await roles(theirs.id)).toEqual({
      [theirs.admin.userId]: "admin",
      [x.userId]: "member",
    });
    expect(await roles(ours.id)).toEqual({ [ours.admin.userId]: "admin" });
  });
});
