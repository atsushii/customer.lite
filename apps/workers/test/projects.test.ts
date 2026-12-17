// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { operator, signupWorkflow } from "./fixture";
import { applySessionEnv, asUser, signInUser, type SessionUser } from "./session";

// A workspace's projects on the Worker (ADR 0041). workspaces.create makes a
// workspace's one project with it (workspaces.test.ts); here an admin's session
// creates the project of a workspace made before that, which the project
// actions then reach with the Customer-Lite-Project header; every member lists
// them; no one reaches another workspace's projects. workspaces.test.ts and
// the acceptance suite's isolation run check that keys and MCP get forbidden. Each test makes its
// own users and workspaces.

beforeEach(applySessionEnv);

const createProject = (user: SessionUser, workspace: string, body: unknown = {}) =>
  asUser(user, "POST", "/api/workspace/projects", { workspace, body });
const listProjects = (user: SessionUser, workspace: string) =>
  asUser(user, "GET", "/api/workspace/projects", { workspace });

/**
 * A workspace with no project, as workspaces.create made them before it made the
 * project too, with a new admin, and a member added by them.
 */
async function team() {
  const admin = await signInUser("admin");
  const member = await signInUser("member");
  const id = `wsp_older_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare(
      "INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, 'Team', ?, ?)",
    ).bind(id, admin.userId, Date.now()),
    env.CONTROL_DB.prepare(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)",
    ).bind(id, admin.userId, Date.now()),
  ]);
  const added = await asUser(admin, "POST", "/api/workspace/members", {
    workspace: id,
    body: { email: member.email, role: "member" },
  });
  expect(added.status).toBe(200);
  return { id, admin, member };
}

/** The projects of a workspace, read from the control plane. */
async function projectRows(workspace: string): Promise<string[]> {
  const { results } = await env.CONTROL_DB.prepare("SELECT id FROM projects WHERE workspace_id = ?")
    .bind(workspace)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

const notFound = {
  status: 404,
  body: { error: { code: "not_found", message: "workspace not found" } },
};

describe("an admin creates the workspace's project", () => {
  it("creates it, and every member lists it", async () => {
    const { id, admin, member } = await team();
    const created = await createProject(admin, id);
    expect(created).toEqual({
      status: 200,
      body: {
        id: expect.stringMatching(/^prj_/),
        createdAt: expect.any(Number),
        // The creating action shows the tracking choice, on by default (ADR 0046).
        tracking: { opens: true, clicks: true },
      },
    });
    expect(await listProjects(member, id)).toEqual({
      status: 200,
      body: { projects: [created.body] },
    });
    expect(await projectRows(id)).toEqual([created.body.id]);
  });

  it("answers conflict for a second project, and returns the first for a repeated key", async () => {
    const { id, admin } = await team();
    const first = await createProject(admin, id, { idempotencyKey: "create-once" });
    expect(first.status).toBe(200);
    expect(await createProject(admin, id, { idempotencyKey: "create-once" })).toEqual(first);
    expect(await createProject(admin, id)).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect(await projectRows(id)).toEqual([first.body.id]);
  });

  it("refuses a member with forbidden, and creates nothing", async () => {
    const { id, member } = await team();
    expect(await createProject(member, id)).toMatchObject({
      status: 403,
      body: { error: { code: "forbidden" } },
    });
    expect(await projectRows(id)).toEqual([]);
  });

  it("makes a project the project actions reach with the project header", async () => {
    const { id, admin, member } = await team();
    const project = (await createProject(admin, id)).body.id as string;
    const body = { email: "first@example.test", attributes: { plan: "trial" } };
    const put = await asUser(member, "PUT", "/api/customers/first", { project, body });
    expect(put).toMatchObject({ status: 200, body: { id: "first", ...body } });
    expect(await asUser(member, "GET", "/api/customers/first", { project })).toMatchObject({
      status: 200,
      body,
    });
  });

  it("gives the new project's store the workspace's verified sending domains", async () => {
    const { id, admin } = await team();
    const verified = await operator(
      "PUT",
      `/operator/workspaces/${id}/sending-domains/example.test`,
      { status: "verified" },
    );
    expect(verified.status).toBe(200);
    // Created after the domain was verified: only its creation can have given it the replica.
    const project = (await createProject(admin, id)).body.id as string;
    const workflow = { ...signupWorkflow, name: "Sends from a verified domain" };
    const put = await asUser(admin, "PUT", "/api/workflows/welcome", { project, body: workflow });
    expect(put.status).toBe(200);
    const activate = "/api/workflows/welcome/activate";
    const preview = await asUser(admin, "POST", activate, { project });
    expect(preview).toMatchObject({ status: 200, body: { status: "confirmation_required" } });
    const confirmation = preview.body.confirmation.token as string;
    const activated = await asUser(admin, "POST", activate, { project, body: { confirmation } });
    expect(activated).toMatchObject({
      status: 200,
      body: { status: "done", result: { status: "active", liveVersion: 1, sendApproval: null } },
    });
  });
});

describe("a project's tracking (ADR 0046)", () => {
  const setTracking = (user: SessionUser, project: string, body: unknown) =>
    asUser(user, "PUT", "/api/project/tracking", { project, body });

  it("lets an admin change it, and every member lists the project with it", async () => {
    const { id, admin, member } = await team();
    const project = (await createProject(admin, id)).body.id as string;
    const tracking = { opens: false, clicks: true };
    expect(await setTracking(admin, project, tracking)).toEqual({
      status: 200,
      body: { projectId: project, tracking },
    });
    expect(await listProjects(member, id)).toMatchObject({
      status: 200,
      body: { projects: [{ id: project, tracking }] },
    });
    expect(await asUser(member, "GET", "/api/project/tracking", { project })).toEqual({
      status: 200,
      body: { projectId: project, tracking },
    });
  });

  it("refuses a member with forbidden, and changes nothing", async () => {
    const { id, admin, member } = await team();
    const project = (await createProject(admin, id)).body.id as string;
    expect(await setTracking(member, project, { opens: false, clicks: false })).toMatchObject({
      status: 403,
      body: { error: { code: "forbidden" } },
    });
    expect((await listProjects(member, id)).body).toMatchObject({
      projects: [{ tracking: { opens: true, clicks: true } }],
    });
  });

  it("keeps each project's tracking to itself", async () => {
    const ours = await team();
    const theirs = await team();
    const ourProject = (await createProject(ours.admin, ours.id)).body.id as string;
    const theirProject = (await createProject(theirs.admin, theirs.id)).body.id as string;
    expect(
      await setTracking(ours.admin, theirProject, { opens: false, clicks: false }),
    ).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(
      (await setTracking(ours.admin, ourProject, { opens: false, clicks: false })).status,
    ).toBe(200);
    expect((await listProjects(theirs.admin, theirs.id)).body).toMatchObject({
      projects: [{ id: theirProject, tracking: { opens: true, clicks: true } }],
    });
  });
});

describe("isolation: no one reaches another workspace's projects", () => {
  it("answers not_found to a non-member for both actions, and creates nothing", async () => {
    const ours = await team();
    const theirs = await team();
    const theirProject = (await createProject(theirs.admin, theirs.id)).body.id as string;
    expect(await createProject(ours.admin, theirs.id)).toEqual(notFound);
    expect(await listProjects(ours.admin, theirs.id)).toEqual(notFound);
    expect(await projectRows(theirs.id)).toEqual([theirProject]);
    expect((await listProjects(ours.admin, ours.id)).body).toEqual({ projects: [] });
  });

  it("needs the workspace header", async () => {
    const { admin } = await team();
    expect(await asUser(admin, "GET", "/api/workspace/projects")).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error" } },
    });
  });
});
