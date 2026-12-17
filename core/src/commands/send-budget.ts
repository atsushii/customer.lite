// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "../log";
import type { InstalledLease, LeaseReport, ProjectCommand } from "../ports";
import { startPlanLimitedRelease } from "../messages/reservations";
import { isWorkspaceClosed } from "./sender-replica";

// The project store's side of the workspace's send budget (ADR 0013, ADR 0063): leases installed
// from `WorkspaceBudget` outside a transaction, the budget's wake, and the reports of expired
// leases. `claimSend` reserves from the leases; the transitions and provider events settle.

/**
 * How long the store waits before reporting its expired leases again, when the budget's clock
 * says one has not expired yet or the budget could not be reached.
 */
export const LEASE_REPORT_RETRY_MS = 60 * 1000;

/**
 * How often the store's wake asks the budget again on its own, while a lease request is pending or
 * messages wait at the plan limit: it requests the pending lease again, so a grant that was never
 * installed is installed and later reported, and registers the project as waiting again, so a lost
 * registration does not leave its mail to be skipped.
 */
export const BUDGET_CHECK_MS = 60 * 60 * 1000;

/** The next time on the hour grid after `now` that the store's wake checks the budget. */
export function nextBudgetCheckAt(now: number): number {
  return (Math.floor(now / BUDGET_CHECK_MS) + 1) * BUDGET_CHECK_MS;
}

/**
 * Installs the grant of the store's pending lease request `leaseKey`, which the caller got from
 * `WorkspaceBudget.requestLease` with that key, and arms a wake at its expiry, when it is
 * reported. A key that is not pending installs nothing, so a retried or concurrent install of one
 * grant installs it once, and no key of another project installs here. Its units can serve the
 * messages waiting at the plan limit, which an `exhausted` answer to a concurrent request of the
 * same key may have held.
 */
export const installSendBudgetLease: ProjectCommand<
  { leaseKey: string; lease: InstalledLease },
  { installed: boolean }
> = async (tx, { leaseKey, lease }, env) => {
  const installed = await tx.sendBudget.installLease(leaseKey, lease);
  if (installed) {
    await tx.wakeAt(lease.expiresAt);
    await startPlanLimitedRelease(tx, env);
  }
  return { installed };
};

/**
 * The budget's wake (ADR 0013): units are there again, so the store's own wake releases the
 * messages waiting at the plan limit, in bounded batches, each within its 72 hours, until none is
 * left or a claim finds the budget exhausted again. Recorded in a closed store too, whose wake
 * runs again only once it reopens (ADR 0064).
 */
export const wakeForBudget: ProjectCommand<Record<string, never>, void> = async (
  tx,
  _input,
  env,
) => {
  // The budget lends again, so its last `exhausted` answer no longer stands, whether or not a
  // message waits: the next claim asks it.
  await tx.sendBudget.updateState({ exhaustedLeaseKey: null });
  await startPlanLimitedRelease(tx, env);
};

/** How many expired leases one wake reports at most; the rest wait for the next wake. */
export const LEASE_REPORT_BATCH = 20;

/**
 * The expired leases to report (ADR 0013), with their units consumed or still held, which the
 * budget has not recorded. A closed store reports none (ADR 0064): purging its
 * workspace closes its leases as consumed (ADR 0068).
 */
export const listLeaseReports: ProjectCommand<
  Record<string, never>,
  { reports: LeaseReport[]; more: boolean }
> = async (tx, _input, env) => {
  if (await isWorkspaceClosed(tx)) return { reports: [], more: false };
  const reports = await tx.sendBudget.leasesToReport(env.clock.now(), LEASE_REPORT_BATCH + 1);
  return {
    reports: reports.slice(0, LEASE_REPORT_BATCH),
    more: reports.length > LEASE_REPORT_BATCH,
  };
};

/**
 * Records what the budget answered to a lease report. `recorded`: the count is held, so the
 * lease is reported again only if it is lowered. `not_expired`: the budget's clock is behind the
 * store's, so it is reported again later. `unknown_grant`: the budget never lent it to this
 * project (for example a lease of a budget the workspace no longer reports to); reporting again
 * would be refused again, so it is logged and recorded as it is.
 */
export const recordLeaseReport: ProjectCommand<
  { report: LeaseReport; outcome: "recorded" | "not_expired" | "unknown_grant" },
  void
> = async (tx, { report, outcome }, env) => {
  if (outcome === "not_expired") {
    await tx.wakeAt(env.clock.now() + LEASE_REPORT_RETRY_MS);
    return;
  }
  if (outcome === "unknown_grant") {
    logError(`the send budget does not know lease ${report.grantId} of the project`);
  }
  await tx.sendBudget.recordReported(report);
};

/** Arms the retry of the lease reports when the budget could not take them. */
export const retryLeaseReports: ProjectCommand<Record<string, never>, void> = async (
  tx,
  _input,
  env,
) => {
  await tx.wakeAt(env.clock.now() + LEASE_REPORT_RETRY_MS);
};

/**
 * Whether the store's wake asks the budget on its own now (`BUDGET_CHECK_MS`): the pending lease
 * key to request again, and whether to register the project as waiting. Once due, it is recorded
 * as done and the next check is armed. A closed store asks nothing.
 */
export const dueBudgetCheck: ProjectCommand<
  Record<string, never>,
  { leaseKey: string | null; registerWaiting: boolean }
> = async (tx, _input, env) => {
  const none = { leaseKey: null, registerWaiting: false };
  if (await isWorkspaceClosed(tx)) return none;
  const now = env.clock.now();
  const state = await tx.sendBudget.state();
  const waiting =
    state.planLimitedRelease !== "pending" &&
    (await tx.messages.listPlanLimitedToRelease(1)).length > 0;
  // A request the budget answered exhausted is asked again only for a waiting message, or by
  // the next claim after the budget's wake; one never answered, or granted and never installed,
  // is asked again.
  const unanswered =
    state.pendingLeaseKey !== null && state.pendingLeaseKey !== state.exhaustedLeaseKey;
  if (!unanswered && !waiting) return none;
  if (state.checkedAt !== null && nextBudgetCheckAt(state.checkedAt) > now) return none;
  await tx.sendBudget.updateState({ checkedAt: now });
  await tx.wakeAt(nextBudgetCheckAt(now));
  return { leaseKey: state.pendingLeaseKey, registerWaiting: waiting };
};

/**
 * Records the budget's `exhausted` answer to the store's own check, if the request is still the
 * pending one, so the hourly check stops asking until a message waits or the budget wakes the store.
 */
export const recordBudgetExhausted: ProjectCommand<{ leaseKey: string }, void> = async (
  tx,
  input,
) => {
  const state = await tx.sendBudget.state();
  if (state.pendingLeaseKey === input.leaseKey) {
    await tx.sendBudget.updateState({ exhaustedLeaseKey: input.leaseKey });
  }
};
