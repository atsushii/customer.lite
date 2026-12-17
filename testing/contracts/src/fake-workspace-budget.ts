// SPDX-License-Identifier: AGPL-3.0-only
import {
  assertConsumed,
  assertConsumedCount,
  assertLeaseKey,
  unitsGivenBack,
  type Clock,
  type LeaseGrant,
  type LeaseReportOutcome,
  type LeaseRequestOutcome,
  type ProjectScope,
  type WorkspaceBudget,
} from "@customer-lite/core";

/** One lease the fake lent, as the budget keeps it. */
interface FakeLease {
  grant: LeaseGrant;
  projectId: string;
  key: string;
  reportedConsumed: number | null;
}

/**
 * A `WorkspaceBudget` for the project-side tests (ADR 0013): one allowance shared by every project
 * that asks, as one organization's budget is shared by its workspaces (ADR 0068). It lends from
 * the allowance only, in leases of `leaseUnits` that last `leaseTtlMs`, keeps a granted key's
 * grant, answers reports with core's rules, and records registrations. It never wakes anyone by
 * itself; a test wakes the projects it registered. Calls can be made to throw.
 */
export function createFakeWorkspaceBudget(options: {
  clock: Clock;
  allowance: number;
  leaseUnits: number;
  leaseTtlMs: number;
}) {
  let allowanceLeft = options.allowance;
  let purged = false;
  let failures = 0;
  let sequence = 0;
  const leases = new Map<string, FakeLease>();
  const waiting: ProjectScope[] = [];
  const calls = { requestLease: 0, reportLease: 0, registerWaiting: 0 };
  const failIfAsked = () => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("fake budget: unreachable");
    }
  };

  const budget: WorkspaceBudget = {
    async requestLease(scope, idempotencyKey) {
      calls.requestLease += 1;
      failIfAsked();
      assertLeaseKey(idempotencyKey);
      if (purged) return { outcome: "purged" } satisfies LeaseRequestOutcome;
      for (const lease of leases.values()) {
        if (lease.projectId === scope.projectId && lease.key === idempotencyKey) {
          return { outcome: "granted", grant: lease.grant };
        }
      }
      if (allowanceLeft <= 0) return { outcome: "exhausted" };
      const amount = Math.min(options.leaseUnits, allowanceLeft);
      allowanceLeft -= amount;
      sequence += 1;
      const grant: LeaseGrant = {
        grantId: `lea_fake_${sequence}`,
        amount,
        expiresAt: options.clock.now() + options.leaseTtlMs,
        source: { kind: "allowance" },
      };
      leases.set(grant.grantId, {
        grant,
        projectId: scope.projectId,
        key: idempotencyKey,
        reportedConsumed: null,
      });
      return { outcome: "granted", grant };
    },
    async reportLease(scope, grantId, consumed): Promise<LeaseReportOutcome> {
      calls.reportLease += 1;
      failIfAsked();
      assertConsumedCount(consumed);
      if (purged) return { outcome: "recorded" };
      const lease = leases.get(grantId);
      if (lease === undefined || lease.projectId !== scope.projectId) {
        return { outcome: "refused", reason: "unknown_grant" };
      }
      assertConsumed(lease.grant, consumed);
      if (options.clock.now() < lease.grant.expiresAt) {
        return { outcome: "refused", reason: "not_expired" };
      }
      allowanceLeft += unitsGivenBack(
        { amount: lease.grant.amount, reportedConsumed: lease.reportedConsumed },
        consumed,
      );
      if (lease.reportedConsumed === null || consumed < lease.reportedConsumed) {
        lease.reportedConsumed = consumed;
      }
      return { outcome: "recorded" };
    },
    async registerWaiting(scope) {
      calls.registerWaiting += 1;
      failIfAsked();
      if (!waiting.some((w) => w.projectId === scope.projectId)) waiting.push(scope);
    },
  };

  return {
    budget,
    calls,
    /** Units of the allowance not lent. */
    allowanceLeft: () => allowanceLeft,
    /** Adds units, as an allowance increase does. */
    addUnits(units: number) {
      allowanceLeft += units;
    },
    /** The registered projects, which a test wakes; taking them clears the registry. */
    takeWaiting(): ProjectScope[] {
      return waiting.splice(0);
    },
    /** The consumed count the budget holds for each lease it lent, null until reported. */
    reported(): Record<string, number | null> {
      return Object.fromEntries([...leases].map(([id, lease]) => [id, lease.reportedConsumed]));
    },
    /** Units lent to `projectId` in leases not reported yet. */
    lentTo(projectId: string): number {
      let units = 0;
      for (const lease of leases.values()) {
        if (lease.projectId === projectId && lease.reportedConsumed === null) {
          units += lease.grant.amount;
        }
      }
      return units;
    },
    purge() {
      purged = true;
    },
    /** Makes the next `count` calls throw. */
    failNext(count: number) {
      failures = count;
    },
  };
}

export type FakeWorkspaceBudget = ReturnType<typeof createFakeWorkspaceBudget>;
