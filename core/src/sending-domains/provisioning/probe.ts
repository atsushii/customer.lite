// SPDX-License-Identifier: AGPL-3.0-only
import type { ProvisioningFailure } from "../../ports";
import type { StepContext } from "./context";

/** A probe's answer when the provider refused the read of the installation's own identity. */
export const IDENTITY_READS_REFUSED = {
  status: "unavailable",
  providerReason: "identity_reads_refused",
} as const satisfies ProvisioningFailure;

/**
 * Tells apart the two readings of a refused `getDomain` (ADR 0039, amendments of 2026-11-29: "the
 * runner's core", "Tenant calls first, and a refused identity read", whose outcomes these are, and
 * "An installation-owned probe identity", which names the identity read). The provisioning credential
 * reaches identities only by their environment tag, so the provider refuses a read of one that
 * does not exist, is untagged, or is another installation's, as it refuses every read of a
 * credential that is detached, denied outright, or whose policy is misdeployed.
 *
 * The probe reads the identity the installation owns in the Region (`settings.probeDomains`), named
 * by its configuration, never one taken from a workspace's data. Answered (`ok` or `not_found`),
 * identity reads work, and the refusal was about the domain's identity, which is then outside this installation's reach (`works`). Refused
 * too, nothing is concluded (`IDENTITY_READS_REFUSED`, read as `unavailable`), nor when its read is
 * rejected (`unavailable`, keeping the reason). Where the installation names none in the Region, a
 * read of the workspace's own tenant, which the credential reaches by name, stands in: answered,
 * `works`; refused or failed, nothing is concluded. Null while the pacing defers.
 */
export async function probeCredential(
  context: StepContext,
): Promise<"works" | ProvisioningFailure | null> {
  const { deps, job } = context;
  const region = job.workspace.providerRegion;
  const probeDomain = deps.settings.probeDomains.get(region);
  if (probeDomain !== undefined) {
    const outcome = await context.call("getDomain", () =>
      deps.provider.getDomain(region, probeDomain),
    );
    if (outcome === null) return null;
    if (outcome.status === "ok" || outcome.status === "not_found") return "works";
    if (outcome.status === "access_denied") return IDENTITY_READS_REFUSED;
    // A refusal of the probe identity's read tells nothing about this job's domain, so it is not
    // this job's definite refusal: nothing is concluded.
    return outcome.status === "rejected"
      ? { status: "unavailable", providerReason: outcome.providerReason }
      : outcome;
  }
  const tenant = job.workspace.providerTenant;
  if (tenant === null) return { status: "unavailable", providerReason: "provider_tenant_missing" };
  const outcome = await context.call("getTenant", () => deps.provider.getTenant(region, tenant));
  if (outcome === null) return null;
  return outcome.status === "ok" || outcome.status === "not_found" ? "works" : outcome;
}

/**
 * The step after a refused read: the probe, then `gone` if the credential works, or the failure
 * policy if it does not, retrying at `readStep`, the read it followed: a probe tells about the
 * refusal just before it, so a later probe follows a fresh read. Nothing while the pacing defers.
 */
export async function settleRefusedRead(
  context: StepContext,
  readStep: string | null,
  gone: () => Promise<unknown>,
  failed: (failure: ProvisioningFailure, retryAt: { step: string | null }) => Promise<void>,
): Promise<void> {
  const probe = await probeCredential(context);
  if (probe === null) return;
  if (probe === "works") await gone();
  else await failed(probe, { step: readStep });
}
