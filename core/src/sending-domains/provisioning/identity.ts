// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderDkim, ProviderFacts } from "../../ports";
import type { OnFail, StepContext } from "./context";
import {
  INTEGRITY_CHECK_MS,
  MAX_ATTEMPTS,
  PROVIDER_WINDOW_MS,
  UNAVAILABLE_FOR_MS,
  UNAVAILABLE_RETRY_MS,
  backoffMs,
  provisioningTags,
  taggedFor,
} from "./schedule";
import { confirmAccountFirst } from "./account";
import { confirmGoneLater } from "./integrity-step";
import { IDENTITY_READS_REFUSED, probeCredential } from "./probe";
import { domainOf, failDomain, startRemoving } from "./transitions";
import { firstVerificationStep } from "./verification-step";

// The domain jobs that set the identity up (ADR 0039 and its amendment): `create_domain`, which
// creates it or adopts one already tagged for this workspace, `set_mail_from`, and `associate`.

const dkimFact = (dkim: ProviderDkim) => ({
  tokens: [...dkim.tokens],
  signingHostedZone: dkim.signingHostedZone,
});

/**
 * `create_domain`'s steps: the create, then for `already_exists` the adoption's two reads (the
 * identity's, then its tenants'); after a refused identity read, the credential probe, and then
 * the identity read once more (`reread`), whose refusal is read as the identity being another's.
 */
const CREATE = {
  create: null,
  read: "read",
  probe: "probe",
  reread: "reread",
  tenants: "tenants",
} as const;

export async function createDomain(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const { provider, settings } = deps;
  const domain = domainOf(context);
  const region = job.workspace.providerRegion;
  const fail: OnFail = async ({ providerReason, facts }) => {
    await failDomain(
      context,
      { condition: "provisioning:create_domain:failed", providerReason },
      providerReason,
      facts,
    );
  };
  /** The next step of this job, or with `identity` its facts and the MAIL FROM setup next. */
  const goTo = (step: string | null, identity?: ProviderFacts) =>
    context.commit({
      expectedStatus: "provisioning",
      next:
        identity === undefined
          ? { kind: "create_domain", step, nextAt: now }
          : { kind: "set_mail_from", step: SET_MAIL_FROM.setup, nextAt: now },
      ...(identity === undefined ? {} : { facts: identity }),
    });
  /**
   * The identity the create found is not there to read: created again after backoff, counted, so
   * a provider whose answers keep disagreeing fails the domain rather than being called forever.
   */
  const createAgain = async () => {
    const attempts = job.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await fail({ providerReason: "identity_not_found_after_exists" });
      return;
    }
    await context.retry({
      nextAt: now + backoffMs(attempts),
      attempts,
      firstAttemptedAt: job.firstAttemptedAt ?? now,
      providerReason: "identity_not_found_after_exists",
      step: CREATE.create,
    });
  };
  /**
   * Every identity read refused (a misdeployed policy): nothing is concluded about the domain.
   * The read runs again ten minutes later with an operator alert, until the job's `unavailable`
   * day is over (counted from its first failed attempt), when the domain fails.
   */
  const identityReadsRefused = async () => {
    const firstAttemptedAt = job.firstAttemptedAt ?? now;
    const { providerReason } = IDENTITY_READS_REFUSED;
    if (now - firstAttemptedAt >= UNAVAILABLE_FOR_MS) {
      await fail({ providerReason });
      return;
    }
    await context.retry({
      nextAt: now + UNAVAILABLE_RETRY_MS,
      attempts: job.attempts,
      firstAttemptedAt,
      providerReason,
      step: CREATE.read,
      alerts: [{ condition: "provisioning:create_domain:identity_reads_refused", providerReason }],
    });
  };
  // Not ours: nothing at the provider is changed, and no identity of ours exists (ADR 0039).
  const inUse = (providerReason: string | null) =>
    context.commit({
      expectedStatus: "provisioning",
      domain: { status: "failed", failureReason: "domain_in_use" },
      next: null,
      alerts: [{ condition: "provisioning:create_domain:domain_in_use", providerReason }],
    });

  switch (job.step) {
    case CREATE.create: {
      const outcome = await context.call("createDomain", () =>
        provider.createDomain(
          region,
          domain.domain,
          provisioningTags(settings.environment, job.workspaceId),
        ),
      );
      if (outcome === null) return;
      if (outcome.status === "ok") {
        await goTo(null, { identityCreatedAt: now, dkim: dkimFact(outcome.value.dkim) });
      } else if (outcome.status === "already_exists") {
        // An identity of the name exists, maybe this workspace's own from a lost response: kept
        // as a possible create, so a removal or a failure before the adoption reads settle it
        // reads the identity before the claim is released, and never leaves ours behind.
        // A retry, not a commit, so the attempts carry over a read that then finds nothing.
        await context.retry({
          nextAt: now,
          attempts: job.attempts,
          firstAttemptedAt: job.firstAttemptedAt,
          providerReason: "already_exists",
          step: CREATE.read,
          facts: { lastUnknownCreateAt: now },
        });
      } else if (outcome.status === "unknown") {
        // The create may have taken effect: the repeat answers `already_exists` if it did.
        await context.failure(outcome, fail, { facts: { lastUnknownCreateAt: now } });
      } else {
        await context.failure(outcome, fail);
      }
      return;
    }
    case CREATE.read:
    case CREATE.reread: {
      const outcome = await context.call("getDomain", () =>
        provider.getDomain(region, domain.domain),
      );
      if (outcome === null) return;
      if (outcome.status === "ok") {
        if (taggedFor(outcome.value.tags, settings.environment, job.workspaceId)) {
          // Its DKIM is kept now; it counts as this workspace's once its tenants are read. A
          // retry, so the attempts carry on to the tenants read and its create again.
          await context.retry({
            nextAt: now,
            attempts: job.attempts,
            firstAttemptedAt: job.firstAttemptedAt,
            providerReason: null,
            step: CREATE.tenants,
            facts: { dkim: dkimFact(outcome.value.dkim) },
          });
        } else {
          await inUse(null);
        }
      } else if (outcome.status === "access_denied") {
        // Outside this installation's reach, or every identity read refused: the probe tells.
        // After it found identity reads working, the refusal is about this identity.
        if (job.step === CREATE.reread) await inUse(outcome.providerReason);
        else await context.defer(CREATE.probe, now);
      } else if (outcome.status === "not_found") {
        await createAgain();
      } else {
        // A failed re-read retries from the first read, so its refusal is probed afresh.
        await context.failure(outcome, fail, { step: CREATE.read });
      }
      return;
    }
    case CREATE.probe: {
      // ADR 0039, amendment "Tenant calls first, and a refused identity read": the refusal reads
      // as `domain_in_use` (as decided) only once the probe found identity reads working.
      const probe = await probeCredential(context);
      if (probe === null) return;
      if (probe === "works") await context.defer(CREATE.reread, now);
      else if (probe.providerReason === IDENTITY_READS_REFUSED.providerReason) {
        await identityReadsRefused();
      } else await context.failure(probe, fail, { step: CREATE.read });
      return;
    }
    case CREATE.tenants: {
      const tenant = job.workspace.providerTenant;
      const confirmed = await confirmAccountFirst(context, tenant, (failure) =>
        context.failure(failure, fail),
      );
      if (confirmed === "settled") return;
      const outcome = await context.call("listTenantsOf", () =>
        provider.listTenantsOf(region, domain.domain),
      );
      if (outcome === null) return;
      if (outcome.status === "ok") {
        const othersOnly =
          outcome.value.more || outcome.value.tenants.some((listed) => listed !== tenant);
        if (othersOnly) await inUse("associated_elsewhere");
        else await goTo(null, { identityCreatedAt: now });
      } else if (outcome.status === "not_found") {
        await createAgain();
      } else {
        await context.failure(outcome, fail);
      }
      return;
    }
    default:
      throw new Error("a create_domain job in an unknown step");
  }
}

/**
 * `set_mail_from`'s steps, which name what follows it: the identity's setup (`associate`), or a
 * repair of a verified domain's MAIL FROM (`check_integrity`) or of a `pending_dns` one's
 * (`check_verification`, which may repair once more in its window, or not, once it did).
 */
export const SET_MAIL_FROM = {
  setup: null,
  thenIntegrity: "then_integrity",
  thenVerification: "then_verification",
  thenVerificationRepaired: "then_verification_repaired",
} as const;

export async function setMailFrom(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  const region = job.workspace.providerRegion;
  if (domain.mailFromDomain === null)
    throw new Error("a runtime domain without its MAIL FROM domain");
  const mailFromDomain = domain.mailFromDomain;
  const followUp = () => {
    switch (job.step) {
      case SET_MAIL_FROM.setup:
        return { kind: "associate" as const, step: null, nextAt: now };
      case SET_MAIL_FROM.thenIntegrity:
        return { kind: "check_integrity" as const, step: null, nextAt: now + INTEGRITY_CHECK_MS };
      case SET_MAIL_FROM.thenVerification:
        return {
          kind: "check_verification" as const,
          step: firstVerificationStep(false),
          nextAt: now,
        };
      case SET_MAIL_FROM.thenVerificationRepaired:
        return {
          kind: "check_verification" as const,
          step: firstVerificationStep(true),
          nextAt: now,
        };
      default:
        throw new Error("a set_mail_from job in an unknown step");
    }
  };
  const fail: OnFail = async ({ providerReason }) => {
    const alert = { condition: "provisioning:set_mail_from:failed" as const, providerReason };
    if (job.step === SET_MAIL_FROM.setup) {
      await failDomain(context, alert, providerReason);
      return;
    }
    // A failed repair only alerts: an outage never removes a domain (ADR 0039's amendment).
    await context.commit({ expectedStatus: domain.status, next: followUp(), alerts: [alert] });
  };
  const outcome = await context.call("setMailFrom", () =>
    deps.provider.setMailFrom(region, domain.domain, mailFromDomain),
  );
  if (outcome === null) return;
  if (outcome.status === "ok") {
    await context.commit({ expectedStatus: domain.status, next: followUp() });
  } else if (outcome.status === "not_found") {
    // The identity is gone, read as for `getDomain`.
    await identityGone(context);
  } else {
    await context.failure(outcome, fail);
  }
}

/** `associate`: the identity with the workspace's tenant; then the provider's window starts. */
export async function associateDomain(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  const fail: OnFail = async ({ providerReason }) => {
    await failDomain(
      context,
      { condition: "provisioning:associate:failed", providerReason },
      providerReason,
    );
  };
  const tenant = job.workspace.providerTenant;
  if (tenant === null) {
    await fail({ providerReason: "provider_tenant_missing" });
    return;
  }
  const confirmed = await confirmAccountFirst(context, tenant, (failure) =>
    context.failure(failure, fail),
  );
  if (confirmed === "settled") return;
  const outcome = await context.call("associate", () =>
    deps.provider.associate(job.workspace.providerRegion, tenant, {
      kind: "domain",
      domain: domain.domain,
    }),
  );
  if (outcome === null) return;
  if (outcome.status === "ok" || outcome.status === "already_exists") {
    const createdAt = domain.identityCreatedAt ?? now;
    await context.commit({
      expectedStatus: "provisioning",
      domain: { status: "pending_dns", expiresAt: createdAt + PROVIDER_WINDOW_MS },
      next: { kind: "check_verification", step: firstVerificationStep(false), nextAt: now },
    });
  } else if (outcome.status === "not_found") {
    await fail({ providerReason: "association_target_missing" });
  } else {
    await context.failure(outcome, fail);
  }
}

/**
 * The identity is gone (ADR 0039's table, `getDomain` `not_found`): a verified domain is revoked
 * with an operator alert; any other goes to `removing` with reason `failed`, which finds nothing
 * to delete.
 */
export function identityGone(context: StepContext): Promise<boolean> {
  const domain = domainOf(context);
  if (domain.status === "verified") {
    // Revoked only once the integrity read finds it gone again an hour later, as for its own read.
    return context.commit({ expectedStatus: "verified", ...confirmGoneLater(context.now) });
  }
  const condition =
    context.job.kind === "set_mail_from"
      ? "provisioning:set_mail_from:failed"
      : "provisioning:check_verification:failed";
  return startRemoving(context, "failed", {
    failureReason: "identity_gone",
    alerts: [{ condition, providerReason: "identity_gone" }],
  });
}
