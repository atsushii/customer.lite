// SPDX-License-Identifier: AGPL-3.0-only
import type { ProvisioningFailure } from "../../ports";
import type { StepContext } from "./context";

/** What a step does when the confirming read finds the workspace's tenant gone. */
export type OnTenantMissing = () => Promise<unknown>;

/**
 * Tenant calls first (ADR 0039, amendment "Tenant calls first, and a refused identity read", of
 * 2026-11-29): before a runner's first call that names a resource by ARN (`ARN_NAMED_CALLS`:
 * `associate`, `disassociate`, `listTenantsOf`), a tenant answer. The provider builds those ARNs
 * from its configured account and checks a tenant's ARN against it, so a wrong account answers
 * on a tenant call, before an ARN of another account can read as not found. Any tenant answer of
 * this runner counts (`StepContext.call`); this reads the workspace's tenant when none has come
 * since the runner started.
 *
 * `"proceed"` when the step may make its ARN-named call now. Otherwise `"settled"`: this step made
 * the read and runs again on the runner's next tick after an `ok`, or settled the job through
 * `failed`, or through `missing` when the tenant is not there (by default `failed` with
 * `provider_tenant_missing`), or waits for the pacing.
 */
export async function confirmAccountFirst(
  context: StepContext,
  tenant: string | null,
  failed: (failure: ProvisioningFailure) => Promise<void>,
  missing?: OnTenantMissing,
): Promise<"proceed" | "settled"> {
  if (context.accountConfirmed()) return "proceed";
  const onMissing =
    missing ?? (() => failed({ status: "unavailable", providerReason: "provider_tenant_missing" }));
  if (tenant === null) {
    await onMissing();
    return "settled";
  }
  const { job, now } = context;
  const outcome = await context.call("getTenant", () =>
    context.deps.provider.getTenant(job.workspace.providerRegion, tenant),
  );
  if (outcome === null) return "settled";
  if (outcome.status === "ok") await context.defer(job.step, now);
  else if (outcome.status === "not_found") await onMissing();
  else await failed(outcome);
  return "settled";
}
