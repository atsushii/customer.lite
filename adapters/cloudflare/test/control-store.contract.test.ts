// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeControlStore,
  describeNoWorkspaceMailStore,
  type ControlStoreHarness,
} from "@customer-lite/testing-contracts";
import { actorScopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  createD1ApiKeyStore,
  createD1ControlStore,
  createD1NoWorkspaceMailStore,
  createD1SenderSetupStore,
  createD1WorkspacePurgeStore,
  createD1WorkspaceStore,
} from "../src/index";

const workspaceStore = createD1WorkspaceStore(env.CONTROL_DB);
const senderSetupStore = createD1SenderSetupStore(env.CONTROL_DB);

const harness = (): ControlStoreHarness => ({
  controlStore: createD1ControlStore(env.CONTROL_DB),
  apiKeyStore: createD1ApiKeyStore(env.CONTROL_DB),
  async seedWorkspace(creatorId, workspace) {
    const created = await workspaceStore.create(actorScopeForTest(creatorId), workspace, 3, []);
    expect(created.status).toBe("created");
  },
  async addMember(workspaceId, userId, role) {
    await env.CONTROL_DB.prepare(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 1)",
    )
      .bind(workspaceId, userId, role)
      .run();
  },
  async requireSendApproval(workspaceId) {
    await env.CONTROL_DB.prepare("UPDATE workspaces SET send_approval_required = 1 WHERE id = ?")
      .bind(workspaceId)
      .run();
  },
  async closeWorkspace(workspaceId, at) {
    expect(await senderSetupStore.closeWorkspace(workspaceId, at)).not.toBeNull();
  },
  async reopenWorkspace(workspaceId) {
    expect(await senderSetupStore.reopenWorkspace(workspaceId)).toBe("reopened");
  },
  async seedUser(email) {
    const id = `usr_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = new Date().toISOString();
    await env.CONTROL_DB.prepare(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, 1, ?, ?)`,
    )
      .bind(id, email ?? `${id}@example.test`, now, now)
      .run();
    return id;
  },
  async unverifyUser(userId) {
    await env.CONTROL_DB.prepare("UPDATE users SET email_verified = 0 WHERE id = ?")
      .bind(userId)
      .run();
  },
  async addOrganizationAdmin(organizationId, userId) {
    await env.CONTROL_DB.prepare(
      "INSERT INTO organization_admins (organization_id, user_id, created_at) VALUES (?, ?, 1)",
    )
      .bind(organizationId, userId)
      .run();
  },
  async startPurge(workspaceId) {
    const at = Date.now();
    const started = await createD1WorkspacePurgeStore(env.CONTROL_DB).startPurge(
      workspaceId,
      at,
      at,
    );
    expect(started.outcome).toBe("started");
  },
});

describeControlStore("D1", harness);
describeNoWorkspaceMailStore("D1", () => ({
  ...harness(),
  noWorkspaceMailStore: createD1NoWorkspaceMailStore(env.CONTROL_DB),
}));

describe("D1 grants", () => {
  it("read a stored value that is not an API scope as no scope", async () => {
    const h = harness();
    const userId = await h.seedUser();
    const workspaceId = `wsp_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)")
      .bind(workspaceId)
      .run();
    const projectId = `prj_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await env.CONTROL_DB.prepare(
      "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)",
    )
      .bind(projectId, workspaceId)
      .run();
    const id = `grt_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await env.CONTROL_DB.prepare(
      `INSERT INTO mcp_grants (id, user_id, client_id, workspace_id, project_id, api_scopes,
         created_at, expires_at, revoked_at) VALUES (?, ?, 'https://client.test/c', ?, ?, ?, 0, 1, NULL)`,
    )
      .bind(id, userId, workspaceId, projectId, "read superuser  admin")
      .run();
    expect((await h.controlStore.findGrant(id))?.apiScopes).toEqual(["read", "admin"]);
  });
});
