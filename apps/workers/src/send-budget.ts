// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1BudgetSourceStore,
  createDurableObjectProjectExecutor,
  createDurableObjectWorkspaceBudget,
} from "@customer-lite/adapter-cloudflare";
import {
  PROJECT_STORE_PURGED,
  scopeForBudgetWake,
  type ProjectCommands,
  type ProjectRef,
  type WorkspaceBudget,
  type WorkspaceBudgetControl,
} from "@customer-lite/core";
import { isCloudMode } from "./config";
import type { WorkerEnv } from "./env";

// The project stores' side of the send budget on Workers (ADR 0013): which budget the sends of
// this Worker draw on, and the wake the budget calls when a waiting project can send again.

// One budget per namespace for the isolate's life, so its workspace-to-organization links stay
// cached across requests and wakes.
const budgets = new WeakMap<DurableObjectNamespace, WorkspaceBudget & WorkspaceBudgetControl>();

/**
 * The namespace of the organizations' send budgets this Worker draws on (ADR 0068), or null.
 * Self-hosted installations have no budget (ADR 0013): outside cloud mode it is always null.
 */
export function budgetNamespaceOf<E extends WorkerEnv>(
  env: E,
  budgetNamespace: ((env: E) => DurableObjectNamespace | null | undefined) | undefined,
): DurableObjectNamespace | null {
  return isCloudMode(env) ? (budgetNamespace?.(env) ?? null) : null;
}

/**
 * The send budget routed to each workspace's organization, for the namespace; null where there is
 * none, and then nothing is reserved and every send goes out as before. The delivery consumer and
 * the project stores' wake must draw on the same budget: a store reports its leases to it.
 */
export function sendBudgetOf(
  env: WorkerEnv,
  namespace: DurableObjectNamespace | null,
): (WorkspaceBudget & WorkspaceBudgetControl) | null {
  if (namespace === null) return null;
  let budget = budgets.get(namespace);
  if (budget === undefined) {
    const store = createD1BudgetSourceStore(env.CONTROL_DB);
    budget = createDurableObjectWorkspaceBudget(namespace, (workspaceId) =>
      store.organizationOf(workspaceId),
    );
    budgets.set(namespace, budget);
  }
  return budget;
}

/**
 * Wakes one project store waiting at the plan limit (ADR 0013): its own wake then releases its
 * `waiting:plan_limit` messages in bounded batches. A purged store has nothing left to release, so
 * it counts as woken; any other failure throws, and the budget tries again.
 */
export function wakeWaitingProjectFor(env: WorkerEnv): (project: ProjectRef) => Promise<void> {
  const executor = createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS);
  return async (project) => {
    try {
      await executor.execute(scopeForBudgetWake(project), "wakeForBudget", {});
    } catch (error) {
      if (error instanceof Error && error.message === PROJECT_STORE_PURGED) return;
      throw error;
    }
  };
}
