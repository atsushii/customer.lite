// SPDX-License-Identifier: AGPL-3.0-only
import { describeSenderSetupStore } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { createD1SenderSetupStore } from "../src/index";

const hex = () => crypto.randomUUID().replaceAll("-", "");

describeSenderSetupStore("D1", () => ({
  store: createD1SenderSetupStore(env.CONTROL_DB),
  async seedWorkspace(projectIds) {
    const workspaceId = `wsp_${hex().slice(0, 12)}`;
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(
        workspaceId,
      ),
      ...projectIds.map((projectId) =>
        env.CONTROL_DB.prepare(
          "INSERT INTO projects (id, workspace_id, created_at) VALUES (?, ?, 0)",
        ).bind(projectId, workspaceId),
      ),
    ]);
    return workspaceId;
  },
  async startPurge(workspaceId, at) {
    await env.CONTROL_DB.prepare("UPDATE workspaces SET purge_started_at = ? WHERE id = ?")
      .bind(at, workspaceId)
      .run();
  },
  async seedRuntimeDomain(workspaceId, domain, status) {
    await env.CONTROL_DB.prepare(
      `INSERT INTO sending_domains
         (id, workspace_id, domain, status, managed_by, ownership_token, mail_from_domain,
          removal_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'runtime', ?, ?, ?, 0, 0)`,
    )
      .bind(
        `sdm_${hex()}`,
        workspaceId,
        domain,
        status,
        hex(),
        `bounce.${domain}`,
        status === "removing" ? "removed" : null,
      )
      .run();
  },
}));
