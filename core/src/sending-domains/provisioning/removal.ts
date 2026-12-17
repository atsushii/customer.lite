// SPDX-License-Identifier: AGPL-3.0-only
import type { ProvisionedDomainChange, ProvisioningFailure } from "../../ports";
import { confirmAccountFirst } from "./account";
import type { AlertOf, OnFail, StepContext } from "./context";
import { settleRefusedRead } from "./probe";
import {
  DELIVERY_LEASE_MS,
  REPLICA_RECHECK_MS,
  UNKNOWN_CREATE_SETTLE_MS,
  taggedFor,
} from "./schedule";
import { domainOf } from "./transitions";

// `remove_domain` (ADR 0039): waits for the replicas when the domain left `verified`, then reads
// the identity, disassociates it from the tenant, and deletes it, one paced call each, before the
// claim is released. It never fails: it keeps the claim and retries with backoff for as long as
// it takes, alerting once a day. A refused read is settled by the credential probe, so a domain
// whose identity was never created, or is not this installation's, does not hold its claim forever.

const STEPS = {
  start: null,
  read: "read",
  probe: "probe",
  disassociate: "disassociate",
  delete: "delete",
} as const;

const NEVER_FAILS = {
  neverFails: { retryingAlert: "provisioning:remove_domain:retrying" as const },
};
const neverCalled: OnFail = () => {
  throw new Error("remove_domain never fails");
};

/** Where the domain goes once its identity is deleted, by the reason it is `removing`. */
function finalChange(domain: ReturnType<typeof domainOf>): ProvisionedDomainChange {
  const cleared = { removalReason: null, identityDeleted: true as const };
  switch (domain.removalReason) {
    case "removed":
      return { deleteRow: true };
    case "expired":
      return { ...cleared, status: "expired", expiresAt: null };
    case "revoked":
      return { ...cleared, status: "failed", failureReason: "revoked" };
    case "failed":
    case null:
      return { ...cleared, status: "failed" };
  }
}

export async function removeDomain(context: StepContext): Promise<void> {
  const { deps, job, now } = context;
  const domain = domainOf(context);
  const region = job.workspace.providerRegion;
  const goTo = (step: string | null, nextAt: number, alerts: readonly AlertOf[] = []) =>
    context.commit({
      expectedStatus: "removing",
      next: { kind: "remove_domain", step, nextAt },
      alerts,
    });
  /** Not counted as an attempt: the job waits, or moves on to a step that follows a normal answer. */
  const wait = (step: string | null, nextAt: number) => context.defer(step, nextAt);
  const finish = (alerts: readonly AlertOf[] = []) =>
    context.commit({
      expectedStatus: "removing",
      // Read with the domain: a user's removal meanwhile makes this stale, and it runs again.
      expectedRemovalReason: domain.removalReason,
      domain: finalChange(domain),
      next: null,
      alerts,
    });
  /** The identity is not there: done, unless a create's late effect may still show (ADR 0039). */
  const gone = () => {
    const settleAt = (domain.lastUnknownCreateAt ?? -Infinity) + UNKNOWN_CREATE_SETTLE_MS;
    return now < settleAt ? wait(STEPS.read, settleAt) : finish();
  };

  switch (job.step) {
    case STEPS.start: {
      if (job.version !== null) {
        const replicated = job.workspace.replicatedSenderVersion >= job.version;
        if (!replicated && now < (job.waitUntil ?? 0)) {
          await wait(STEPS.start, now + REPLICA_RECHECK_MS);
          return;
        }
        // One delivery lease longer, so a message claimed just before the replica changed can
        // finish; past the bound without every store, it goes on with an alert.
        await goTo(
          STEPS.read,
          now + DELIVERY_LEASE_MS,
          replicated ? [] : [{ condition: "provisioning:remove_domain:replication_late" }],
        );
        return;
      }
      if (domain.identityCreatedAt === null && domain.lastUnknownCreateAt === null) {
        // Never created: nothing to delete.
        await finish();
        return;
      }
      await goTo(STEPS.read, now);
      return;
    }
    case STEPS.read: {
      const outcome = await context.call("getDomain", () =>
        deps.provider.getDomain(region, domain.domain),
      );
      if (outcome === null) return;
      if (outcome.status === "ok") {
        if (taggedFor(outcome.value.tags, deps.settings.environment, job.workspaceId)) {
          await goTo(STEPS.disassociate, now);
        } else {
          // Another workspace's or installation's identity of the name: never deleted by us.
          await finish([
            { condition: "provisioning:remove_domain:domain_in_use", providerReason: "not_ours" },
          ]);
        }
      } else if (outcome.status === "not_found") {
        await gone();
      } else if (outcome.status === "access_denied") {
        await wait(STEPS.probe, now);
      } else {
        await context.failure(outcome, neverCalled, NEVER_FAILS);
      }
      return;
    }
    case STEPS.probe: {
      await settleRefusedRead(context, STEPS.read, gone, (failure, retryAt) =>
        context.failure(failure, neverCalled, { ...NEVER_FAILS, ...retryAt }),
      );
      return;
    }
    case STEPS.disassociate: {
      const tenant = job.workspace.providerTenant;
      if (tenant === null) {
        await goTo(STEPS.delete, now);
        return;
      }
      const failed = (failure: ProvisioningFailure) =>
        context.failure(failure, neverCalled, NEVER_FAILS);
      // A tenant gone at the provider has nothing to disassociate; the identity is deleted by name.
      const toDelete = () => goTo(STEPS.delete, now);
      if ((await confirmAccountFirst(context, tenant, failed, toDelete)) === "settled") return;
      const outcome = await context.call("disassociate", () =>
        deps.provider.disassociate(region, tenant, { kind: "domain", domain: domain.domain }),
      );
      if (outcome === null) return;
      if (outcome.status === "ok" || outcome.status === "not_found") await goTo(STEPS.delete, now);
      else await context.failure(outcome, neverCalled, NEVER_FAILS);
      return;
    }
    case STEPS.delete: {
      const outcome = await context.call("deleteDomain", () =>
        deps.provider.deleteDomain(region, domain.domain),
      );
      if (outcome === null) return;
      if (outcome.status === "ok") await finish();
      else if (outcome.status === "not_found") await gone();
      else await context.failure(outcome, neverCalled, NEVER_FAILS);
      return;
    }
    default:
      throw new Error("a remove_domain job in an unknown step");
  }
}
