// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderFacts, ProvisionedDomain } from "../../ports";
import type { SendingDomainRemovalReason } from "../../records";
import type { AlertOf, StepContext } from "./context";
import { REPLICA_WAIT_MS } from "./schedule";

// The domain transitions several jobs share (ADR 0039, "Domain lifecycle").

/** The job's domain; a domain job always has one, since its row is the job's reference. */
export function domainOf(context: StepContext): ProvisionedDomain {
  const { domain } = context.job;
  if (domain === null) throw new Error("a domain job without its domain");
  return domain;
}

/**
 * Sends the domain to `removing` with `reason`: out of the sender setup at once if it was
 * `verified` (a versioned write), and its job replaced by `remove_domain`, which waits for the
 * replicas when it left `verified`.
 */
export function startRemoving(
  context: StepContext,
  reason: SendingDomainRemovalReason,
  extra: { alerts?: readonly AlertOf[]; failureReason?: string | null; facts?: ProviderFacts } = {},
): Promise<boolean> {
  const domain = domainOf(context);
  const leavesVerified = domain.status === "verified";
  return context.commit({
    expectedStatus: domain.status,
    domain: {
      status: "removing",
      removalReason: reason,
      waitingReason: null,
      dnsWarningSince: null,
      ...(extra.failureReason === undefined ? {} : { failureReason: extra.failureReason }),
    },
    next: {
      kind: "remove_domain",
      step: null,
      nextAt: context.now,
      ...(leavesVerified ? { waitForReplicasUntil: context.now + REPLICA_WAIT_MS } : {}),
    },
    ...(leavesVerified ? { versioned: true as const } : {}),
    ...(extra.alerts === undefined ? {} : { alerts: extra.alerts }),
    ...(extra.facts === undefined ? {} : { facts: extra.facts }),
  });
}

/**
 * A domain job that failed (ADR 0039): to `failed` while no identity can exist, otherwise to
 * `removing` with reason `failed`, so the identity is deleted before the claim is released. The
 * domain shows the reason, and the operator is alerted.
 */
export function failDomain(
  context: StepContext,
  alert: AlertOf,
  failureReason: string,
  facts?: ProviderFacts,
): Promise<boolean> {
  const domain = domainOf(context);
  const mayHaveIdentity =
    domain.identityCreatedAt !== null ||
    domain.lastUnknownCreateAt !== null ||
    facts?.identityCreatedAt !== undefined ||
    facts?.lastUnknownCreateAt !== undefined;
  if (mayHaveIdentity) {
    return startRemoving(context, "failed", {
      alerts: [alert],
      failureReason,
      ...(facts === undefined ? {} : { facts }),
    });
  }
  return context.commit({
    expectedStatus: domain.status,
    domain: { status: "failed", failureReason, waitingReason: null, expiresAt: null },
    next: null,
    alerts: [alert],
    ...(facts === undefined ? {} : { facts }),
  });
}
