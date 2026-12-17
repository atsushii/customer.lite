// SPDX-License-Identifier: AGPL-3.0-only
import { describeCreditCheckoutStore } from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { createD1CreditCheckoutStore } from "../src/index";

const uniqueId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** Sets one of the workspace's ADR 0064 state columns, as close, reopen, and the purge do. */
const setState =
  (column: "closed_at" | "purge_started_at", value: number | null) =>
  async (workspaceId: string) => {
    await env.CONTROL_DB.prepare(`UPDATE workspaces SET ${column} = ? WHERE id = ?`)
      .bind(value, workspaceId)
      .run();
  };

describeCreditCheckoutStore("D1", () => ({
  checkouts: createD1CreditCheckoutStore(env.CONTROL_DB),
  async seedOrganization() {
    const id = uniqueId("org");
    await env.CONTROL_DB.prepare("INSERT INTO organizations (id, created_at) VALUES (?, 0)")
      .bind(id)
      .run();
    return id;
  },
  async seedWorkspace(organizationId) {
    const id = uniqueId("wsp");
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(id),
      env.CONTROL_DB.prepare(
        "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
      ).bind(id, organizationId),
    ]);
    return id;
  },
  closeWorkspace: setState("closed_at", 1),
  reopenWorkspace: setState("closed_at", null),
  startPurge: setState("purge_started_at", 1),
}));
