// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { ORGANIZATION_HEADER } from "../src/organization-header";
import { PROJECT_HEADER } from "../src/project-header";
import { WORKSPACE_HEADER } from "../src/workspace-header";
import { createApiWorkspacesClient } from "../src/workspaces/api-workspaces-client";
import { workspacesErrorCode } from "../src/workspaces/workspaces-client";

interface Sent {
  method: string;
  path: string;
  workspace: string | undefined;
  project?: string;
  body: unknown;
}

/** A client whose fetch records each request and answers `answer` with 200. */
function recording(answer: unknown) {
  const sent: Sent[] = [];
  const client = createApiWorkspacesClient({
    fetch: async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sent.push({
        method: init?.method ?? "GET",
        path: String(input),
        workspace: headers[WORKSPACE_HEADER],
        ...(headers[PROJECT_HEADER] === undefined ? {} : { project: headers[PROJECT_HEADER] }),
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      return new Response(JSON.stringify(answer), { status: 200 });
    },
  });
  return { client, sent };
}

describe("the workspace actions on the API", () => {
  it("lists and creates workspaces with no workspace header", async () => {
    const { client, sent } = recording({ workspaces: [] });
    await client.listWorkspaces();
    await client.createWorkspace("Acme", "key-1").catch(() => undefined);
    expect(sent).toEqual([
      { method: "GET", path: "/api/workspaces", workspace: undefined, body: undefined },
      {
        method: "POST",
        path: "/api/workspaces",
        workspace: undefined,
        body: { name: "Acme", idempotencyKey: "key-1" },
      },
    ]);
  });

  it("names the workspace in the header for every members action", async () => {
    const { client, sent } = recording({ members: [] });
    await client.listMembers("ws_1");
    await client.setMemberRole("ws_1", "user/2", "admin");
    await client.removeMember("ws_1", "user/2");
    expect(sent).toEqual([
      { method: "GET", path: "/api/workspace/members", workspace: "ws_1", body: undefined },
      {
        method: "PUT",
        path: "/api/workspace/members/user%2F2/role",
        workspace: "ws_1",
        body: { role: "admin" },
      },
      {
        method: "POST",
        path: "/api/workspace/members/user%2F2/remove",
        workspace: "ws_1",
        body: {},
      },
    ]);
  });

  it("never adds a member directly: the dashboard invites instead (ADR 0070)", () => {
    expect("addMember" in createApiWorkspacesClient()).toBe(false);
  });

  it("names the workspace for the invitation actions, and none for accepting", async () => {
    const { client, sent } = recording({ invitations: [] });
    await client.listInvitations("ws_1");
    await client.inviteMember("ws_1", "bob@example.test", "admin");
    await client.revokeInvitation("ws_1", "inv/1");
    await client.acceptInvitation("cl_inv_secret");
    expect(sent).toEqual([
      { method: "GET", path: "/api/workspace/invitations", workspace: "ws_1", body: undefined },
      {
        method: "POST",
        path: "/api/workspace/invitations",
        workspace: "ws_1",
        body: { email: "bob@example.test", role: "admin" },
      },
      {
        method: "POST",
        path: "/api/workspace/invitations/inv%2F1/revoke",
        workspace: "ws_1",
        body: {},
      },
      // The token goes in the body only, never in the path or a header.
      {
        method: "POST",
        path: "/api/invitations/accept",
        workspace: undefined,
        body: { token: "cl_inv_secret" },
      },
    ]);
  });

  it("answers an invitation as delivered by mail or by its link, and refuses a link answer with none", async () => {
    const invitation = {
      id: "inv_1",
      email: "bob@example.test",
      role: "member",
      invitedBy: "user_1",
      issuedAt: 1,
      expiresAt: 2,
    };
    const byMail = recording({ invitation, delivery: "email", link: null }).client;
    expect(await byMail.inviteMember("ws_1", "bob@example.test", "member")).toStrictEqual({
      invitation,
      delivery: "email",
    });
    const link = "https://dashboard.example.test/invitations/accept#token=cl_inv_x";
    const byLink = recording({ invitation, delivery: "link", link }).client;
    expect(await byLink.inviteMember("ws_1", "bob@example.test", "member")).toStrictEqual({
      invitation,
      delivery: "link",
      link,
    });
    const noLink = recording({ invitation, delivery: "link", link: null }).client;
    await expect(noLink.inviteMember("ws_1", "bob@example.test", "member")).rejects.toThrow(
      /without a link/,
    );
  });

  it("names the workspace for the project actions, and the project for the key actions", async () => {
    const { client, sent } = recording({ projects: [], keys: [] });
    await client.listProjects("ws_1");
    await client.createProject("ws_1", "p-1");
    await client.listApiKeys("prj_1");
    await client.createApiKey("prj_1", { name: null, idempotencyKey: "c-1" });
    await client.createApiKey("prj_1", { name: "Web server", idempotencyKey: "c-2" });
    await client.revokeApiKey("prj_1", "key/1");
    expect(sent).toEqual([
      { method: "GET", path: "/api/workspace/projects", workspace: "ws_1", body: undefined },
      {
        method: "POST",
        path: "/api/workspace/projects",
        workspace: "ws_1",
        body: { idempotencyKey: "p-1" },
      },
      {
        method: "GET",
        path: "/api/api-keys",
        workspace: undefined,
        project: "prj_1",
        body: undefined,
      },
      {
        method: "POST",
        path: "/api/api-keys",
        workspace: undefined,
        project: "prj_1",
        // No name is sent as no field, which the API reads as a key without one.
        body: { idempotencyKey: "c-1" },
      },
      {
        method: "POST",
        path: "/api/api-keys",
        workspace: undefined,
        project: "prj_1",
        body: { name: "Web server", idempotencyKey: "c-2" },
      },
      {
        method: "POST",
        path: "/api/api-keys/key%2F1/revoke",
        workspace: undefined,
        project: "prj_1",
        body: {},
      },
    ]);
  });

  it("lists and revokes the user's own grants with no workspace or project header", async () => {
    const { client, sent } = recording({ grants: [], id: "grt/1", revoked: true });
    expect(await client.listGrants()).toEqual([]);
    await client.revokeGrant("grt/1");
    expect(sent).toEqual([
      { method: "GET", path: "/api/grants", workspace: undefined, body: undefined },
      { method: "POST", path: "/api/grants/grt%2F1/revoke", workspace: undefined, body: {} },
    ]);
  });

  it("renames an organization in the organization header", async () => {
    const requests: Request[] = [];
    const client = createApiWorkspacesClient({
      fetch: async (input, init) => {
        requests.push(new Request(new URL(String(input), "https://app.example.test"), init));
        return new Response(JSON.stringify({ id: "org/1", name: "Acme Inc" }), { status: 200 });
      },
    });
    expect(await client.renameOrganization("org/1", "Acme Inc")).toEqual({
      id: "org/1",
      name: "Acme Inc",
    });
    const [request] = requests;
    expect(request!.method).toBe("PUT");
    expect(new URL(request!.url).pathname).toBe("/api/organization/name");
    expect(request!.headers.get(ORGANIZATION_HEADER)).toBe("org/1");
    expect(await request!.json()).toEqual({ name: "Acme Inc" });
  });

  it("gives the pages the code of an error the API answers", async () => {
    const answering = (status: number, code: string) =>
      createApiWorkspacesClient({
        fetch: async () =>
          new Response(JSON.stringify({ error: { code, message: "refused" } }), { status }),
      });
    const refusal = (promise: Promise<unknown>) =>
      promise.then(() => "answered", workspacesErrorCode);

    expect(await refusal(answering(409, "conflict").removeMember("ws_1", "user-2"))).toBe(
      "conflict",
    );
    expect(
      await refusal(answering(403, "forbidden").inviteMember("ws_1", "a@example.test", "admin")),
    ).toBe("forbidden");
    expect(
      await refusal(answering(429, "rate_limited").inviteMember("ws_1", "a@example.test", "admin")),
    ).toBe("rate_limited");
    expect(
      await refusal(
        answering(502, "invitation_delivery_failed").inviteMember(
          "ws_1",
          "a@example.test",
          "admin",
        ),
      ),
    ).toBe("invitation_delivery_failed");
    expect(await refusal(answering(404, "not_found").listMembers("ws_1"))).toBe("not_found");
    // A code the pages do not explain reads as unexpected.
    expect(await refusal(answering(500, "internal_error").listWorkspaces())).toBeNull();
  });
});
