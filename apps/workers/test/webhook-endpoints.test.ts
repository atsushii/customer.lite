// SPDX-License-Identifier: AGPL-3.0-only
import { actions, mcpToolName } from "@customer-lite/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, callAction, mcp, type TestProject } from "./fixture";
import { applyGrantEnv, grantFor } from "./grants";
import { asUser, callActionAsUser, signInUser } from "./session";
import { envOverrides } from "./worker";

// A project's webhook endpoints on the Worker (ADR 0059). Only the admin role with the admin
// scope reaches them, listing included, because a URL can be a credential. The signing secret is
// in the response that creates or rotates it and nowhere else, logs included. The contract suite
// in testing/contracts runs the actions' behaviour; the acceptance suite's isolation run runs other projects'.

beforeEach(applyGrantEnv);
afterEach(() => vi.restoreAllMocks());

const webhookActions = actions.filter(
  (a) => a.kind === "api" && a.name.startsWith("webhookEndpoints."),
);

/** A new workspace with an admin and a member, its project, and an admin's secret key on it. */
async function team() {
  const admin = await signInUser("hook-admin");
  const member = await signInUser("hook-member");
  const created = await asUser(admin, "POST", "/api/workspaces", { body: { name: "Hooks" } });
  const { id: workspaceId, projectId } = created.body as { id: string; projectId: string };
  const added = await asUser(admin, "POST", "/api/workspace/members", {
    workspace: workspaceId,
    body: { email: member.email, role: "member" },
  });
  expect(added.status).toBe(200);
  const key = await asUser(admin, "POST", "/api/api-keys", { project: projectId, body: {} });
  const project: TestProject = {
    workspaceId,
    projectId,
    apiKey: key.body.secret as string,
    keyId: (key.body.key as { id: string }).id,
  };
  return { project, admin, member };
}

const endpoint = { name: "Warehouse", url: "https://hooks.example.test/in" };

/** A valid input for each action, naming `id` where it takes one. */
const inputOf = (name: string, id: string): Record<string, unknown> =>
  ({
    "webhookEndpoints.create": endpoint,
    "webhookEndpoints.list": {},
    "webhookEndpoints.update": { id, enabled: false },
  })[name] ?? { id };

describe("webhook endpoints on the Worker", () => {
  it("has the seven actions of ADR 0059 on REST and MCP", async () => {
    expect(webhookActions.map((a) => a.name).sort()).toEqual(
      ["create", "delete", "get", "list", "rotateSecret", "test", "update"].map(
        (name) => `webhookEndpoints.${name}`,
      ),
    );
    const { project } = await team();
    const listed = await mcp(project, "tools/list");
    const tools = listed.body.result.tools as Array<{ name: string; description: string }>;
    for (const action of webhookActions) {
      expect(tools.map((t) => t.name)).toContain(mcpToolName(action));
    }
    // The tools that return the secret tell the AI where it goes, and where it does not.
    for (const name of ["webhookEndpoints_create", "webhookEndpoints_rotateSecret"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.description).toContain("give it to the user, and repeat it nowhere else");
    }
  });

  it("refuses a member's session on every action, listing included", async () => {
    const { project, admin, member } = await team();
    const created = await callActionAsUser(
      admin,
      project.projectId,
      "webhookEndpoints.create",
      endpoint,
    );
    expect(created.ok).toBe(true);
    const id = (created.body as { endpoint: { id: string } }).endpoint.id;
    for (const action of webhookActions) {
      const result = await callActionAsUser(
        member,
        project.projectId,
        action.name,
        inputOf(action.name, id),
      );
      expect({ action: action.name, ...result }).toMatchObject({
        action: action.name,
        ok: false,
        body: { error: { code: "forbidden" } },
      });
    }
  });

  it("refuses a grant without the admin scope on every action, listing included", async () => {
    const { project, admin } = await team();
    const created = await callAction("rest", project, "webhookEndpoints.create", endpoint);
    const id = (created.body as { endpoint: { id: string } }).endpoint.id;
    const grant = await grantFor(admin, project, ["read", "write", "send"]);
    for (const action of webhookActions) {
      const result = await callAction("mcp", grant, action.name, inputOf(action.name, id));
      expect({ action: action.name, ...result }).toMatchObject({
        action: action.name,
        ok: false,
        body: { error: { code: "forbidden" } },
      });
    }
  });

  it("answers 401 to restricted (cl_rk_) and publishable (cl_pk_) credentials on every action", async () => {
    const { project } = await team();
    // Key-shaped values, not real keys: only secret keys authenticate API calls today. Once
    // restricted and publishable keys do, this becomes a case of their scopes and roles.
    for (const apiKey of [`cl_rk_${"a".repeat(43)}`, `cl_pk_${"b".repeat(43)}`]) {
      for (const action of webhookActions) {
        const path = action.path.replace(":id", "whk_none");
        const rest = await api(
          { apiKey },
          action.method,
          path,
          action.method === "GET" ? undefined : {},
        );
        expect({ action: action.name, status: rest.status }).toEqual({
          action: action.name,
          status: 401,
        });
        expect(JSON.stringify(rest.body)).not.toContain(project.projectId);
      }
      expect((await mcp({ apiKey }, "tools/list")).status).toBe(401);
    }
  });

  it("answers a replayed create with conflict naming the endpoint, on REST and MCP", async () => {
    const { project } = await team();
    const input = { ...endpoint, idempotencyKey: "hook-1" };
    const first = await callAction("rest", project, "webhookEndpoints.create", input);
    const id = (first.body as { endpoint: { id: string } }).endpoint.id;
    for (const surface of ["rest", "mcp"] as const) {
      const replay = await callAction(surface, project, "webhookEndpoints.create", input);
      expect(replay).toMatchObject({ ok: false, body: { error: { code: "conflict" } } });
      expect(replay.body.error.message).toContain(id);
      expect(JSON.stringify(replay.body)).not.toContain((first.body as { secret: string }).secret);
    }
  });

  it("refuses a URL on the installation's own hosts on create and update", async () => {
    const { project } = await team();
    const own = { ...endpoint, url: "https://api.test/hook" };
    const created = await callAction("rest", project, "webhookEndpoints.create", own);
    expect(created).toMatchObject({
      ok: false,
      body: { error: { code: "validation_error", issues: [{ path: "url" }] } },
    });
    const made = await callAction("rest", project, "webhookEndpoints.create", endpoint);
    const id = (made.body as { endpoint: { id: string } }).endpoint.id;
    const updated = await callAction("mcp", project, "webhookEndpoints.update", {
      id,
      url: own.url,
    });
    expect(updated).toMatchObject({ ok: false, body: { error: { code: "validation_error" } } });
  });

  it("shows the secret only where it is created or rotated", async () => {
    const { project } = await team();
    const created = await callAction("rest", project, "webhookEndpoints.create", endpoint);
    const { secret } = created.body as { secret: string };
    expect(secret).toMatch(/^cl_whsec_[A-Za-z0-9+/]{43}=$/);
    const id = (created.body as { endpoint: { id: string } }).endpoint.id;
    const rotated = await callAction("mcp", project, "webhookEndpoints.rotateSecret", { id });
    const next = (rotated.body as { secret: string }).secret;
    expect(next).not.toBe(secret);
    for (const [name, input] of [
      ["webhookEndpoints.list", {}],
      ["webhookEndpoints.get", { id }],
      ["webhookEndpoints.update", { id, name: "Billing" }],
      ["changes.list", {}],
    ] as const) {
      for (const surface of ["rest", "mcp"] as const) {
        const text = JSON.stringify(await callAction(surface, project, name, input));
        // The body of each secret, not only the whole: its last four are the only part shown.
        expect(text).not.toContain(secret.slice("cl_whsec_".length, -5));
        expect(text).not.toContain(next.slice("cl_whsec_".length, -5));
      }
    }
  });

  it.each([
    ["without SECRET_KEK_ID", { SECRET_KEK_ID: "" }],
    ["with SECRET_KEK_ID naming no key", { SECRET_KEK_ID: "missing" }],
  ])(
    "answers webhooks_unavailable to create, rotateSecret, and test %s, and still lists",
    async (_, setting) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { project } = await team();
      const made = await callAction("rest", project, "webhookEndpoints.create", endpoint);
      const id = (made.body as { endpoint: { id: string } }).endpoint.id;
      Object.assign(envOverrides, setting);
      for (const [name, input] of [
        ["webhookEndpoints.create", endpoint],
        ["webhookEndpoints.rotateSecret", { id }],
        ["webhookEndpoints.test", { id }],
      ] as const) {
        const result = await callAction("rest", project, name, input);
        expect(result).toMatchObject({
          ok: false,
          body: { error: { code: "webhooks_unavailable" } },
        });
      }
      const listed = await callAction("rest", project, "webhookEndpoints.list");
      expect(listed.body.webhookEndpoints).toHaveLength(1);
    },
  );
});
