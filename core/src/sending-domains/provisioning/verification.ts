// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderDomain, ProvisionedDomain } from "../../ports";
import type { OnFail, StepContext } from "./context";
import { identityRecords, recordedStates, requiredPresent } from "./dns-check";
import { SET_MAIL_FROM, identityGone } from "./identity";
import {
  formatVerificationStep,
  parseVerificationStep,
  type VerificationStep,
} from "./verification-step";
import { settleRefusedRead } from "./probe";
import {
  DNS_CHECK_MS,
  FINAL_CHECK_BEFORE_MS,
  INTEGRITY_CHECK_MS,
  nextPollAt,
  parentDomainsOf,
} from "./schedule";
import { domainOf, failDomain, startRemoving } from "./transitions";

// `check_verification` (ADR 0039 and its amendment): while `pending_dns`, our DNS check every 15
// minutes until it sees every DKIM and MAIL FROM record, then the provider's `getDomain` at 1, 5,
// 15, and 30 minutes, then hourly; the read 30 minutes before the window ends runs whatever our
// check saw. A domain is `verified` once DKIM and MAIL FROM are both `SUCCESS`.

export async function checkVerification(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  const region = job.workspace.providerRegion;
  const step = parseVerificationStep(job.step);
  // Written with the domain's window when it entered `pending_dns`; without one, no check is its last.
  if (domain.expiresAt === null) throw new Error("a pending_dns domain without its window end");
  const finalCheckAt = domain.expiresAt - FINAL_CHECK_BEFORE_MS;
  const fail: OnFail = async ({ providerReason }) => {
    await failDomain(
      context,
      { condition: "provisioning:check_verification:failed", providerReason },
      providerReason,
    );
  };
  const goTo = (next: VerificationStep, nextAt: number) =>
    context.commit({
      expectedStatus: "pending_dns",
      next: { kind: "check_verification", step: formatVerificationStep(next), nextAt },
    });

  if (step.phase === "probe") {
    await settleRefusedRead(
      context,
      formatVerificationStep({ ...step, phase: "poll" }),
      () => identityGone(context),
      (failure, retryAt) => context.failure(failure, fail, retryAt),
    );
    return;
  }

  if (step.phase === "dns" && now < finalCheckAt) {
    const expected = identityRecords(domain, region);
    if (expected === null) throw new Error("a pending_dns domain without its DKIM");
    const observed = await deps.checkDns(expected);
    const seen = requiredPresent(observed);
    await context.commit({
      expectedStatus: "pending_dns",
      domain: { lastCheckedAt: now, recordStates: recordedStates(observed) },
      next: {
        kind: "check_verification",
        step: formatVerificationStep(seen ? { ...step, phase: "poll", polls: 0 } : step),
        nextAt: seen
          ? nextPollAt(now, 0, finalCheckAt)
          : Math.min(now + DNS_CHECK_MS, finalCheckAt),
      },
    });
    return;
  }

  const outcome = await context.call("getDomain", () =>
    deps.provider.getDomain(region, domain.domain),
  );
  if (outcome === null) return;
  switch (outcome.status) {
    case "ok":
      break;
    case "not_found":
      await identityGone(context);
      return;
    case "access_denied":
      // Missing, untagged, or another installation's, or a credential refused outright: the
      // credential is probed on the workspace's own tenant before reading it as gone.
      await context.defer(formatVerificationStep({ ...step, phase: "probe" }), now);
      return;
    default:
      await context.failure(outcome, fail);
      return;
  }
  const identity = outcome.value;
  if (isVerified(identity, domain)) {
    await verify(context);
    return;
  }
  if (now >= finalCheckAt) {
    // No `SUCCESS` by the window's end (ADR 0039): the identity is deleted, the claim released.
    await startRemoving(context, "expired");
    return;
  }
  if (!step.repaired && needsMailFromRepair(identity, domain)) {
    // Once a window (ADR 0039's amendment): SES does not reliably leave `FAILED` by itself.
    await context.commit({
      expectedStatus: "pending_dns",
      next: { kind: "set_mail_from", step: SET_MAIL_FROM.thenVerificationRepaired, nextAt: now },
    });
    return;
  }
  const polls = step.phase === "poll" ? step.polls + 1 : 0;
  await goTo({ ...step, phase: "poll", polls }, nextPollAt(now, polls, finalCheckAt));
}

/** DKIM and MAIL FROM both `SUCCESS`, on the MAIL FROM recorded for the domain. */
function isVerified(identity: ProviderDomain, domain: ProvisionedDomain): boolean {
  return (
    identity.verification === "success" &&
    identity.dkim.status === "success" &&
    identity.mailFrom !== null &&
    identity.mailFrom.domain === domain.mailFromDomain &&
    identity.mailFrom.status === "success"
  );
}

/**
 * Whether `set_mail_from` should run again: the MAIL FROM is not the recorded one, refuses no
 * message on an MX failure, or is `FAILED` while our check last saw its MX and SPF published.
 */
function needsMailFromRepair(identity: ProviderDomain, domain: ProvisionedDomain): boolean {
  const mailFrom = identity.mailFrom;
  if (
    mailFrom === null ||
    mailFrom.domain !== domain.mailFromDomain ||
    !mailFrom.rejectOnMxFailure
  ) {
    return true;
  }
  const seen = (purpose: "mail_from_mx" | "mail_from_spf") =>
    domain.recordStates.some((r) => r.purpose === purpose && r.state === "present");
  return mailFrom.status === "failed" && seen("mail_from_mx") && seen("mail_from_spf");
}

async function verify(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  const elsewhere = await deps.store.claimsElsewhere({
    workspaceId: job.workspaceId,
    domain: domain.domain,
    mailFromDomain: domain.mailFromDomain ?? domain.domain,
    parents: parentDomainsOf(domain.domain),
  });
  await context.commit({
    expectedStatus: "pending_dns",
    domain: { status: "verified", verifiedAt: now, expiresAt: null, dnsWarningSince: null },
    next: { kind: "check_integrity", step: null, nextAt: now + INTEGRITY_CHECK_MS },
    versioned: true,
    alerts: elsewhere.overlap ? [{ condition: "provisioning:check_verification:overlap" }] : [],
  });
}
