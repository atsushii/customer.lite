// SPDX-License-Identifier: AGPL-3.0-only
// The limits on a workspace's sending domains (ADR 0039, Abuse controls), with
// their values from configuration: claim-holding domains, how many of those are
// not yet verified, and adds a day. `sendingDomains.add` refuses an add past the
// claim limits, and the runner's claim step applies them again when it takes a
// claim: a `pending_ownership` row holds no claim and counts only as an add, so
// a workspace may prove more domains than it can claim, and the rest wait.

import type { SendingDomainStatus } from "../records";

/** The limits, as configuration sets them. */
export interface SendingDomainLimits {
  /** Domains in claim-holding statuses (`provisioning`, `pending_dns`, `verified`, `removing`): `SENDING_DOMAINS_PER_WORKSPACE`. */
  maxClaimHolding: number;
  /** Of those, how many may be not yet verified (`provisioning`, `pending_dns`). */
  maxUnverified: number;
  /** Adds a workspace may make in one UTC day; an add that returns a domain unchanged is none. */
  maxAddsPerDay: number;
}

/** The limits where configuration sets none. */
export const DEFAULT_SENDING_DOMAIN_LIMITS: SendingDomainLimits = {
  maxClaimHolding: 10,
  maxUnverified: 3,
  maxAddsPerDay: 10,
};

/** A workspace's domains as the limits count them. */
export interface SendingDomainCounts {
  /** Its domains in claim-holding statuses. */
  claimHolding: number;
  /** Its domains in `provisioning` or `pending_dns`. */
  unverified: number;
}

/** Whether the workspace may take no further claim: another would pass a limit on claims. */
export function claimLimitReached(
  counts: SendingDomainCounts,
  limits: SendingDomainLimits,
): boolean {
  return counts.claimHolding >= limits.maxClaimHolding || counts.unverified >= limits.maxUnverified;
}

/**
 * The error `sendingDomains.add` answers for an add that starts a domain anew (a new row, or an
 * `expired` or `failed` one again), or null when it may: `domain_limit_reached` while the domain
 * could not take a claim once proven, else `rate_limited` once the day's adds are used.
 */
export function sendingDomainAddRefusal(
  workspace: SendingDomainCounts & { addsToday: number },
  limits: SendingDomainLimits,
): "domain_limit_reached" | "rate_limited" | null {
  if (claimLimitReached(workspace, limits)) return "domain_limit_reached";
  return workspace.addsToday >= limits.maxAddsPerDay ? "rate_limited" : null;
}

/**
 * Whether `sendingDomains.add` of a domain the workspace has in `status` starts it again with new
 * records (`expired`, `failed`): an add that counts. Any other status is returned as it is,
 * `removing` refused with `conflict` (ADR 0039, API actions).
 */
export function restartsOnAdd(status: SendingDomainStatus): boolean {
  return status === "expired" || status === "failed";
}
