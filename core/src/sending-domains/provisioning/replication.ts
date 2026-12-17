// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "../../log";
import { replicateSenderSetup, type ReplicationResult } from "../sender-setup";
import type { StepContext } from "./context";
import { REPLICATION_RUNS_BEFORE_ALERT, backoffMs } from "./schedule";

/**
 * `replicate` (ADR 0039, "Replication"): writes the workspace's whole sender setup to each of its
 * project stores, without a provider call. Once every store took a version, that version is
 * recorded as the workspace's `replicated_sender_version`, which `remove_domain` waits for, and the
 * job is deleted if no newer version came meanwhile. A run that left a store behind runs again
 * with backoff, and alerts after five such runs. It never fails.
 */
export async function replicate(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  let result: ReplicationResult | null;
  try {
    result = await replicateSenderSetup(deps.replication, job.workspaceId);
  } catch (error) {
    logError(
      `sender setup of workspace ${job.workspaceId} was not replicated: ${error instanceof Error ? error.name : typeof error}`,
    );
    result = null;
  }
  if (result !== null && result.failedProjectIds.length === 0) {
    await deps.store.finishReplication(job, { version: result.version, rerunAt: now });
    return;
  }
  const attempts = job.attempts + 1;
  await context.retry({
    nextAt: now + backoffMs(attempts),
    attempts,
    firstAttemptedAt: job.firstAttemptedAt ?? now,
    providerReason: "store_behind",
    ...(attempts === REPLICATION_RUNS_BEFORE_ALERT
      ? { alerts: [{ condition: "provisioning:replicate:behind" as const }] }
      : {}),
  });
}
