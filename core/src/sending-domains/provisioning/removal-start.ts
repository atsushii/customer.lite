// SPDX-License-Identifier: AGPL-3.0-only
import type { Clock, IdGenerator, ProvisioningStore, SendingDomainRemovalStart } from "../../ports";
import { PROVISIONING_JOB_ID_PREFIX } from "../../records";
import { REPLICA_WAIT_MS } from "./schedule";

/**
 * Starts the removal of a workspace's runtime sending domain (ADR 0039), as `sendingDomains.remove`
 * and the operator endpoint's `DELETE` do where a runner exists: a claim-holding domain goes to
 * `removing` at once, leaving the sender setup in the same versioned write if it was verified, and
 * its job becomes `remove_domain`; a domain that holds no claim is deleted. The runner, woken by the
 * caller, does the rest.
 */
export function startSendingDomainRemoval(
  deps: { store: ProvisioningStore; ids: IdGenerator; clock: Clock },
  workspaceId: string,
  domainId: string,
): Promise<SendingDomainRemovalStart> {
  const at = deps.clock.now();
  return deps.store.startRemoval(workspaceId, domainId, {
    jobId: deps.ids.next(PROVISIONING_JOB_ID_PREFIX),
    replicateJobId: deps.ids.next(PROVISIONING_JOB_ID_PREFIX),
    at,
    replicaWaitUntil: at + REPLICA_WAIT_MS,
  });
}
