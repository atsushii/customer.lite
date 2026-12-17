// SPDX-License-Identifier: AGPL-3.0-only
import { describeInvitationStore } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import {
  createD1InvitationStore,
  createD1WorkspaceChangeStore,
  createD1WorkspaceStore,
} from "../src/index";

describeInvitationStore("D1", () => ({
  invitationStore: createD1InvitationStore(env.CONTROL_DB),
  workspaceStore: createD1WorkspaceStore(env.CONTROL_DB),
  workspaceChanges: createD1WorkspaceChangeStore(env.CONTROL_DB),
  async seedUser(email, verified = true) {
    const id = `usr_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = new Date().toISOString();
    await env.CONTROL_DB.prepare(
      `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
       VALUES (?, '', ?, ?, ?, ?)`,
    )
      .bind(id, email, verified ? 1 : 0, now, now)
      .run();
    return id;
  },
  async seedMembership(workspaceId, userId, role) {
    await env.CONTROL_DB.prepare(
      "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 2)",
    )
      .bind(workspaceId, userId, role)
      .run();
  },
  async closeWorkspace(workspaceId) {
    await env.CONTROL_DB.prepare("UPDATE workspaces SET closed_at = 1 WHERE id = ?")
      .bind(workspaceId)
      .run();
  },
}));
