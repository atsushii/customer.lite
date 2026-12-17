// SPDX-License-Identifier: AGPL-3.0-only
import { PROVISIONING_JOB_ID_PREFIX, type SendingDomainWaitingReason } from "../../records";
import { ownershipRecord } from "../dns-records";
import type { StepContext } from "./context";
import { recordedStates } from "./dns-check";
import { OWNERSHIP_CHECK_MS, parentDomainsOf } from "./schedule";
import { domainOf } from "./transitions";

/**
 * `check_ownership` (ADR 0039, "Ownership first"): our DNS check of the workspace's TXT, every 15
 * minutes for 72 hours. When it sees this workspace's value, the claim is taken unless another
 * workspace holds the domain (`failed`, `domain_in_use`), the workspace's claims are at its limits
 * (it waits, `domain_limit`), or, in cloud mode, the workspace has no plan (it waits, `no_plan`).
 * No provider call.
 */
export async function checkOwnership(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  if (domain.expiresAt !== null && now >= domain.expiresAt) {
    // Housekeeping: nothing was claimed or created.
    await context.commit({
      expectedStatus: "pending_ownership",
      domain: { status: "expired", waitingReason: null, expiresAt: null },
      next: null,
    });
    return;
  }
  if (domain.ownershipToken === null || domain.mailFromDomain === null) {
    throw new Error("a runtime domain without its ownership token or MAIL FROM domain");
  }
  const [ownership] = await deps.checkDns([ownershipRecord(domain.domain, domain.ownershipToken)]);
  const recordStates = recordedStates([ownership!]);
  /** Not claimed this time: checked again on the normal schedule, within the expiry. */
  const checkAgain = (waitingReason: SendingDomainWaitingReason | null) =>
    context.commit({
      expectedStatus: "pending_ownership",
      domain: { lastCheckedAt: now, recordStates, waitingReason },
      next: {
        kind: "check_ownership",
        step: null,
        nextAt: Math.min(now + OWNERSHIP_CHECK_MS, domain.expiresAt ?? Infinity),
      },
    });
  if (ownership!.state !== "present") {
    await checkAgain(null);
    return;
  }
  const claim = {
    workspaceId: job.workspaceId,
    domain: domain.domain,
    mailFromDomain: domain.mailFromDomain,
    parents: parentDomainsOf(domain.domain),
  };
  const elsewhere = await deps.store.claimsElsewhere(claim);
  if (elsewhere.held) {
    await refuseInUse(context, recordStates);
    return;
  }
  if (deps.hasPlan !== null && !(await deps.hasPlan(job.workspaceId, now))) {
    await checkAgain("no_plan");
    return;
  }
  // A workspace with a tenant goes straight to the identity; one without waits for its `tenant`
  // job, which the claim writes if the workspace has none (ADR 0039, "The workspace job `tenant`").
  const hasTenant = job.workspace.providerTenant !== null;
  const alerts = elsewhere.overlap
    ? [context.occurrence({ condition: "provisioning:check_ownership:overlap" })]
    : [];
  const claimed = await deps.store.claimOwnership(job, {
    domainId: domain.id,
    at: now,
    mailFromDomain: claim.mailFromDomain,
    parents: claim.parents,
    next: hasTenant ? { kind: "create_domain", step: null, nextAt: now } : null,
    tenantJobId: hasTenant ? null : deps.ids.next(PROVISIONING_JOB_ID_PREFIX),
    alerts,
    limits: deps.settings.limits,
  });
  context.wrote(claimed.alertIds, alerts);
  switch (claimed.outcome) {
    case "claimed":
    case "stale":
      return;
    case "held_elsewhere":
      await refuseInUse(context, recordStates);
      return;
    case "limit_reached":
      // Nothing was written, the overlap alert included; the next check decides both again, and
      // takes the claim once the workspace's claims are back within its limits.
      await checkAgain("domain_limit");
      return;
    default: {
      const unhandled: never = claimed.outcome;
      throw new Error(`unknown claim outcome ${String(unhandled)}`);
    }
  }
}

function refuseInUse(context: StepContext, recordStates: ReturnType<typeof recordedStates>) {
  return context.commit({
    expectedStatus: "pending_ownership",
    domain: {
      status: "failed",
      failureReason: "domain_in_use",
      waitingReason: null,
      expiresAt: null,
      lastCheckedAt: context.now,
      recordStates,
    },
    next: null,
    alerts: [{ condition: "provisioning:check_ownership:domain_in_use" }],
  });
}
