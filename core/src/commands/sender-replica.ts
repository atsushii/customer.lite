// SPDX-License-Identifier: AGPL-3.0-only
import { senderDomain } from "../sending-domains/normalize";
import type { ProjectCommand, ProjectTx } from "../ports";
import type { WorkflowDefinition } from "../engine/definition";
import type { SenderReplica, VersionedSenderReplica } from "../records";

/**
 * Writes the project store's replica of its workspace's provider tenant,
 * verified sending domains (ADR 0034), and state (ADR 0064). It applies only a version newer than the
 * stored one (ADR 0035): an older or equal write changes nothing, so writes may
 * arrive late, out of order, or twice, and a removed domain stays removed.
 */
export const replaceSenderReplica: ProjectCommand<
  VersionedSenderReplica,
  { applied: boolean }
> = async (tx, input) => {
  const stored = await tx.senderReplica.get();
  if (stored.version >= input.version) return { applied: false };
  await tx.senderReplica.replace({
    version: input.version,
    providerTenant: input.providerTenant,
    providerRegion: input.providerRegion,
    // Domains arrive normalized from the control plane; lower-casing again keeps
    // the store's comparison case-insensitive whatever writes the replica.
    verifiedDomains: [...new Set(input.verifiedDomains.map((d) => d.toLowerCase()))],
    workspaceState: input.workspaceState,
  });
  return { applied: true };
};

/**
 * Whether the store's workspace is closed (ADR 0064), by its replica: a closed store does no work
 * of its own, so its wake, delivery and webhook jobs, and recorded clicks and opens do nothing,
 * while what only stops mail still records.
 */
export async function isWorkspaceClosed(tx: ProjectTx): Promise<boolean> {
  return (await tx.senderReplica.get()).workspaceState === "closed";
}

/**
 * Whether `address` is on one of the replica's verified domains, matched exactly
 * (a subdomain is another domain). The domain is normalized first, so a version
 * saved before `from` domains were normalized on save matches too (ADR 0034).
 */
export function isVerifiedSender(replica: SenderReplica, address: string): boolean {
  const domain = senderDomain(address);
  return domain !== null && replica.verifiedDomains.includes(domain);
}

/** The IDs of the definition's send steps whose `from` is not a verified sender of the replica. */
export function unverifiedSendSteps(
  definition: WorkflowDefinition,
  replica: SenderReplica,
): string[] {
  return definition.steps
    .filter((step) => step.type === "send_email" && !isVerifiedSender(replica, step.from))
    .map((step) => step.id);
}
