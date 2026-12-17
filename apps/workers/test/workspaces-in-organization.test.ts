// SPDX-License-Identifier: AGPL-3.0-only
import { createDurableObjectWorkspaceBudget } from "@customer-lite/adapter-cloudflare";
import { scopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloudModeTestEnv, DAY_MS, operator } from "./fixture";
import { addMembership, applySessionEnv, asUser, signInUser, type SessionUser } from "./session";
import { budgetBound, clock, envOverrides } from "./worker";

// A workspace created in an existing organization on the Worker (ADR 0068): only an admin of the
// organization, by session, adds a workspace to it; the workspaces then share its budget, while
// membership stays per workspace. Each test makes its own users and workspaces.

let clockAtStart: number;
beforeEach(() => {
  clockAtStart = clock.now();
  applySessionEnv();
});
afterEach(() => clock.set(clockAtStart));

const createWorkspace = (user: SessionUser, body: Record<string, unknown>) =>
  asUser(user, "POST", "/api/workspaces", { body });

/** A new user with a workspace of their own, and so the only admin of its organization. */
async function organizationAdmin(name: string) {
  const user = await signInUser(name);
  const created = await createWorkspace(user, { name: `${name}'s` });
  expect(created.status).toBe(200);
  return {
    user,
    workspace: created.body as { id: string; projectId: string },
    organizationId: created.body.organizationId as string,
  };
}

/** The control plane's rows of a workspace: itself, its organization link, memberships, and projects. */
async function rowsOf(workspaceId: string) {
  const all = async (sql: string) =>
    (await env.CONTROL_DB.prepare(sql).bind(workspaceId).all()).results;
  return {
    workspaces: await all("SELECT id FROM workspaces WHERE id = ?"),
    links: await all("SELECT organization_id FROM organization_workspaces WHERE workspace_id = ?"),
    memberships: await all(
      "SELECT user_id, role FROM memberships WHERE workspace_id = ? ORDER BY user_id",
    ),
    projects: await all("SELECT id FROM projects WHERE workspace_id = ?"),
  };
}

const organizationAdmins = async (organizationId: string) =>
  (
    await env.CONTROL_DB.prepare(
      "SELECT user_id FROM organization_admins WHERE organization_id = ? ORDER BY user_id",
    )
      .bind(organizationId)
      .all<{ user_id: string }>()
  ).results.map((r) => r.user_id);

const workspaceCount = async () =>
  (await env.CONTROL_DB.prepare("SELECT count(*) AS n FROM workspaces").first<{ n: number }>())!.n;

describe("workspaces.create in an organization", () => {
  it("creates the workspace in an organization its caller administers, which then lists both", async () => {
    const ann = await organizationAdmin("ann");
    // Listed oldest first.
    clock.advance(1);
    const created = await createWorkspace(ann.user, {
      name: "Ann's second",
      organizationId: ann.organizationId,
    });
    expect(created).toEqual({
      status: 200,
      body: {
        id: expect.stringMatching(/^wsp_/),
        name: "Ann's second",
        role: "admin",
        createdAt: expect.any(Number),
        sendApprovalRequired: false,
        projectId: expect.stringMatching(/^prj_/),
        tracking: { opens: true, clicks: true },
        organizationId: ann.organizationId,
      },
    });
    const listed = await asUser(ann.user, "GET", "/api/organizations");
    expect(listed.body.organizations).toEqual([
      {
        id: ann.organizationId,
        name: "ann's",
        createdAt: expect.any(Number),
        workspaces: [
          { id: ann.workspace.id, name: "ann's", closed: false },
          { id: created.body.id, name: "Ann's second", closed: false },
        ],
      },
    ]);
    expect(await organizationAdmins(ann.organizationId)).toEqual([ann.user.userId]);
    // The new workspace and its project are reachable as any other.
    expect(
      (await asUser(ann.user, "GET", "/api/workspace", { workspace: created.body.id })).status,
    ).toBe(200);
    expect(
      (await asUser(ann.user, "GET", "/api/metrics", { project: created.body.projectId })).status,
    ).toBe(200);
  });

  it("without organizationId, still gives the workspace an organization of its own", async () => {
    const ann = await organizationAdmin("ann");
    expect(ann.organizationId).toMatch(/^org_/);
    const other = await createWorkspace(ann.user, { name: "Ann's other" });
    expect(other.body.organizationId).toMatch(/^org_/);
    expect(other.body.organizationId).not.toBe(ann.organizationId);
    expect(await organizationAdmins(other.body.organizationId)).toEqual([ann.user.userId]);
  });

  it("answers not_found for an organization the caller does not administer, and writes nothing", async () => {
    const ann = await organizationAdmin("ann");
    const bob = await organizationAdmin("bob");
    // Bob is an admin, and Eve a member, of Ann's workspace: neither is an admin of its organization.
    await addMembership(ann.workspace.id, bob.user.userId, "admin");
    const eve = await signInUser("eve");
    await addMembership(ann.workspace.id, eve.userId, "member");
    const before = await workspaceCount();
    const unknown = {
      status: 404,
      body: { error: { code: "not_found", message: expect.any(String) } },
    };
    const answers = [];
    for (const [user, organizationId] of [
      [bob.user, ann.organizationId],
      [eve, ann.organizationId],
      [bob.user, `org_unknown${crypto.randomUUID().slice(0, 8)}`],
      // A workspace's ID is not its organization's.
      [ann.user, ann.workspace.id],
      [bob.user, bob.workspace.id],
    ] as const) {
      const refused = await createWorkspace(user, { name: "Into theirs", organizationId });
      expect(refused).toEqual(unknown);
      answers.push(refused.body);
    }
    // One answer for an organization that exists and one that does not: nothing tells them apart.
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(JSON.stringify(answers)).not.toContain(ann.organizationId);
    expect(await workspaceCount()).toBe(before);
    expect((await asUser(ann.user, "GET", "/api/organizations")).body.organizations).toEqual([
      expect.objectContaining({ workspaces: [expect.objectContaining({ id: ann.workspace.id })] }),
    ]);
    expect(await organizationAdmins(ann.organizationId)).toEqual([ann.user.userId]);
  });

  it("replays the first call for its key, and answers conflict naming another organization", async () => {
    const ann = await organizationAdmin("ann");
    const other = await createWorkspace(ann.user, { name: "Other" });
    const request = { name: "Keyed", idempotencyKey: "k-1", organizationId: ann.organizationId };
    const first = await createWorkspace(ann.user, request);
    expect(first.status).toBe(200);
    expect(await createWorkspace(ann.user, request)).toEqual(first);
    // Without the organization, the key still names the first call.
    expect(await createWorkspace(ann.user, { name: "Keyed", idempotencyKey: "k-1" })).toEqual(
      first,
    );
    expect(
      await createWorkspace(ann.user, { ...request, organizationId: other.body.organizationId }),
    ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    const organizations = (await asUser(ann.user, "GET", "/api/organizations")).body
      .organizations as Array<{ id: string; workspaces: unknown[] }>;
    const sizes = Object.fromEntries(organizations.map((o) => [o.id, o.workspaces.length]));
    expect(sizes).toEqual({ [ann.organizationId]: 2, [other.body.organizationId]: 1 });
    // A retry once the creator is no longer an admin of the organization still answers the
    // workspace its first call created, of which she is still the admin.
    await env.CONTROL_DB.prepare(
      "DELETE FROM organization_admins WHERE organization_id = ? AND user_id = ?",
    )
      .bind(ann.organizationId, ann.user.userId)
      .run();
    expect(await createWorkspace(ann.user, request)).toEqual(first);
    // A new key is refused, as for anyone not an admin of it.
    expect(await createWorkspace(ann.user, { ...request, idempotencyKey: "k-2" })).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });

  it("answers workspace_limit_reached at the creator's cap, in an organization too", async () => {
    Object.assign(envOverrides, { MAX_WORKSPACES_PER_USER: "2" });
    const ann = await organizationAdmin("ann");
    const into = (name: string) =>
      createWorkspace(ann.user, { name, organizationId: ann.organizationId });
    expect((await into("Second")).status).toBe(200);
    expect(await into("Third")).toMatchObject({
      body: { error: { code: "workspace_limit_reached" } },
    });
  });
});

describe("a workspace created in an organization whose workspaces are closed or purged", () => {
  it("is created beside a closed workspace, and outlives that workspace's purge", async () => {
    const ann = await organizationAdmin("ann");
    expect((await operator("POST", `/operator/workspaces/${ann.workspace.id}/close`)).status).toBe(
      200,
    );
    const beside = await createWorkspace(ann.user, {
      name: "Beside",
      organizationId: ann.organizationId,
    });
    expect(beside.status).toBe(200);
    expect((await asUser(ann.user, "GET", "/api/workspaces")).body.workspaces).toEqual([
      expect.objectContaining({ id: beside.body.id }),
    ]);

    clock.advance(7 * DAY_MS);
    expect(await operator("DELETE", `/operator/workspaces/${ann.workspace.id}`)).toMatchObject({
      status: 200,
      body: { purged: true },
    });
    expect(await rowsOf(ann.workspace.id)).toEqual({
      workspaces: [],
      links: [],
      memberships: [],
      projects: [],
    });
    expect(await rowsOf(beside.body.id)).toEqual({
      workspaces: [{ id: beside.body.id }],
      links: [{ organization_id: ann.organizationId }],
      memberships: [{ user_id: ann.user.userId, role: "admin" }],
      projects: [{ id: beside.body.projectId }],
    });
    expect((await asUser(ann.user, "GET", "/api/organizations")).body.organizations).toEqual([
      {
        id: ann.organizationId,
        // Named after its first workspace, which its purge does not rename.
        name: "ann's",
        createdAt: expect.any(Number),
        workspaces: [{ id: beside.body.id, name: "Beside", closed: false }],
      },
    ]);
  });

  it("is created while the organization's only workspace is being purged, and once it has none", async () => {
    const ann = await organizationAdmin("ann");
    await operator("POST", `/operator/workspaces/${ann.workspace.id}/close`);
    // The purge has started, which the operator's purge records first (ADR 0064); set directly,
    // as the rest of the purge needs the grace period to pass.
    await env.CONTROL_DB.prepare("UPDATE workspaces SET purge_started_at = ? WHERE id = ?")
      .bind(clock.now(), ann.workspace.id)
      .run();
    const during = await createWorkspace(ann.user, {
      name: "During",
      organizationId: ann.organizationId,
    });
    expect(during).toMatchObject({ status: 200, body: { organizationId: ann.organizationId } });

    const bob = await organizationAdmin("bob");
    await operator("POST", `/operator/workspaces/${bob.workspace.id}/close`);
    clock.advance(7 * DAY_MS);
    expect(await operator("DELETE", `/operator/workspaces/${bob.workspace.id}`)).toMatchObject({
      status: 200,
      body: { purged: true },
    });
    // Bob's organization has no workspace and still has Bob as its admin (ADR 0068).
    expect((await asUser(bob.user, "GET", "/api/organizations")).body.organizations).toEqual([
      { id: bob.organizationId, name: "bob's", createdAt: expect.any(Number), workspaces: [] },
    ]);
    // Signed in again: the session from before the grace period has expired by the test clock.
    const again = await signInUser("bob", bob.user.email);
    const after = await createWorkspace(again, {
      name: "After",
      organizationId: bob.organizationId,
    });
    expect(after).toMatchObject({ status: 200, body: { organizationId: bob.organizationId } });
    expect(await organizationAdmins(bob.organizationId)).toEqual([bob.user.userId]);
  });
});

describe("the members and invitations of a workspace created in an organization", () => {
  it("are its own: no other admin of the organization, member, or invitation of a sibling", async () => {
    const ann = await organizationAdmin("ann");
    // A member of Ann's first workspace, and an invitation pending there.
    const mia = await signInUser("mia");
    await addMembership(ann.workspace.id, mia.userId, "admin");
    const invited = await asUser(ann.user, "POST", "/api/workspace/invitations", {
      workspace: ann.workspace.id,
      body: { email: "pending@example.test", role: "member" },
    });
    expect(invited.status).toBe(200);
    // A second admin of the organization, whom only the operator can add today.
    const zoe = await signInUser("zoe");
    await env.CONTROL_DB.prepare(
      "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, 0)",
    )
      .bind(ann.organizationId, zoe.userId)
      .run();

    const second = await createWorkspace(ann.user, {
      name: "Second",
      organizationId: ann.organizationId,
    });
    expect(second.status).toBe(200);
    const id = second.body.id as string;
    const members = await asUser(ann.user, "GET", "/api/workspace/members", { workspace: id });
    expect(members.body.members).toEqual([
      expect.objectContaining({ userId: ann.user.userId, role: "admin" }),
    ]);
    expect(
      (await asUser(ann.user, "GET", "/api/workspace/invitations", { workspace: id })).body,
    ).toEqual({ invitations: [] });
    // Neither Mia nor Zoe reaches it.
    for (const user of [mia, zoe]) {
      expect(await asUser(user, "GET", "/api/workspace", { workspace: id })).toMatchObject({
        status: 404,
      });
    }
    // Zoe, an admin of the organization, may add a workspace to it, and is its only member.
    const zoes = await createWorkspace(zoe, { name: "Zoe's", organizationId: ann.organizationId });
    expect(zoes.status).toBe(200);
    expect(
      (await asUser(zoe, "GET", "/api/workspace/members", { workspace: zoes.body.id })).body
        .members,
    ).toEqual([expect.objectContaining({ userId: zoe.userId, role: "admin" })]);
    expect(
      await asUser(ann.user, "GET", "/api/workspace", { workspace: zoes.body.id }),
    ).toMatchObject({ status: 404 });
    expect(await organizationAdmins(ann.organizationId)).toEqual(
      [ann.user.userId, zoe.userId].sort(),
    );
  });

  it("invite into the new workspace only: a joiner becomes neither an organization admin nor a sibling's member", async () => {
    const ann = await organizationAdmin("ann");
    const second = await createWorkspace(ann.user, {
      name: "Second",
      organizationId: ann.organizationId,
    });
    const id = second.body.id as string;
    const leo = await signInUser("leo");
    await addMembership(id, leo.userId, "member");
    expect((await asUser(leo, "GET", "/api/workspace", { workspace: id })).status).toBe(200);
    expect(
      await asUser(leo, "GET", "/api/workspace", { workspace: ann.workspace.id }),
    ).toMatchObject({ status: 404 });
    expect((await asUser(leo, "GET", "/api/organizations")).body).toEqual({ organizations: [] });
    // A member of the new workspace cannot add another one to the organization.
    expect(
      await createWorkspace(leo, { name: "Leo's", organizationId: ann.organizationId }),
    ).toMatchObject({ status: 404 });
  });
});

describe("the budget of a workspace created in an organization", () => {
  const budget = () =>
    createDurableObjectWorkspaceBudget(env.TEST_WORKSPACE_BUDGET, async (workspaceId) => {
      const row = await env.CONTROL_DB.prepare(
        "SELECT organization_id FROM organization_workspaces WHERE workspace_id = ?",
      )
        .bind(workspaceId)
        .first<{ organization_id: string }>();
      return row?.organization_id ?? null;
    });

  it("is the organization's: its project draws the shared allowance, then the shared credits", async () => {
    Object.assign(envOverrides, cloudModeTestEnv);
    budgetBound.current = true;
    clock.set(Date.UTC(2031, 10, 10));
    const ann = await organizationAdmin("ann");
    const second = await createWorkspace(ann.user, {
      name: "Second",
      organizationId: ann.organizationId,
    });
    expect(second.status).toBe(200);
    const secondId = second.body.id as string;
    // The operator's allowance is the organization's, set by the organization for both workspaces.
    expect(
      (
        await operator("PUT", `/operator/organizations/${ann.organizationId}/email-allowance`, {
          allowance: 30,
        })
      ).body,
    ).toMatchObject({
      workspaceIds: [ann.workspace.id, secondId].sort(),
      push: "pushed",
    });
    // Credits are the organization's too (ADR 0068, amendment of 2026-11-29), for both workspaces.
    const granted = await operator(
      "POST",
      `/operator/organizations/${ann.organizationId}/credits`,
      { idempotencyKey: "k", amount: 7 },
    );
    expect(granted.body).toMatchObject({
      creditGrant: { organizationId: ann.organizationId },
      push: "pushed",
    });
    const balance = await budget().balance(ann.organizationId);
    expect(balance).toMatchObject({
      allowance: { source: "operator", emails: 30, left: 30 },
      credits: { left: 7 },
    });

    // Both workspaces' projects draw on that one allowance.
    const leased = [];
    for (const [workspaceId, projectId] of [
      [secondId, second.body.projectId as string],
      [ann.workspace.id, ann.workspace.projectId],
    ] as const) {
      const lease = await budget().requestLease(
        scopeForTest(workspaceId, projectId),
        `lease-${projectId}`,
      );
      expect(lease).toMatchObject({ outcome: "granted", grant: { source: { kind: "allowance" } } });
      leased.push(lease.outcome === "granted" ? lease.grant.amount : 0);
    }
    const after = await budget().balance(ann.organizationId);
    expect(after.allowance?.left).toBe(30 - leased[0]! - leased[1]!);
    expect(after).toMatchObject({ allowance: { left: 0 }, credits: { left: 7 } });
    // With the allowance spent, the first workspace's project draws the organization's credits,
    // which the operator granted with no workspace named.
    const fromCredits = await budget().requestLease(
      scopeForTest(ann.workspace.id, ann.workspace.projectId),
      "lease-after-allowance",
    );
    expect(fromCredits).toMatchObject({
      outcome: "granted",
      grant: {
        amount: 7,
        source: { kind: "credit", creditGrantId: granted.body.creditGrant.id },
      },
    });
    expect((await budget().balance(ann.organizationId)).credits).toEqual({ left: 0 });
  });
});

describe("organizations.rename", () => {
  const rename = (user: SessionUser, organizationId: string, body: Record<string, unknown>) =>
    asUser(user, "PUT", "/api/organization/name", {
      body,
      headers: { "Customer-Lite-Organization": organizationId },
    });

  it("renames the organization for its admin, which organizations.list then names", async () => {
    const ann = await organizationAdmin("ann");
    expect(await rename(ann.user, ann.organizationId, { name: "Ann Inc" })).toEqual({
      status: 200,
      body: { id: ann.organizationId, name: "Ann Inc" },
    });
    const [listed] = (await asUser(ann.user, "GET", "/api/organizations")).body
      .organizations as Array<{ name: string; workspaces: Array<{ name: string }> }>;
    expect(listed!.name).toBe("Ann Inc");
    // The workspace keeps its own name.
    expect(listed!.workspaces.map((w) => w.name)).toEqual(["ann's"]);
  });

  it("answers not_found alike to a workspace admin who is not the organization's admin, and for an unknown one", async () => {
    const ann = await organizationAdmin("ann");
    const bob = await signInUser("bob");
    await addMembership(ann.workspace.id, bob.userId, "admin");
    const answers = [
      await rename(bob, ann.organizationId, { name: "Bob's now" }),
      await rename(bob, "org_unknown", { name: "Bob's now" }),
    ];
    for (const answer of answers) expect(answer).toMatchObject({ status: 404 });
    expect(answers[0]!.body).toEqual(answers[1]!.body);
    const [listed] = (await asUser(ann.user, "GET", "/api/organizations")).body
      .organizations as Array<{ name: string }>;
    expect(listed!.name).toBe("ann's");
  });

  it("refuses an empty name with the field named", async () => {
    const ann = await organizationAdmin("ann");
    expect(await rename(ann.user, ann.organizationId, { name: " " })).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error", issues: [{ path: "name" }] } },
    });
  });
});
