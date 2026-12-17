// SPDX-License-Identifier: AGPL-3.0-only
import type { ProjectScope } from "../auth/scope";
import type { ProjectCommands } from "../commands";
import type { WorkspaceBudget } from "../ports";
import { logError } from "../log";
import { runWake, type BoundExecute, type WakeItemFailure } from "../wake";

/**
 * Reports the project's expired leases to the budget, outside any transaction, as part of the
 * store's wake (ADR 0013): each with its units consumed or still held, so the budget takes back
 * the rest. A report is repeat-safe, and a lower count later (a release, a suppression drop) gives
 * back the difference. Answers whether expired leases are left for another round, and whether
 * the budget could not be reached for one, which the caller retries later. Leases the budget's
 * clock says have not expired yet are not left for another round: their own retry wake reports
 * them. A failure of the store itself throws.
 */
export async function reportExpiredLeases(
  execute: BoundExecute<ProjectCommands>,
  scope: ProjectScope,
  budget: WorkspaceBudget,
): Promise<{ more: boolean; unreachable: boolean }> {
  const { reports, more } = await execute("listLeaseReports", {});
  let unreachable = false;
  let recorded = 0;
  for (const report of reports) {
    let answer;
    try {
      answer = await budget.reportLease(scope, report.grantId, report.consumed);
    } catch {
      unreachable = true;
      continue;
    }
    if (answer.outcome === "recorded" || answer.reason !== "not_expired") recorded += 1;
    await execute("recordLeaseReport", {
      report,
      outcome: answer.outcome === "recorded" ? "recorded" : answer.reason,
    });
  }
  return { more: more && recorded > 0, unreachable };
}

/**
 * Asks the budget again on its own when the store's check is due (`dueBudgetCheck`): requests the
 * pending lease again and installs its grant, and registers the project as waiting. A budget that
 * cannot be reached is asked at the next check. Answers whether it installed a lease, whose units
 * may release plan-limited messages in another round of the wake.
 */
async function checkBudget(
  execute: BoundExecute<ProjectCommands>,
  scope: ProjectScope,
  budget: WorkspaceBudget,
): Promise<{ installed: boolean }> {
  const check = await execute("dueBudgetCheck", {});
  let installed = false;
  if (check.leaseKey !== null) {
    const leaseKey = check.leaseKey;
    const answer = await unlessUnreachable(() => budget.requestLease(scope, leaseKey));
    if (answer?.outcome === "granted") {
      const { grantId, amount, expiresAt, source } = answer.grant;
      ({ installed } = await execute("installSendBudgetLease", {
        leaseKey,
        lease: { grantId, amount, expiresAt, source },
      }));
    } else if (answer?.outcome === "exhausted") {
      await execute("recordBudgetExhausted", { leaseKey });
    }
  }
  if (check.registerWaiting) await unlessUnreachable(() => budget.registerWaiting(scope));
  return { installed };
}

/**
 * A call to the budget, or null when it could not be reached, which is logged: the store's next
 * check asks again. A failure of the store itself is never caught here.
 */
async function unlessUnreachable<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    logError("the send budget could not be asked again for the project");
    return null;
  }
}

/**
 * A project store's wake (ADR 0011), then, where the root's sends draw on a budget, the reports of
 * its expired leases and the store's own check of the budget (ADR 0013). Due work remains if
 * either has more. A budget that cannot be reached delays only the reports, by
 * `LEASE_REPORT_RETRY_MS`, and the check, to the next one. Every composition root's wake handler
 * is this, with its budget or null.
 */
export async function runWakeWithBudget(
  execute: BoundExecute<ProjectCommands>,
  scope: ProjectScope,
  budget: WorkspaceBudget | null,
  onItemFailure?: (failure: WakeItemFailure) => void,
): Promise<{ more: boolean }> {
  const wake = await runWake(execute, onItemFailure);
  if (budget === null) return wake;
  const reports = await reportExpiredLeases(execute, scope, budget);
  if (reports.unreachable) {
    logError("the send budget could not take a lease report of the project");
    await execute("retryLeaseReports", {});
  }
  const check = await checkBudget(execute, scope, budget);
  return { more: wake.more || reports.more || check.installed };
}
