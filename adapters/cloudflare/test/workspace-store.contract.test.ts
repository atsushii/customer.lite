// SPDX-License-Identifier: AGPL-3.0-only
import {
  describeInstallationAdmins,
  describeWorkspaceMembers,
  describeWorkspaceProjects,
  describeWorkspaceStore,
  type WorkspaceStoreHarness,
} from "@customer-lite/testing-contracts";
import { actorScopeForTest } from "@customer-lite/core/testing";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  createD1ControlStore,
  createD1SenderSetupStore,
  createD1WorkspaceStore,
} from "../src/index";

const harness = (): WorkspaceStoreHarness => ({
  workspaceStore: createD1WorkspaceStore(env.CONTROL_DB),
  controlStore: createD1ControlStore(env.CONTROL_DB),
  senderSetupStore: createD1SenderSetupStore(env.CONTROL_DB),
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
  async seedWorkspaceWithoutProject(creatorId, { id, name, createdAt, idempotencyKey }) {
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare(
        `INSERT INTO workspaces (id, name, created_by, create_idempotency_key, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(id, name, creatorId, idempotencyKey, createdAt),
      env.CONTROL_DB.prepare(
        "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)",
      ).bind(id, creatorId, createdAt),
    ]);
  },
});

describeWorkspaceStore("D1", harness);
describeWorkspaceMembers("D1", harness);
describeInstallationAdmins("D1", harness);
describeWorkspaceProjects("D1", harness);

describe("D1 workspace creation and its organization (ADR 0068)", () => {
  const db = env.CONTROL_DB;
  const unique = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const newWorkspace = (idempotencyKey: string | null = null) => ({
    id: `wsp_${unique()}`,
    name: "Acme",
    createdAt: 1_700_000_000_000,
    idempotencyKey,
    projectId: `prj_${unique()}`,
    organization: { kind: "new" as const, id: `org_${unique()}` },
  });
  const organizationRows = async (organizationId: string) => ({
    organization: await db
      .prepare("SELECT id, created_at FROM organizations WHERE id = ?")
      .bind(organizationId)
      .all(),
    admins: (
      await db
        .prepare(
          "SELECT user_id FROM organization_admins WHERE organization_id = ? ORDER BY user_id",
        )
        .bind(organizationId)
        .all<{ user_id: string }>()
    ).results.map((r) => r.user_id),
    workspaces: (
      await db
        .prepare("SELECT workspace_id FROM organization_workspaces WHERE organization_id = ?")
        .bind(organizationId)
        .all<{ workspace_id: string }>()
    ).results.map((r) => r.workspace_id),
  });

  it("gives the new workspace its own organization, with only its creator as admin", async () => {
    const h = harness();
    // An installation admin becomes an admin of the workspace, not of its organization.
    const rootEmail = `root-${unique()}@example.test`;
    const installationAdmin = await h.seedUser(rootEmail);
    const creator = await h.seedUser();
    const workspace = newWorkspace();
    const created = await h.workspaceStore.create(actorScopeForTest(creator), workspace, 3, [
      rootEmail,
    ]);
    expect(created.status).toBe("created");
    expect(await h.controlStore.findMembershipRole(workspace.id, installationAdmin)).toBe("admin");
    const rows = await organizationRows(workspace.organization.id);
    expect(rows.organization.results).toEqual([
      { id: workspace.organization.id, created_at: workspace.createdAt },
    ]);
    expect(rows.admins).toEqual([creator]);
    expect(rows.workspaces).toEqual([workspace.id]);
  });

  it("creates no organization on a replay or past the cap", async () => {
    const h = harness();
    const creator = await h.seedUser();
    const first = newWorkspace(`key-${unique()}`);
    await h.workspaceStore.create(actorScopeForTest(creator), first, 1, []);
    const replay = { ...newWorkspace(first.idempotencyKey) };
    expect((await h.workspaceStore.create(actorScopeForTest(creator), replay, 1, [])).status).toBe(
      "duplicate",
    );
    const capped = newWorkspace();
    expect((await h.workspaceStore.create(actorScopeForTest(creator), capped, 1, [])).status).toBe(
      "limit_reached",
    );
    for (const organizationId of [replay.organization.id, capped.organization.id]) {
      expect(await organizationRows(organizationId)).toEqual({
        organization: expect.objectContaining({ results: [] }),
        admins: [],
        workspaces: [],
      });
    }
    expect((await organizationRows(first.organization.id)).workspaces).toEqual([first.id]);
  });
});
