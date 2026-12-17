// SPDX-License-Identifier: AGPL-3.0-only
import { describeWorkspaceBudget } from "@customer-lite/testing-contracts";
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { BUDGET_WAKE_RETRY_MS, createDurableObjectWorkspaceBudget } from "../src/index";
import {
  budgetClock,
  budgetDuringNextWake,
  budgetLeaseTerms,
  budgetWakeFaults,
  budgetWakes,
} from "./worker";

// The control plane's workspace-to-organization links, as the routing reads them.
const links = new Map<string, string>();
const budget = createDurableObjectWorkspaceBudget(
  env.WORKSPACE_BUDGETS,
  async (workspaceId) => links.get(workspaceId) ?? null,
);
const stub = (organizationId: string) =>
  env.WORKSPACE_BUDGETS.get(env.WORKSPACE_BUDGETS.idFromName(organizationId));

describeWorkspaceBudget("Durable Object", () => ({
  budget,
  clock: budgetClock,
  leaseTerms: budgetLeaseTerms,
  link: (workspaceId, organizationId) => links.set(workspaceId, organizationId),
  wakes: async () => budgetWakes,
  failWakes: (workspaceId, count) => {
    budgetWakeFaults.set(workspaceId, count);
  },
  fireWake: (organizationId) => runDurableObjectAlarm(stub(organizationId)),
  scheduledWake: (organizationId) =>
    runInDurableObject(stub(organizationId), (_, state) => state.storage.getAlarm()),
  duringNextWake: (workspaceId, action) => {
    budgetDuringNextWake.set(workspaceId, action);
  },
  wakeRetryMs: BUDGET_WAKE_RETRY_MS,
}));
