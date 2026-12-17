// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1SenderSetupStore,
  createDurableObjectProjectExecutor,
} from "@customer-lite/adapter-cloudflare";
import {
  apiActions,
  mcpToolName,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
  type ProjectCommands,
} from "@customer-lite/core";
import { scopeForTest } from "@customer-lite/core/testing";
import { env, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  activate,
  api,
  callAction,
  mcp,
  seedIsolationFixture,
  signupWorkflow,
  type TestProject,
} from "./fixture";
import { addMembership, applySessionEnv, asUser, signInUser, type SessionUser } from "./session";
import { envOverrides } from "./worker";

// Workspaces and the session principal on the Worker (ADR 0041): a signed-in
// user creates and lists workspaces and reads the one its header selects; no
// project key, MCP call, or other user reaches them.

const sessionOnly = apiActions.filter((a) => a.principal === "user");
/** Inputs a session would be allowed to send, so a refusal is the principal's, not validation's. */
const validInputs: Record<string, Record<string, unknown>> = {
  "workspaces.create": { name: "By key" },
  "members.add": { email: "by-key@example.test", role: "admin" },
  "members.setRole": { userId: "usr_any", role: "admin" },
  "members.remove": { userId: "usr_any" },
  "apiKeys.revoke": { id: "key_any" },
  "workspaces.setSendApproval": { required: false },
  "credits.checkout": { packs: 1 },
  "grants.revoke": { id: "grt_any" },
  "invitations.create": { email: "by-key@example.test", role: "member" },
  "invitations.revoke": { invitationId: "inv_any" },
  "invitations.accept": { token: "cl_inv_any" },
};

let ann: SessionUser;
let bob: SessionUser;
let annWorkspace: { id: string; projectId: string };
let bobWorkspace: { id: string; projectId: string };

/**
 * A workspace as workspaces.list gives it: without the project, tracking, and organization create
 * answered with.
 */
const listed = ({
  projectId: _project,
  tracking: _tracking,
  organizationId: _organization,
  ...workspace
}: Record<string, unknown>) => workspace;

/** The projects of a workspace, read from the control plane. */
async function projectRows(workspace: string): Promise<string[]> {
  const { results } = await env.CONTROL_DB.prepare("SELECT id FROM projects WHERE workspace_id = ?")
    .bind(workspace)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}
let p1: TestProject;
let p3: TestProject;

beforeEach(applySessionEnv);

beforeAll(async () => {
  ({ p1, p3 } = await seedIsolationFixture());
  [ann, bob] = [await signInUser("ann"), await signInUser("bob")];
  const created = await asUser(ann, "POST", "/api/workspaces", { body: { name: "Ann's team" } });
  expect(created.status).toBe(200);
  annWorkspace = created.body;
  bobWorkspace = (await asUser(bob, "POST", "/api/workspaces", { body: { name: "Bob's" } })).body;
});

describe("workspaces as a signed-in user", () => {
  it("creates a workspace with the caller as its admin, and lists and gets it", async () => {
    expect(annWorkspace).toEqual({
      id: expect.stringMatching(/^wsp_/),
      name: "Ann's team",
      role: "admin",
      createdAt: expect.any(Number),
      // Off by default (ADR 0044, ADR 0060).
      sendApprovalRequired: false,
      projectId: expect.stringMatching(/^prj_/),
      // The creating action shows the new project's tracking, on by default (ADR 0046).
      tracking: { opens: true, clicks: true },
      // Its own new organization (ADR 0068).
      organizationId: expect.stringMatching(/^org_/),
    });
    expect((await asUser(ann, "GET", "/api/workspaces")).body).toEqual({
      workspaces: [listed(annWorkspace)],
    });
    const got = await asUser(ann, "GET", "/api/workspace", { workspace: annWorkspace.id });
    expect(got).toEqual({
      status: 200,
      body: {
        id: annWorkspace.id,
        name: "Ann's team",
        createdAt: expect.any(Number),
        sendApprovalRequired: false,
      },
    });
  });

  it("creates the workspace's one project with it, which the project actions reach", async () => {
    const { id, projectId } = annWorkspace;
    expect(await projectRows(id)).toEqual([projectId]);
    expect(await asUser(ann, "GET", "/api/workspace/projects", { workspace: id })).toEqual({
      status: 200,
      body: {
        projects: [
          { id: projectId, createdAt: expect.any(Number), tracking: { opens: true, clicks: true } },
        ],
      },
    });
    expect((await asUser(ann, "GET", "/api/metrics", { project: projectId })).status).toBe(200);
    // It is the workspace's one project, so projects.create has nothing left to create.
    expect(
      await asUser(ann, "POST", "/api/workspace/projects", { workspace: id, body: {} }),
    ).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(await projectRows(id)).toEqual([projectId]);
  });

  it("gives the new project's store the workspace's sender setup (ADR 0035)", async () => {
    const { id, projectId } = annWorkspace;
    const replica = await createD1SenderSetupStore(env.CONTROL_DB).replicaOf(id);
    expect(replica!.version).toBeGreaterThan(0);
    // The store already holds this version: only workspaces.create can have written it.
    const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);
    expect(
      await executor.execute(scopeForTest(id, projectId), "replaceSenderReplica", replica!),
    ).toEqual({ applied: false });
  });

  it("needs the workspace header to get a workspace", async () => {
    expect(await asUser(ann, "GET", "/api/workspace")).toMatchObject({
      status: 400,
      body: { error: { code: "validation_error" } },
    });
  });

  it("returns the first workspace for a repeated idempotency key", async () => {
    const carl = await signInUser("carl");
    const body = { name: "Retried", idempotencyKey: "create-once" };
    const first = await asUser(carl, "POST", "/api/workspaces", { body });
    const again = await asUser(carl, "POST", "/api/workspaces", { body });
    expect(again).toEqual(first);
    expect((await asUser(carl, "GET", "/api/workspaces")).body.workspaces).toHaveLength(1);
    // The replay names the same project, and makes no second one.
    expect(await projectRows(first.body.id as string)).toEqual([first.body.projectId]);
  });

  it("answers conflict for a repeated key with another name, or after the creator left", async () => {
    const [erin, fay] = [await signInUser("erin"), await signInUser("fay")];
    const body = { name: "Keyed", idempotencyKey: "create-keyed" };
    const first = await asUser(erin, "POST", "/api/workspaces", { body });
    expect(first.status).toBe(200);
    const renamed = { ...body, name: "Renamed" };
    expect(await asUser(erin, "POST", "/api/workspaces", { body: renamed })).toMatchObject({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    const workspace = first.body.id as string;
    const members = "/api/workspace/members";
    await asUser(erin, "POST", members, { workspace, body: { email: fay.email, role: "admin" } });
    expect(
      (await asUser(fay, "POST", `${members}/${erin.userId}/remove`, { workspace })).status,
    ).toBe(200);
    const replayed = await asUser(erin, "POST", "/api/workspaces", { body });
    expect(replayed).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(JSON.stringify(replayed.body)).not.toContain(workspace);
    expect((await asUser(erin, "GET", "/api/workspaces")).body.workspaces).toEqual([]);
  });

  it("refuses a workspace over MAX_WORKSPACES_PER_USER with workspace_limit_reached", async () => {
    envOverrides.MAX_WORKSPACES_PER_USER = "2";
    const dee = await signInUser("dee");
    for (const name of ["One", "Two"]) {
      expect((await asUser(dee, "POST", "/api/workspaces", { body: { name } })).status).toBe(200);
    }
    expect(await asUser(dee, "POST", "/api/workspaces", { body: { name: "Three" } })).toMatchObject(
      { status: 422, body: { error: { code: "workspace_limit_reached" } } },
    );
    const names = (await asUser(dee, "GET", "/api/workspaces")).body.workspaces.map(
      (w: { name: string }) => w.name,
    );
    expect(names.sort()).toEqual(["One", "Two"]);
  });
});

describe("isolation: a user reaches only the workspaces it is a member of", () => {
  it("lists only the caller's workspaces", async () => {
    expect((await asUser(bob, "GET", "/api/workspaces")).body).toEqual({
      workspaces: [listed(bobWorkspace)],
    });
  });

  it("answers not_found for another user's new project, by its project header or its workspace's", async () => {
    expect(
      await asUser(ann, "GET", "/api/metrics", { project: bobWorkspace.projectId }),
    ).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(
      await asUser(ann, "GET", "/api/workspace/projects", { workspace: bobWorkspace.id }),
    ).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });

  it("answers not_found for another user's workspace, one without members, and an unknown one", async () => {
    for (const workspace of [bobWorkspace.id, p1.workspaceId, p3.workspaceId, "wsp_unknown"]) {
      expect(await asUser(ann, "GET", "/api/workspace", { workspace })).toEqual({
        status: 404,
        body: { error: { code: "not_found", message: "workspace not found" } },
      });
    }
  });

  it("answers not_found to a session naming a project of a workspace it is not a member of", async () => {
    expect(await asUser(ann, "GET", "/api/metrics", { project: p1.projectId })).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: "project not found" } },
    });
  });
});

// Send approval per workspace (ADR 0044, ADR 0060): off by default; only an admin's session
// turns it on or off, and activation follows it.
describe("the send approval setting", () => {
  const path = "/api/workspace/send-approval";
  let admin: SessionUser;
  let member: SessionUser;
  let project: TestProject;

  beforeAll(async () => {
    ({ p1: project } = await seedIsolationFixture());
    [admin, member] = [await signInUser("admin"), await signInUser("member")];
    await addMembership(project.workspaceId, admin.userId, "admin");
    await addMembership(project.workspaceId, member.userId, "member");
  });

  const set = (user: SessionUser, required: boolean) =>
    asUser(user, "PUT", path, { body: { required }, workspace: project.workspaceId });

  it("is off by default, so a sending version goes live on the confirmed call", async () => {
    expect(await api(project, "PUT", "/api/workflows/off", signupWorkflow)).toMatchObject({
      status: 200,
    });
    expect(await activate(project, "off")).toMatchObject({
      status: 200,
      body: { status: "active", liveVersion: 1, sendApproval: null },
    });
  });

  it("an admin turns it on, and the next sending version waits for approval; off again, it goes live and the approval is cancelled", async () => {
    expect(await set(admin, true)).toMatchObject({
      status: 200,
      body: { id: project.workspaceId, sendApprovalRequired: true },
    });
    expect(
      await asUser(admin, "GET", "/api/workspace", { workspace: project.workspaceId }),
    ).toMatchObject({ body: { sendApprovalRequired: true } });
    // Setting the current value changes nothing.
    expect(await set(admin, true)).toMatchObject({
      status: 200,
      body: { sendApprovalRequired: true },
    });
    expect(await api(project, "PUT", "/api/workflows/on", signupWorkflow)).toMatchObject({
      status: 200,
    });
    const pending = await activate(project, "on");
    expect(pending).toMatchObject({
      status: 200,
      body: { status: "draft", liveVersion: null, sendApproval: { status: "pending" } },
    });

    expect(await set(admin, false)).toMatchObject({ body: { sendApprovalRequired: false } });
    expect(await activate(project, "on")).toMatchObject({
      status: 200,
      body: { status: "active", liveVersion: 1, sendApproval: null },
    });
    expect(
      await api(project, "GET", `/api/send-approvals/${pending.body.sendApproval.id}`),
    ).toMatchObject({ status: 200, body: { status: "cancelled" } });

    const changes = await asUser(admin, "GET", "/api/changes", {
      project: project.projectId,
    });
    // One change each way; setting the current value recorded none. Both are at the same
    // test-clock time, so they are compared in a fixed order.
    type Change = { kind: string; required: boolean; by: unknown };
    const settings = (changes.body.changes as Change[])
      .filter((c) => c.kind === "send_approval_setting_changed")
      .map(({ required, by }) => ({ required, by }))
      .sort((a, b) => Number(a.required) - Number(b.required));
    const by = { kind: "user", id: admin.userId };
    expect(settings).toEqual([
      { required: false, by },
      { required: true, by },
    ]);
  });

  it("refuses a member's session, and a project key on REST and MCP, in both directions", async () => {
    // From each value, so a refusal that changed it would show.
    for (const required of [true, false]) {
      expect(await set(admin, !required)).toMatchObject({ status: 200 });
      expect(await set(member, required)).toMatchObject({
        status: 403,
        body: { error: { code: "forbidden" } },
      });
      for (const surface of ["rest", "mcp"] as const) {
        expect(
          await callAction(surface, project, "workspaces.setSendApproval", { required }),
        ).toMatchObject({ ok: false, body: { error: { code: "forbidden" } } });
      }
      expect(
        await asUser(admin, "GET", "/api/workspace", { workspace: project.workspaceId }),
      ).toMatchObject({ body: { sendApprovalRequired: !required } });
    }
    expect(await set(admin, false)).toMatchObject({ status: 200 });
  });

  it("answers not_found to an admin of another workspace", async () => {
    const other = await signInUser("other");
    expect(await set(other, true)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });
});

describe("session-only actions refuse project keys and MCP", () => {
  for (const action of sessionOnly) {
    for (const surface of ["rest", "mcp"] as const) {
      it(`${surface} ${action.name}: forbidden with a project key`, async () => {
        const input = validInputs[action.name] ?? {};
        const result = await callAction(surface, p1, action.name, input);
        expect(result).toMatchObject({ ok: false, body: { error: { code: "forbidden" } } });
      });
    }
  }

  it("leaves no workspace made by a key in the control plane", async () => {
    const row = await env.CONTROL_DB.prepare("SELECT count(*) AS n FROM workspaces WHERE name = ?")
      .bind("By key")
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it("never accepts the session cookie on /mcp", async () => {
    const response = await SELF.fetch("https://api.test/mcp", {
      method: "POST",
      headers: {
        cookie: ann.cookie,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "workspaces_list", arguments: {} },
      }),
    });
    expect(response.status).toBe(401);
  });

  it("describes each one as needing a signed-in user in the MCP tool list", async () => {
    const tools = (await mcp(p1, "tools/list")).body.result.tools as Array<{
      name: string;
      description: string;
    }>;
    for (const action of sessionOnly) {
      const tool = tools.find((t) => t.name === mcpToolName(action));
      expect(tool?.description, action.name).toContain("Needs a signed-in user's session");
    }
  });
});

// The registry CSRF test of ADR 0040: every write a session can make. Carol is an
// admin of p3's workspace and names it and p3 in the headers, so each write would
// pass the principal, project, and role checks: only the CSRF rule refuses it.
describe("the CSRF rule on every session write", () => {
  let carol: SessionUser;
  beforeAll(async () => {
    carol = await signInUser("carol");
    await addMembership(p3.workspaceId, carol.userId, "admin");
  });

  for (const action of apiActions.filter((a) => a.method !== "GET")) {
    const path = action.path.replace(/:[A-Za-z0-9_]+/g, "csrf-probe");
    it(`${action.name}: a foreign or missing Origin answers 403, a form body 415`, async () => {
      const before = (await asUser(carol, "GET", "/api/workspaces")).body;
      const headers = { [WORKSPACE_HEADER]: p3.workspaceId, [PROJECT_HEADER]: p3.projectId };
      const foreign = await asUser(carol, action.method, path, {
        body: { name: "Forged" },
        headers: { ...headers, origin: "https://evil.test" },
      });
      // The CSRF rule refused it, not the principal check that project actions would also fail.
      const csrf = (code: string) => ({
        error: { code, message: expect.stringMatching(/^CSRF: /) },
      });
      expect(foreign).toMatchObject({ status: 403, body: csrf("forbidden") });
      const response = await SELF.fetch(`https://api.test${path}`, {
        method: action.method,
        headers: { ...headers, cookie: carol.cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "No origin" }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject(csrf("forbidden"));
      const form = await SELF.fetch(`https://api.test${path}`, {
        method: action.method,
        headers: {
          ...headers,
          cookie: carol.cookie,
          origin: "https://api.test",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "name=Form",
      });
      expect(form.status).toBe(415);
      expect(await form.json()).toMatchObject(csrf("unsupported_media_type"));
      expect((await asUser(carol, "GET", "/api/workspaces")).body).toEqual(before);
    });
  }
});
