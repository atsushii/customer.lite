// SPDX-License-Identifier: AGPL-3.0-only
import type { ObservedDnsRecord, ProviderDomain, ProvisionedDomain } from "../../ports";
import type { AlertOf, OnFail, StepContext } from "./context";
import { allPresent, identityRecords, recordedStates, requiredBad } from "./dns-check";
import { mailDnsWarning } from "./dns-warning-mail";
import { INTEGRITY_STEP, confirmGoneLater } from "./integrity-step";
import { SET_MAIL_FROM } from "./identity";
import { settleRefusedRead } from "./probe";
import { INTEGRITY_CHECK_MS, PROVIDER_WINDOW_MS, taggedFor } from "./schedule";
import { domainOf, startRemoving } from "./transitions";

// `check_integrity` (ADR 0039 and its amendment): once a day, one paced `getDomain` of each
// verified runtime domain and our DNS check of its records. Only DKIM `FAILED` or a gone identity
// revokes; a MAIL FROM `FAILED` takes the domain back to `pending_dns`, keeping its claim; a
// changed tag or MAIL FROM alerts, and the MAIL FROM is set back. Our DNS check never stops
// sending: records it finds missing raise the domain's DNS warning and mail its admins once, and
// DKIM missing three days in a row alerts the operator. An identity found gone, or refused while
// the credential works, is read again an hour later and revoked only if it is gone again, so one
// odd answer, or a policy change that breaks only the identity permissions, does not stop a
// domain's sending at once.

const STEP = INTEGRITY_STEP;

/** DKIM checks in a row that did not find every DKIM record, at which the operator is alerted. */
export const DKIM_MISSING_ALERT_AT = 3;

export async function checkIntegrity(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  const region = job.workspace.providerRegion;
  const tomorrow = {
    kind: "check_integrity" as const,
    step: null,
    nextAt: now + INTEGRITY_CHECK_MS,
  };
  // A failure of the read only alerts: an outage never removes a verified domain.
  const fail: OnFail = async ({ providerReason }) => {
    await context.commit({
      expectedStatus: "verified",
      next: tomorrow,
      alerts: [{ condition: "provisioning:check_integrity:failed", providerReason }],
    });
  };
  const revoke = (providerReason: string) =>
    startRemoving(context, "revoked", {
      alerts: [{ condition: "provisioning:check_integrity:revoked", providerReason }],
    });
  const confirming = job.step === STEP.confirm || job.step === STEP.confirmProbe;
  const gone = () =>
    confirming
      ? revoke("identity_gone")
      : context.commit({ expectedStatus: "verified", ...confirmGoneLater(now) });

  if (job.step === STEP.probe || job.step === STEP.confirmProbe) {
    await settleRefusedRead(
      context,
      confirming ? STEP.confirm : STEP.read,
      gone,
      (failure, retryAt) => context.failure(failure, fail, retryAt),
    );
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
      await gone();
      return;
    case "access_denied":
      await context.defer(confirming ? STEP.confirmProbe : STEP.probe, now);
      return;
    default:
      await context.failure(outcome, fail);
      return;
  }
  const identity = outcome.value;
  if (identity.dkim.status === "failed") {
    await revoke("dkim_failed");
    return;
  }
  const alerts: AlertOf[] = [];
  if (!taggedFor(identity.tags, deps.settings.environment, job.workspaceId)) {
    alerts.push({
      condition: "provisioning:check_integrity:changed",
      providerReason: "tags_changed",
    });
  }
  if (
    identity.mailFrom?.domain === domain.mailFromDomain &&
    identity.mailFrom?.status === "failed"
  ) {
    // Out of the sender setup and the replicas, its claim, identity, and DKIM kept, so the user
    // fixes the MAIL FROM records and nothing else; a new window starts.
    await context.commit({
      expectedStatus: "verified",
      domain: { status: "pending_dns", expiresAt: now + PROVIDER_WINDOW_MS, dnsWarningSince: null },
      next: { kind: "set_mail_from", step: SET_MAIL_FROM.thenVerification, nextAt: now },
      versioned: true,
      alerts: [
        ...alerts,
        {
          condition: "provisioning:check_integrity:mail_from_failed",
          providerReason: "mail_from_failed",
        },
      ],
    });
    return;
  }
  if (mailFromChanged(identity, domain)) {
    await context.commit({
      expectedStatus: "verified",
      next: { kind: "set_mail_from", step: SET_MAIL_FROM.thenIntegrity, nextAt: now },
      alerts: [
        ...alerts,
        { condition: "provisioning:check_integrity:changed", providerReason: "mail_from_changed" },
      ],
    });
    return;
  }
  await recordDnsCheck(context, domain, alerts, tomorrow);
}

function mailFromChanged(identity: ProviderDomain, domain: ProvisionedDomain): boolean {
  const mailFrom = identity.mailFrom;
  return (
    mailFrom === null || mailFrom.domain !== domain.mailFromDomain || !mailFrom.rejectOnMxFailure
  );
}

/** Our DNS check of a verified domain, which changes nothing at the provider and stops no sending. */
async function recordDnsCheck(
  context: StepContext,
  domain: ProvisionedDomain,
  alerts: AlertOf[],
  next: { kind: "check_integrity"; step: null; nextAt: number },
): Promise<void> {
  const { deps, job, now } = context;
  const expected = identityRecords(domain, job.workspace.providerRegion);
  if (expected === null) throw new Error("a verified runtime domain without its DKIM");
  const observed = await deps.checkDns(expected);
  const dkimMissingChecks = dkimMissingAfter(domain.dkimMissingChecks, observed);
  if (
    dkimMissingChecks === DKIM_MISSING_ALERT_AT &&
    domain.dkimMissingChecks < DKIM_MISSING_ALERT_AT
  ) {
    alerts.push({ condition: "provisioning:check_integrity:dkim_missing" });
  }
  const warned = requiredBad(observed);
  const cleared = allPresent(observed, ["dkim", "mail_from_mx", "mail_from_spf"]);
  const dnsWarningSince = warned
    ? (domain.dnsWarningSince ?? now)
    : cleared
      ? null
      : domain.dnsWarningSince;
  const committed = await context.commit({
    expectedStatus: "verified",
    domain: {
      lastCheckedAt: now,
      recordStates: recordedStates(observed),
      dkimMissingChecks,
      dnsWarningSince,
    },
    next,
    alerts,
  });
  if (committed && dnsWarningSince !== null) await mailDnsWarning(context, domain, observed);
}

/** The count of daily checks in a row that did not see every DKIM record; a check without an answer keeps it. */
function dkimMissingAfter(count: number, observed: readonly ObservedDnsRecord[]): number {
  if (requiredBad(observed, ["dkim"])) return count + 1;
  return allPresent(observed, ["dkim"]) ? 0 : count;
}
