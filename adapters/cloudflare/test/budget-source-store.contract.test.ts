// SPDX-License-Identifier: AGPL-3.0-only
import { pushedCreditGrants, type WorkspaceBudgetControl } from "@customer-lite/core";
import { createMemoryBudgetSourceStore } from "@customer-lite/core/testing";
import {
  describeBudgetSourceStore,
  describeCreditGrantStore,
} from "@customer-lite/testing-contracts";
import { env } from "cloudflare:test";
import { createD1BudgetSourceStore, createDurableObjectWorkspaceBudget } from "../src/index";
import { budgetClock } from "./worker";

const store = createD1BudgetSourceStore(env.CONTROL_DB);

const uniqueId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

async function seedOrganization(): Promise<string> {
  const organizationId = uniqueId("org");
  await env.CONTROL_DB.prepare("INSERT INTO organizations (id, created_at) VALUES (?, 0)")
    .bind(organizationId)
    .run();
  return organizationId;
}

/** A workspace in `organizationId`, or in its own new organization as workspace creation makes it. */
async function seedWorkspace(organizationId?: string): Promise<string> {
  const workspaceId = uniqueId("wsp");
  const org = organizationId ?? (await seedOrganization());
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)").bind(
      workspaceId,
    ),
    env.CONTROL_DB.prepare(
      "INSERT INTO organization_workspaces (workspace_id, organization_id) VALUES (?, ?)",
    ).bind(workspaceId, org),
  ]);
  return workspaceId;
}

/**
 * The control plane's part of ADR 0064's purge: the workspace's organization link, then the
 * workspace. Its organization, the organization's allowance, and its credit grants stay.
 */
async function purgeControlRows(workspaceId: string): Promise<void> {
  await env.CONTROL_DB.batch([
    env.CONTROL_DB.prepare("DELETE FROM organization_workspaces WHERE workspace_id = ?").bind(
      workspaceId,
    ),
    env.CONTROL_DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(workspaceId),
  ]);
}

/** Sets one of the workspace's ADR 0064 state columns, as close, reopen, and the purge do. */
const setState =
  (column: "closed_at" | "purge_started_at", value: number | null) =>
  async (workspaceId: string) => {
    await env.CONTROL_DB.prepare(`UPDATE workspaces SET ${column} = ? WHERE id = ?`)
      .bind(value, workspaceId)
      .run();
  };

describeBudgetSourceStore("D1", () => ({
  store,
  seedOrganization,
  seedWorkspace,
  purgeWorkspace: purgeControlRows,
  closeWorkspace: setState("closed_at", 1),
  reopenWorkspace: setState("closed_at", null),
  startPurge: setState("purge_started_at", 1),
}));

// The in-memory store that core's and the HTTP surface's tests use, held to the same contract.
describeBudgetSourceStore("in memory", () => {
  const memory = createMemoryBudgetSourceStore();
  return {
    store: memory.store,
    async seedOrganization() {
      const organizationId = uniqueId("org");
      memory.addOrganization(organizationId);
      return organizationId;
    },
    async seedWorkspace(organizationId) {
      const workspaceId = uniqueId("wsp");
      memory.addWorkspace(workspaceId, organizationId);
      return workspaceId;
    },
    async purgeWorkspace(workspaceId) {
      memory.purgeWorkspace(workspaceId);
    },
    async closeWorkspace(workspaceId) {
      memory.closeWorkspace(workspaceId);
    },
    async reopenWorkspace(workspaceId) {
      memory.reopenWorkspace(workspaceId);
    },
    async startPurge(workspaceId) {
      memory.startPurge(workspaceId);
    },
  };
});

// Core's CreditGrantStore over D1 and the WorkspaceBudget Durable Object.
describeCreditGrantStore("D1 and the WorkspaceBudget Durable Object", () => {
  const budget = createDurableObjectWorkspaceBudget(env.WORKSPACE_BUDGETS, (workspaceId) =>
    store.organizationOf(workspaceId),
  );
  const faults = { next: false };
  const faulty: WorkspaceBudgetControl = {
    ...budget,
    pushCreditGrant(organizationId, push) {
      if (faults.next) {
        faults.next = false;
        return Promise.reject(new Error("budget unavailable"));
      }
      return budget.pushCreditGrant(organizationId, push);
    },
    capCreditGrant(organizationId, cap) {
      if (faults.next) {
        faults.next = false;
        return Promise.reject(new Error("budget unavailable"));
      }
      return budget.capCreditGrant(organizationId, cap);
    },
  };
  return {
    grants: pushedCreditGrants(store, faulty, budgetClock),
    async seedOrganization() {
      const organizationId = await seedOrganization();
      return { organizationId, workspaceId: await seedWorkspace(organizationId) };
    },
    async purgeWorkspace(workspaceId) {
      await budget.purge(workspaceId);
      await purgeControlRows(workspaceId);
    },
    async recorded(organizationId) {
      return (await store.creditGrantsOf(organizationId, budgetClock.now())) ?? [];
    },
    async creditsLeft(organizationId) {
      return (await budget.balance(organizationId)).credits.left;
    },
    loseRecordedGrants: async (organizationId) => {
      await env.CONTROL_DB.prepare("DELETE FROM credit_grants WHERE organization_id = ?")
        .bind(organizationId)
        .run();
    },
    failNextPush: () => {
      faults.next = true;
    },
    now: budgetClock.now(),
  };
});
