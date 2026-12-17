// SPDX-License-Identifier: AGPL-3.0-only
// The scheduled tasks (ADR 0079, decision 1), each named by the cron a root schedules it on.
import {
  ENDED_INVITATION_RETENTION_MS,
  expireCheckoutsOfOrganizationsWithNoOpenWorkspace,
  logError,
  pushDueAllowances,
} from "@customer-lite/core";
import { cloudModeStoresOf, type Ports } from "./ports";
import { PROVISIONING_BACKSTOP_CRON, wakeEveryProvisioningRunner } from "./provisioning";
import { signInOrLog } from "./sign-in";
import {
  billingNoticesOf,
  budgetSourcesOf,
  checkoutExpiryOf,
  controlPlaneAlertsOf,
} from "./wiring";

/**
 * The daily cron that deletes expired sign-in rows (ADR 0040). The `triggers`
 * of apps/workers/wrangler.jsonc, its test configuration, and the managed
 * service's rendered configuration must list exactly this; their tests check it.
 */
export const SIGN_IN_CLEANUP_CRON = "17 3 * * *";

/**
 * The minute cron of the allowance pushes (ADR 0068): it pushes each organization's allowance
 * whose next push is due. Only a configuration that binds the send budget lists it.
 */
export const BUDGET_PUSH_CRON = "* * * * *";

/**
 * Runs the task a root scheduled on `cron`; an unknown cron is logged and ignored. The backstop
 * cron wakes every allowed Region's provisioning runner. The daily cron (ADR 0040): expired sessions, verifications, and auth rate-limit
 * rows; and invitations no longer needed (ADR 0070). The minute cron, which the cloud root's
 * rendered config schedules where the budget is bound: the due allowance pushes, then, wherever a
 * payment processor is wired, the expiry of the open credit-pack checkouts of organizations with
 * no open workspace that a close could not expire (ADR 0064, amendment of 2026-11-28; ADR 0068,
 * amendment of 2026-11-29), after the pushes, so the processor never delays them.
 */
export async function runScheduledTask(cron: string, ports: Ports): Promise<void> {
  // The provisioning runners' backstop (ADR 0039), which only a configuration whose root hosts the
  // runners schedules.
  if (cron === PROVISIONING_BACKSTOP_CRON) {
    await wakeEveryProvisioningRunner(ports);
    return;
  }
  if (cron === BUDGET_PUSH_CRON) {
    const sources = budgetSourcesOf(ports);
    if (sources?.budget == null) {
      logError("the allowance push cron runs where no send budget is bound");
    } else {
      // Resolves either way: a push that failed stays due, and the next minute's run retries it.
      const notices = billingNoticesOf(ports);
      await pushDueAllowances({
        ...sources,
        alerts: controlPlaneAlertsOf(ports),
        renewalNotices:
          notices === null
            ? null
            : { notices, marks: cloudModeStoresOf(ports.extensions).organizationBilling },
      });
    }
    const checkoutExpiry = checkoutExpiryOf(ports);
    // Resolves either way: a checkout still open stays recorded, and the next run retries it.
    if (checkoutExpiry !== null) {
      await expireCheckoutsOfOrganizationsWithNoOpenWorkspace(checkoutExpiry, ports.clock.now());
    }
    return;
  }
  if (cron !== SIGN_IN_CLEANUP_CRON) {
    logError(`ignoring an unknown cron trigger ${cron}`);
    return;
  }
  // Each resolves either way: the next day's run deletes what this one left.
  try {
    await signInOrLog(ports)?.deleteExpiredRows();
  } catch (error) {
    logError("sign_in_cleanup_failed", error);
  }
  try {
    await ports.stores.invitations.deleteEnded(ports.clock.now() - ENDED_INVITATION_RETENTION_MS);
  } catch (error) {
    logError("invitation_cleanup_failed", error);
  }
}
