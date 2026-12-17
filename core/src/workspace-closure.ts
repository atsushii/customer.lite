// SPDX-License-Identifier: AGPL-3.0-only
import { ActionError } from "./actions/define";
import {
  notifyNoOpenWorkspace,
  type NoWorkspaceNoticeDeps,
  type NoWorkspaceNoticeOutcome,
} from "./billing/notices";
import { expireOpenCheckouts, type CheckoutExpiryDeps } from "./credit-checkouts";
import { logError } from "./log";
import type { Clock, ControlStore, SystemMail, SystemMailer } from "./ports";
import { systemMailTime } from "./system-mail";
import {
  replicateSenderSetup,
  type ReplicationResult,
  type SenderReplicationDeps,
} from "./sending-domains/sender-setup";

// The operator closes a workspace and reopens it (ADR 0064). Close records the time and
// replicates the state to the workspace's project stores, which then do no work of their own;
// it deletes and revokes nothing, so a reopen restores the workspace as it was. The purge, after
// the grace period, is a separate step.

/** The grace period between a closure and the earliest purge when `WORKSPACE_PURGE_GRACE_DAYS` is unset. */
export const DEFAULT_PURGE_GRACE_DAYS = 7;
/** The longest grace period, so a purge always falls within 30 days of the closure. */
export const MAX_PURGE_GRACE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The grace period of `WORKSPACE_PURGE_GRACE_DAYS`, the one rule of both targets: unset or empty
 * gives the default, a whole number of days from 0 to `MAX_PURGE_GRACE_DAYS` gives itself, and
 * anything else gives null, which the composition root refuses at startup.
 */
export function parsePurgeGraceDays(value: string | undefined): number | null {
  if (value === undefined || value === "") return DEFAULT_PURGE_GRACE_DAYS;
  if (!/^\d{1,2}$/.test(value)) return null;
  const days = Number(value);
  return days <= MAX_PURGE_GRACE_DAYS ? days : null;
}

export interface WorkspaceClosureDeps extends SenderReplicationDeps {
  controlStore: Pick<ControlStore, "adminAddressesOf">;
  clock: Clock;
  /** Mails the workspace's admins at a closure (ADR 0029). */
  mailer: SystemMailer;
  purgeGraceDays: number;
  /** Where an admin asks for the closure to be reversed (`CONTACT_URL`); null when unset. */
  contactUrl: string | null;
  /**
   * What expires the open credit-pack checkouts of the workspace's organization at the close of
   * its last open workspace; null where none are sold.
   */
  checkoutExpiry: CheckoutExpiryDeps | null;
  /**
   * Mails the organization's admins when its last open workspace is closed while it has a
   * subscription in force (ADR 0068); null where nothing sells subscriptions.
   */
  organizationNotices: NoWorkspaceNoticeDeps | null;
}

/** What a close did: the replication, the closure's times, and the admins it mailed. */
export interface ClosureResult extends ReplicationResult {
  closedAt: number;
  /** When the grace period ends: the earliest time the purge accepts. */
  purgeAfter: number;
  /**
   * The admins mailed and those whose mail failed; null when this call mailed no one: while a
   * store has not taken the state, and at a repeat after every admin's mail was accepted.
   */
  adminMail: { mailed: number; failed: number } | null;
  /**
   * The mail to the organization's admins when this was its last open workspace and it has a
   * subscription in force (`notifyNoOpenWorkspace`), once per such closure, whatever `adminMail`
   * did; null when none was due, a store has not taken the state, or it was sent before.
   */
  organizationMail: NoWorkspaceNoticeOutcome | null;
}

const workspaceNotFound = () => new ActionError("not_found", "workspace not found");

/**
 * Closes the workspace (ADR 0064): records its closing time, keeping the first one on a repeat,
 * and replicates the state to each project store. The first call after which every store has
 * taken it mails each admin with a verified address the purge date and how to ask for a reopen,
 * so a forged request is noticed within the grace period. Admins are mailed once a closure: a
 * repeat after a failed store, or after an admin's mail failed, mails them all then, and a repeat
 * after every admin's mail was accepted, a purge started or not, mails no one again. Each call
 * also expires the open credit-pack checkouts of the workspace's organization once none of its
 * workspaces is open, so none is paid to an organization with no open workspace (ADR 0068,
 * amendment of 2026-11-29); one that fails changes nothing of the close, and the minute job
 * retries it. The organization's credits stay with it until they expire.
 */
export async function closeWorkspace(
  deps: WorkspaceClosureDeps,
  workspaceId: string,
): Promise<ClosureResult> {
  const closed = await deps.senderSetup.closeWorkspace(workspaceId, deps.clock.now());
  if (closed === null) throw workspaceNotFound();
  const replication = await replicateSenderSetup(deps, workspaceId);
  const purgeAfter = closed.closedAt + deps.purgeGraceDays * DAY_MS;
  let adminMail: ClosureResult["adminMail"] = null;
  let organizationMail: ClosureResult["organizationMail"] = null;
  if (
    replication.failedProjectIds.length === 0 &&
    (await deps.senderSetup.claimClosureMail(workspaceId))
  ) {
    const mail = closureMail(deps, { workspaceId, name: closed.name, purgeAfter });
    try {
      adminMail = await mailAdmins(deps, workspaceId, mail);
    } finally {
      // Until every admin's mail is accepted, the next close mails them all again.
      if (adminMail === null || adminMail.failed > 0) {
        await deps.senderSetup.releaseClosureMail(workspaceId, closed.closedAt);
      }
    }
  }
  // Its own mark, per organization, so neither mail's failure sends the other again.
  if (replication.failedProjectIds.length === 0 && deps.organizationNotices !== null) {
    organizationMail = await notifyNoOpenWorkspace(
      deps.organizationNotices,
      workspaceId,
      deps.clock.now(),
    );
  }
  // After the stores took the state, which stops sending, so the processor never delays that.
  if (deps.checkoutExpiry !== null) {
    await expireOpenCheckouts(deps.checkoutExpiry, workspaceId, deps.clock.now());
  }
  return { ...replication, closedAt: closed.closedAt, purgeAfter, adminMail, organizationMail };
}

/**
 * Reopens the workspace (ADR 0064) and replicates the state, which lets each store's wake run
 * again; refused with `conflict` once its purge has started, even one that stopped halfway.
 */
export async function reopenWorkspace(
  deps: SenderReplicationDeps,
  workspaceId: string,
): Promise<ReplicationResult> {
  const reopened = await deps.senderSetup.reopenWorkspace(workspaceId);
  if (reopened === "not_found") throw workspaceNotFound();
  if (reopened === "purge_started") {
    throw new ActionError("conflict", "the workspace's purge has started, so it cannot reopen");
  }
  return replicateSenderSetup(deps, workspaceId);
}

/** The closure mail of the workspace, without its recipient. */
export function closureMail(
  deps: Pick<WorkspaceClosureDeps, "contactUrl">,
  workspace: { workspaceId: string; name: string; purgeAfter: number },
): Omit<SystemMail, "to"> {
  const quoted = workspace.name === "" ? null : `"${workspace.name}"`;
  const ask =
    deps.contactUrl === null
      ? ["please contact the operator of this service before then."]
      : ["please contact us before then:", deps.contactUrl];
  return {
    subject: `Your workspace ${quoted ?? workspace.workspaceId} has been closed`,
    text: [
      "Hi,",
      "",
      `Your workspace${quoted === null ? "" : ` ${quoted}`} (${workspace.workspaceId}) has been closed. It no longer sends mail or runs workflows, no API key, session or assistant connection can use it, and it no longer appears in anyone's dashboard.`,
      "",
      `Its data will be deleted for good after ${systemMailTime(workspace.purgeAfter)}.`,
      "",
      `If you didn't ask for this, or you want the workspace back as it was, ${ask[0]}`,
      ...ask.slice(1),
      "",
      "Please ask for it back rather than creating a new workspace: reopening it restores everything in it.",
      "",
      "Only the workspace's admins get this email; its other members aren't told.",
    ].join("\n"),
  };
}

/**
 * Mails each admin with a verified address. A failed mail is logged with its outcome and reason
 * code only, never the address (ADR 0032), and counted.
 */
async function mailAdmins(
  deps: Pick<WorkspaceClosureDeps, "controlStore" | "mailer">,
  workspaceId: string,
  mail: Omit<SystemMail, "to">,
): Promise<{ mailed: number; failed: number }> {
  const addresses = await deps.controlStore.adminAddressesOf(workspaceId);
  const outcomes = await Promise.all(
    addresses.map(async (to) => {
      try {
        const result = await deps.mailer.send({ ...mail, to });
        if (result.status === "accepted") return true;
        logError(`closure mail ${result.status} (${result.providerReason})`);
      } catch (error) {
        // The port never throws; only the error's name is logged: its text may carry the address.
        logError(`closure mail threw ${error instanceof Error ? error.name : typeof error}`);
      }
      return false;
    }),
  );
  const mailed = outcomes.filter(Boolean).length;
  return { mailed, failed: outcomes.length - mailed };
}
