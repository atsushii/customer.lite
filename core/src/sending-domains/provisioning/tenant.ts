// SPDX-License-Identifier: AGPL-3.0-only
import type { SendStream } from "../../ports";
import { confirmAccountFirst } from "./account";
import type { OnFail, StepContext } from "./context";
import { provisioningTags, taggedFor, tenantNameOf } from "./schedule";

// The workspace job `tenant` (ADR 0039, and its amendment's "Per-workspace SES tenants"): creates
// the provider tenant, or adopts one tagged for this workspace, associates it with both streams'
// configuration, one call each, then records it and starts the domains that waited for it.

/** `tenant`'s steps, one provider call each. */
const STEPS = {
  create: "create",
  read: "read",
  associateTransactional: "associate_transactional",
  associateMarketing: "associate_marketing",
} as const;

export async function runTenant(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const { provider, settings } = deps;
  const region = job.workspace.providerRegion;
  // A tenant the operator recorded meanwhile is used as it is (ADR 0039).
  if (job.workspace.providerTenant !== null) {
    await context.commit({ next: null, startWaitingDomains: { at: now } });
    return;
  }
  const fail: OnFail = async ({ providerReason }) => {
    await context.commit({
      next: null,
      failWaitingDomains: { failureReason: providerReason },
      alerts: [{ condition: "provisioning:tenant:failed", providerReason }],
    });
  };
  const tenant = tenantNameOf(settings.tenantPrefix, job.workspaceId);
  if (tenant === null) {
    // The workspace ID does not fit a tenant name; the operator records one by hand.
    await fail({ providerReason: "tenant_name_invalid" });
    return;
  }
  const goTo = (step: string) => context.commit({ next: { kind: "tenant", step, nextAt: now } });
  const tags = provisioningTags(settings.environment, job.workspaceId);

  switch (job.step ?? STEPS.create) {
    case STEPS.create: {
      const outcome = await context.call("createTenant", () =>
        provider.createTenant(region, tenant, tags),
      );
      if (outcome === null) return;
      if (outcome.status === "ok") await goTo(STEPS.associateTransactional);
      else if (outcome.status === "already_exists") await goTo(STEPS.read);
      else await context.failure(outcome, fail);
      return;
    }
    case STEPS.read: {
      const outcome = await context.call("getTenant", () => provider.getTenant(region, tenant));
      if (outcome === null) return;
      if (outcome.status === "ok") {
        // Adopted only if it carries this installation's environment and this workspace.
        if (taggedFor(outcome.value.tags, settings.environment, job.workspaceId)) {
          await goTo(STEPS.associateTransactional);
        } else {
          await fail({ providerReason: "tenant_in_use" });
        }
      } else if (outcome.status === "not_found") {
        await fail({ providerReason: "tenant_vanished" });
      } else {
        await context.failure(outcome, fail);
      }
      return;
    }
    case STEPS.associateTransactional:
    case STEPS.associateMarketing: {
      const stream: SendStream =
        job.step === STEPS.associateTransactional ? "transactional" : "marketing";
      const confirmed = await confirmAccountFirst(context, tenant, (failure) =>
        context.failure(failure, fail),
      );
      if (confirmed === "settled") return;
      const outcome = await context.call("associate", () =>
        provider.associate(region, tenant, { kind: "stream", stream }),
      );
      if (outcome === null) return;
      if (outcome.status === "ok" || outcome.status === "already_exists") {
        if (stream === "transactional") {
          await goTo(STEPS.associateMarketing);
        } else {
          // Recorded only once it exists and both streams are associated (ADR 0039, "Replication").
          await context.commit({
            next: null,
            providerTenant: tenant,
            versioned: true,
            startWaitingDomains: { at: now },
          });
        }
      } else if (outcome.status === "not_found") {
        await fail({ providerReason: "stream_configuration_missing" });
      } else {
        await context.failure(outcome, fail);
      }
      return;
    }
    default:
      throw new Error("a tenant job in an unknown step");
  }
}
