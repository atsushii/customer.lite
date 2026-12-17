// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError } from "../actions/define";
import { scopeForSenderReplication } from "../auth";
import type { ProjectCommands } from "../commands";
import { logError } from "../log";
import type {
  Clock,
  IdGenerator,
  ProjectExecutor,
  ProvisioningStore,
  SenderSetupStore,
  SendingDomainRemovalStart,
} from "../ports";
import {
  OPERATOR_SENDING_DOMAIN_RECORDED_AS,
  SENDING_DOMAIN_ID_PREFIX,
  type OperatorSendingDomainStatus,
  type ProviderRegions,
} from "../records";
import { normalizeSendingDomain } from "./normalize";
import { assertRequestedRegion } from "./provider-region";
import { startSendingDomainRemoval } from "./provisioning/removal-start";
import { parentDomainsOf } from "./provisioning/schedule";

// The operator's writes of a workspace's sending domains and provider tenant,
// and their replication to the workspace's project stores (ADR 0034, ADR 0035).
// Every write is followed by a replication of the whole setup at the version the
// write produced; project stores keep only the newest version they receive.

export interface SenderReplicationDeps {
  senderSetup: SenderSetupStore;
  /** Only the replica write; an `api` action passes its own executor. */
  executor: ProjectExecutor<Pick<ProjectCommands, "replaceSenderReplica">>;
  /** The installation's provider Regions (ADR 0037); null where it configures none. */
  providerRegions: ProviderRegions | null;
}

/** What one replication of a workspace did. A failed project keeps its older replica until a resync. */
export interface ReplicationResult {
  workspaceId: string;
  /** The version replicated: the setup read after the write, so a concurrent later write's version can show here. */
  version: number;
  projectIds: string[];
  failedProjectIds: string[];
}

/** Whether the replication wrote this project's store: it was listed, and its write did not fail. */
export function replicatedTo(result: ReplicationResult, projectId: string): boolean {
  return result.projectIds.includes(projectId) && !result.failedProjectIds.includes(projectId);
}

const workspaceNotFound = () => new ActionError("not_found", "workspace not found");

/** The Region every write records for a workspace that has none yet (ADR 0037). */
const defaultRegion = (deps: SenderReplicationDeps) => deps.providerRegions?.defaultRegion ?? null;

function normalized(domain: string): string {
  const normal = normalizeSendingDomain(domain);
  if (normal === null) throw new ActionError("validation_error", "not a domain name");
  return normal;
}

/** Writes the workspace's current setup to each of its project stores. */
export async function replicateSenderSetup(
  deps: SenderReplicationDeps,
  workspaceId: string,
): Promise<ReplicationResult> {
  let replica = await deps.senderSetup.replicaOf(workspaceId);
  if (replica === null) throw workspaceNotFound();
  // A workspace from before Regions (or inserted by SQL) gets the default Region recorded at a
  // new version first, so no replica carries a Region the control plane lacks (ADR 0037).
  if (replica.providerRegion === null && deps.providerRegions !== null) {
    await deps.senderSetup.assignProviderRegion(workspaceId, deps.providerRegions.defaultRegion);
    replica = await deps.senderSetup.replicaOf(workspaceId);
    if (replica === null) throw workspaceNotFound();
  }
  const projects = await deps.senderSetup.listProjects(workspaceId);
  const failedProjectIds: string[] = [];
  for (const project of projects) {
    try {
      await deps.executor.execute(
        scopeForSenderReplication(project),
        "replaceSenderReplica",
        replica,
      );
    } catch (error) {
      logError(`sender replica of project ${project.projectId} was not written`, error);
      failedProjectIds.push(project.projectId);
    }
  }
  return {
    workspaceId,
    version: replica.version,
    projectIds: projects.map((p) => p.projectId),
    failedProjectIds,
  };
}

/**
 * Replicates every workspace's setup to every project store: the backfill for
 * stores that never received a replica (stores migrated before replication
 * existed, projects inserted into the control plane by SQL), and the repair
 * after a failed replication.
 */
export async function resyncSenderReplicas(
  deps: SenderReplicationDeps,
): Promise<{ results: ReplicationResult[]; failedWorkspaceIds: string[] }> {
  const results: ReplicationResult[] = [];
  const failedWorkspaceIds: string[] = [];
  for (const workspaceId of await deps.senderSetup.listWorkspaceIds()) {
    try {
      results.push(await replicateSenderSetup(deps, workspaceId));
    } catch (error) {
      // One workspace whose setup cannot be read does not stop the others.
      logError(`sender setup of workspace ${workspaceId} was not replicated`, error);
      failedWorkspaceIds.push(workspaceId);
    }
  }
  return { results, failedWorkspaceIds };
}

/**
 * Once a purge has started, the provider setup can only be cleared (ADR 0064): what the purge's
 * step 2 found cleared must stay cleared until the control-plane rows are gone.
 */
function purgeStarted(): ActionError {
  return new ActionError(
    "conflict",
    "the workspace's purge has started: its sending domains and provider tenant can only be removed",
  );
}

/** Records the operator's row of the domain (ADR 0039): `pending` as `pending_dns`, or `verified`. */
export async function putSendingDomain(
  deps: SenderReplicationDeps & { ids: IdGenerator; clock: Clock },
  input: { workspaceId: string; domain: string; status: OperatorSendingDomainStatus },
): Promise<ReplicationResult> {
  const domain = normalized(input.domain);
  const written = await deps.senderSetup.putOperatorSendingDomain(
    input.workspaceId,
    domain,
    {
      id: deps.ids.next(SENDING_DOMAIN_ID_PREFIX),
      status: OPERATOR_SENDING_DOMAIN_RECORDED_AS[input.status],
      at: deps.clock.now(),
      parents: parentDomainsOf(domain),
    },
    defaultRegion(deps),
  );
  if (written === "not_found") throw workspaceNotFound();
  if (written === "purge_started") throw purgeStarted();
  if (written === "conflict") {
    throw new ActionError(
      "conflict",
      "the workspace has a runtime row of the domain, or another workspace holds it: delete that row first",
    );
  }
  return replicateSenderSetup(deps, input.workspaceId);
}

/**
 * The provisioning side of the operator's `DELETE` (ADR 0039): the store that starts a runtime
 * row's removal, and the wake of a Region's runner, which then carries it out.
 */
export interface OperatorProvisioningDeps {
  store: ProvisioningStore;
  /**
   * The wake of a Region's runner, or null where no runner provisions
   * (`PROVIDER_PROVISIONING=manual`). Read only when a runtime row's `DELETE` needs it, so a
   * refused provisioning setting fails that request alone, never the other endpoints or sends.
   */
  wakeOf: () => ((region: string) => Promise<void>) | null;
}

/** What the operator's `DELETE` of a runtime row did: its removal started, or the row deleted. */
export interface SendingDomainRemoval {
  workspaceId: string;
  domainId: string;
  removal: Exclude<SendingDomainRemovalStart, "not_found">;
}

/**
 * Removes the workspace's row of the domain (ADR 0039): an operator row is deleted and the setup
 * replicated, as before the runner; a runtime row's removal is started, as `sendingDomains.remove`
 * starts it, and the runner of the workspace's Region is woken to delete its identity before the
 * claim is released. Where no runner provisions, a runtime row is refused with `conflict`:
 * deleting it here would release a claim whose identity may still exist.
 */
export async function deleteSendingDomain(
  deps: SenderReplicationDeps & {
    ids: IdGenerator;
    clock: Clock;
    provisioning: OperatorProvisioningDeps;
  },
  input: { workspaceId: string; domain: string },
): Promise<ReplicationResult | SendingDomainRemoval> {
  const domain = normalized(input.domain);
  const runtime = await deps.provisioning.store.runtimeDomainOf(input.workspaceId, domain);
  if (runtime !== null) {
    const wake = deps.provisioning.wakeOf();
    if (wake === null) {
      throw new ActionError(
        "conflict",
        "the domain is managed by the provisioning runner, which this installation does not run",
      );
    }
    const removal = await startSendingDomainRemoval(
      { store: deps.provisioning.store, ids: deps.ids, clock: deps.clock },
      input.workspaceId,
      runtime.id,
    );
    if (removal !== "not_found") {
      await wakeRunnerOf(deps, wake, input.workspaceId);
      return { workspaceId: input.workspaceId, domainId: runtime.id, removal };
    }
    // The row went meanwhile (the runner finished its removal): nothing of it is left to remove.
  }
  if (
    !(await deps.senderSetup.deleteOperatorSendingDomain(
      input.workspaceId,
      domain,
      defaultRegion(deps),
    ))
  ) {
    throw workspaceNotFound();
  }
  return replicateSenderSetup(deps, input.workspaceId);
}

/**
 * Wakes the runner of the workspace's Region, which takes the job just written. A wake that fails
 * is logged and left to the cron backstop: the job is written either way.
 */
async function wakeRunnerOf(
  deps: SenderReplicationDeps,
  wake: (region: string) => Promise<void>,
  workspaceId: string,
): Promise<void> {
  try {
    // A workspace without a recorded Region has no runtime row a runner could take; the default
    // Region's runner is woken anyway, which costs one idle tick.
    const region =
      (await deps.senderSetup.replicaOf(workspaceId))?.providerRegion ?? defaultRegion(deps);
    if (region === null) {
      logError(`the provisioning runner of workspace ${workspaceId} has no Region to wake`);
      return;
    }
    await wake(region);
  } catch (error) {
    logError(`the provisioning runner of workspace ${workspaceId} was not woken`, error);
  }
}

export async function setProviderTenant(
  deps: SenderReplicationDeps,
  input: { workspaceId: string; providerTenant: string | null; providerRegion?: string },
): Promise<ReplicationResult> {
  // Tenant names are per Region at the provider, so the two are written together. Only an
  // explicit Region moves a workspace; without one it keeps its Region (ADR 0037).
  if (input.providerRegion !== undefined) {
    assertRequestedRegion(deps.providerRegions, input.providerRegion);
  }
  const written = await deps.senderSetup.setProviderTenant(
    input.workspaceId,
    input.providerTenant,
    input.providerRegion ?? null,
    deps.providerRegions,
  );
  if (written === "not_found") throw workspaceNotFound();
  if (written === "purge_started") throw purgeStarted();
  if (written === "region_not_allowed") {
    throw new ActionError(
      "conflict",
      "the workspace's provider Region is no longer allowed: name a providerRegion",
    );
  }
  return replicateSenderSetup(deps, input.workspaceId);
}
