// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError } from "./actions/define";
import { scopeForWorkspacePurge } from "./auth";
import type { OperatorAlerts } from "./extensions/operator-alerts";
import { logError } from "./log";
import type {
  Clock,
  ProjectStorePurger,
  SenderSetupStore,
  WorkspaceBudgetControl,
  WorkspacePurgeStore,
} from "./ports";

// The operator purges a closed workspace once its grace period has passed (ADR 0064). The purge
// cannot be undone. It records its start, then deletes in order, the stores first and the control
// plane last, so a purge that stops halfway can still find what remains: (1) each project store,
// down to its tombstone, and the workspace's budget; (2) the provider setup, which the operator
// clears by the runbook until provisioning can, so the purge only waits for it; (3) what the
// cloud composition keeps about the projects, then every control-plane row. Each run continues
// where the last one stopped; once the control-plane rows are gone the purge answers `not_found`.

const DAY_MS = 24 * 60 * 60 * 1000;

export interface WorkspacePurgeDeps {
  senderSetup: Pick<SenderSetupStore, "listProjects">;
  purgeStore: WorkspacePurgeStore;
  projectStores: ProjectStorePurger;
  /** The workspace's send budget; null where the installation binds none (ADR 0013). */
  budget: Pick<WorkspaceBudgetControl, "purge"> | null;
  operatorAlerts: Pick<OperatorAlerts, "forgetProjects" | "forgetWorkspace">;
  clock: Clock;
  purgeGraceDays: number;
}

/** What a purge run did, and what remains for the next run when it stopped. */
export interface PurgeResult {
  workspaceId: string;
  purgeStartedAt: number;
  /** True once every step is done and the workspace is gone. */
  purged: boolean;
  /** The step this run stopped at, which the next run repeats; null once purged. */
  stoppedAt: "project_stores" | "provider_setup" | "control_plane" | null;
  /** The project IDs of the workspace's stores. */
  projectIds: string[];
  /** The stores that did not report their tombstone (step 1). */
  failedProjectIds: string[];
  /** Whether the workspace's budget is still to be purged (step 1). */
  budgetRemains: boolean;
  /** The provider setup the operator still has to clear (step 2); empty once it is cleared. */
  remainingProviderTenant: string | null;
  remainingSendingDomains: string[];
}

/**
 * Purges the workspace (ADR 0064): refused with `conflict` unless it is closed and its grace
 * period has passed, and with `not_found` once it is gone, which means a purge completed. It
 * stops at the first step that does not complete and answers what remains, so the operator runs
 * it again; every step is idempotent.
 */
export async function purgeWorkspace(
  deps: WorkspacePurgeDeps,
  workspaceId: string,
): Promise<PurgeResult> {
  const now = deps.clock.now();
  const graceMs = deps.purgeGraceDays * DAY_MS;
  const start = await deps.purgeStore.startPurge(workspaceId, now, now - graceMs);
  switch (start.outcome) {
    case "not_found":
      throw new ActionError("not_found", "workspace not found");
    case "not_closed":
      throw new ActionError("conflict", "the workspace is not closed");
    case "in_grace_period":
      throw new ActionError(
        "conflict",
        `the workspace's grace period ends at ${new Date(start.closedAt + graceMs).toISOString()}`,
      );
  }
  const projects = await deps.senderSetup.listProjects(workspaceId);
  const result: PurgeResult = {
    workspaceId,
    purgeStartedAt: start.purgeStartedAt,
    purged: false,
    stoppedAt: "project_stores",
    projectIds: projects.map((p) => p.projectId),
    failedProjectIds: [],
    budgetRemains: false,
    remainingProviderTenant: null,
    remainingSendingDomains: [],
  };

  // Step 1: the stores, each down to its tombstone.
  const purged = await Promise.all(
    projects.map((project) =>
      deps.projectStores.purge(scopeForWorkspacePurge(project), start.purgeStartedAt).then(
        () => true,
        (error: unknown) => {
          logError("workspace purge: a project store did not report its tombstone", error);
          return false;
        },
      ),
    ),
  );
  result.failedProjectIds = projects.filter((_, i) => !purged[i]).map((p) => p.projectId);
  if (deps.budget !== null) {
    try {
      await deps.budget.purge(workspaceId);
    } catch (error) {
      logError("workspace purge: the budget did not report its tombstone", error);
      result.budgetRemains = true;
    }
  }
  if (result.failedProjectIds.length > 0 || result.budgetRemains) return result;

  // Step 2: the provider setup, cleared by the operator; the control plane waits for it.
  result.stoppedAt = "provider_setup";
  const provider = await deps.purgeStore.providerSetupOf(workspaceId);
  if (provider === null) throw new ActionError("not_found", "workspace not found");
  result.remainingProviderTenant = provider.providerTenant;
  result.remainingSendingDomains = provider.sendingDomains;
  if (provider.providerTenant !== null || provider.sendingDomains.length > 0) return result;

  // Step 3: what the cloud composition keeps about the projects and the workspace, then the
  // control plane.
  result.stoppedAt = "control_plane";
  try {
    await deps.operatorAlerts.forgetProjects(result.projectIds);
    await deps.operatorAlerts.forgetWorkspace(workspaceId);
    await deps.purgeStore.deleteWorkspace(workspaceId);
  } catch (error) {
    logError("workspace purge: the control-plane step failed", error);
    return result;
  }
  return { ...result, purged: true, stoppedAt: null };
}
