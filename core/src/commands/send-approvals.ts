// SPDX-License-Identifier: AGPL-3.0-only
import {
  SEND_APPROVAL_LIFETIME_MS,
  sendApprovalRefusal,
  sendApprovalStatus,
  type SendApprovalRefusal,
  type SendApprovalStatus,
} from "../approvals/status";
import { hashApprovalSecret } from "../approvals/secret";
import { recordChange } from "../changes/record";
import { constantTimeEqual } from "../hash";
import type { CommandEnv, ProjectCommand, ProjectTx } from "../ports";
import type {
  CallerPrincipalRef,
  PrincipalRef,
  SendApprovalLinkRecord,
  SendApprovalRecord,
  WorkflowRecord,
  WorkflowVersionRecord,
} from "../records";
import { scheduleLiveVersion } from "../engine/once";
import { liveChange, makeLatestLive } from "../workflows/live-version";
import { unverifiedSendSteps } from "./sender-replica";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A freshly minted link secret of one approver, as the project store receives it: hashed. */
export interface ApprovalLinkHash {
  approverId: string;
  secretHash: string;
}

export type SendApprovalRequestResult =
  | { status: "approval_pending"; approval: SendApprovalRecord; links: SendApprovalLinkRecord[] }
  | { status: "rate_limited" };

/**
 * Creates a pending approval for the workflow's latest version, or reuses the
 * one still pending for exactly that version, and stores new secret hashes on
 * the links of the given approvers (ADR 0033):
 *
 * - On a reused approval, a link of an approver who is no longer among them is
 *   deleted, so it cannot decide even if that approver returns.
 * - If a link of the reused approval was never delivered (an earlier request
 *   failed part-way), this is a retry: only the approvers without a delivered
 *   link get a new secret, and the others keep their working links. A
 *   permanently refused address then does not re-mail everyone, invalidate
 *   their links, and use up the daily cap.
 * - Otherwise every approver gets a new secret, replacing the one an earlier
 *   mailing stored, so a resend works and an older mail's link stops working.
 *
 * It returns the links that got a new secret. Once the project has minted its
 * daily cap of links it writes nothing; a request below the cap mints every link
 * the list above calls for, so a workspace with more approvers than the cap can go live.
 * A retry counts as a request: when the cap is reached and mail failed, the
 * links that were delivered still decide and the rest wait for the next UTC day.
 */
export async function requestSendApproval(
  tx: ProjectTx,
  env: CommandEnv,
  workflow: WorkflowRecord,
  latest: WorkflowVersionRecord,
  input: { links: readonly ApprovalLinkHash[]; dailyLinkCap: number; by: CallerPrincipalRef },
): Promise<SendApprovalRequestResult> {
  const now = env.clock.now();
  const day = Math.floor(now / DAY_MS);
  if ((await tx.sendApprovals.linksMintedOn(day)) >= input.dailyLinkCap) {
    return { status: "rate_limited" };
  }
  const pending = await tx.sendApprovals.latestPending(workflow.id, latest.version);
  const reusable = pending !== null && sendApprovalRefusal(pending, workflow, latest, now) === null;
  const earlier = reusable ? await tx.sendApprovals.listLinks(pending.id) : [];
  const listed = (link: SendApprovalLinkRecord) =>
    input.links.some((l) => l.approverId === link.approverId);
  const kept = earlier.filter(listed);
  const delivered = (approverId: string) =>
    kept.some((l) => l.approverId === approverId && l.mailedAt !== null);
  const retry = kept.some((l) => l.mailedAt === null);
  const toMint = retry ? input.links.filter((l) => !delivered(l.approverId)) : input.links;

  const approval: SendApprovalRecord = reusable
    ? pending
    : {
        id: env.ids.next("apr"),
        workflowId: workflow.id,
        version: latest.version,
        definitionHash: latest.definitionHash,
        reentryPolicy: workflow.reentryPolicy,
        status: "pending",
        requestedAt: now,
        expiresAt: now + SEND_APPROVAL_LIFETIME_MS,
        decidedLinkId: null,
        decidedBy: null,
        decidedAt: null,
      };
  if (!reusable) {
    await tx.sendApprovals.put(approval);
    await recordChange(tx, env, now, input.by, {
      kind: "approval_requested",
      workflowId: workflow.id,
      version: latest.version,
      sendApprovalId: approval.id,
    });
  }
  for (const link of earlier) {
    if (!listed(link)) await tx.sendApprovals.deleteLink(link.id);
  }
  const links: SendApprovalLinkRecord[] = [];
  for (const { approverId, secretHash } of toMint) {
    const link: SendApprovalLinkRecord = {
      id: kept.find((l) => l.approverId === approverId)?.id ?? env.ids.next("apl"),
      approvalId: approval.id,
      approverId,
      secretHash,
      mailedAt: null,
    };
    await tx.sendApprovals.putLink(link);
    links.push(link);
  }
  await tx.sendApprovals.countLinksMinted(day, links.length);
  return { status: "approval_pending", approval, links };
}

/**
 * Records that each link's secret reached its approver. A link whose secret a
 * later request has replaced keeps its state: the mail sent here no longer works.
 */
export const recordApprovalLinksDelivered: ProjectCommand<
  { links: ReadonlyArray<{ linkId: string; secretHash: string }> },
  void
> = async (tx, input, env) => {
  for (const { linkId, secretHash } of input.links) {
    const link = await tx.sendApprovals.getLink(linkId);
    if (link?.secretHash !== secretHash) continue;
    await tx.sendApprovals.putLink({ ...link, mailedAt: env.clock.now() });
  }
};

export type { SendApprovalRefusal };

/**
 * Whether the secret is the link's, with nothing else read. The view and
 * decision endpoints read the current recipients only after this, so a request
 * without a valid secret costs no control-plane read.
 */
export const approvalLinkSecretMatches: ProjectCommand<
  { linkId: string; secret: string },
  boolean
> = async (tx, input) => {
  const link = await tx.sendApprovals.getLink(input.linkId);
  return link !== null && constantTimeEqual(hashApprovalSecret(input.secret), link.secretHash);
};

/**
 * An approval link opened with its secret: the link, its approval, and the
 * workflow's latest version, once every value the approval binds still holds.
 */
interface OpenedApprovalLink {
  link: SendApprovalLinkRecord;
  approval: SendApprovalRecord;
  workflow: WorkflowRecord;
  latest: WorkflowVersionRecord;
}

/** A link, its secret as the approver posted it, and who may decide now. */
export interface ApprovalLinkInput {
  linkId: string;
  secret: string;
  approverIds: readonly string[];
}

type ApprovalLinkClosed =
  { status: "not_found" } | { status: "refused"; reason: SendApprovalRefusal };

/**
 * The checks the view and the decision share (ADR 0033). The secret is checked
 * against the link's stored hash before anything else is read; a mismatch is
 * `not_found`. The link's approver must still be among `approverIds`, the
 * current recipients of approval links (`ApprovalRecipients`); otherwise it is
 * `approver_removed`. Then the approval must be pending and unexpired, and the
 * workflow's latest version, its definition hash, and its re-entry policy must
 * still be the ones it binds.
 */
async function openApprovalLink(
  tx: ProjectTx,
  input: ApprovalLinkInput,
  now: number,
): Promise<ApprovalLinkClosed | ({ status: "open" } & OpenedApprovalLink)> {
  const link = await tx.sendApprovals.getLink(input.linkId);
  if (link === null || !constantTimeEqual(hashApprovalSecret(input.secret), link.secretHash)) {
    return { status: "not_found" };
  }
  if (!input.approverIds.includes(link.approverId)) {
    return { status: "refused", reason: "approver_removed" };
  }
  const approval = await tx.sendApprovals.get(link.approvalId);
  const workflow = approval && (await tx.workflows.get(approval.workflowId));
  const latest = workflow && (await tx.workflows.getVersion(workflow.id, workflow.latestVersion));
  if (!approval || !workflow || !latest) return { status: "not_found" };

  const refusal = sendApprovalRefusal(approval, workflow, latest, now);
  if (refusal !== null) return { status: "refused", reason: refusal };
  return { status: "open", link, approval, workflow, latest };
}

export type ViewSendApprovalResult =
  | ApprovalLinkClosed
  | {
      status: "viewable";
      approval: SendApprovalRecord;
      workflowName: string;
      definition: WorkflowVersionRecord["definition"];
    };

/**
 * What an approver sees before deciding (ADR 0033): the approval and the
 * definition it would let go live, after the checks a decision makes. It reads
 * only. A `from` domain removed since the request does not refuse the view, so
 * the approval can still be seen and declined; approving it is refused.
 */
export const viewSendApproval: ProjectCommand<ApprovalLinkInput, ViewSendApprovalResult> = async (
  tx,
  input,
  env,
) => {
  const opened = await openApprovalLink(tx, input, env.clock.now());
  if (opened.status !== "open") return opened;
  return {
    status: "viewable",
    approval: opened.approval,
    workflowName: opened.workflow.name,
    definition: opened.latest.definition,
  };
};

export type DecideSendApprovalResult =
  ApprovalLinkClosed | { status: "decided"; approval: SendApprovalRecord };

/**
 * A person's decision through their approval link (ADR 0033), after the checks
 * of `openApprovalLink`; a refusal writes nothing. Approving also needs every
 * send step's `from` domain still verified in the project's sender replica
 * (ADR 0034); it then activates or publishes exactly that version in the same
 * transaction.
 */
export const decideSendApproval: ProjectCommand<
  ApprovalLinkInput & { decision: "approve" | "decline" },
  DecideSendApprovalResult
> = async (tx, input, env) => {
  const now = env.clock.now();
  const opened = await openApprovalLink(tx, input, now);
  if (opened.status !== "open") return opened;
  const { link, approval, workflow, latest } = opened;
  const decider: PrincipalRef = { kind: "approver", id: link.approverId };

  if (input.decision === "approve") {
    // ADR 0034: the domains may have been removed since the approval was requested.
    const unverified = unverifiedSendSteps(latest.definition, await tx.senderReplica.get());
    if (unverified.length > 0) return { status: "refused", reason: "sender_not_verified" };
    const live = makeLatestLive(workflow, now);
    if (live !== null) {
      await tx.workflows.put(live);
      await scheduleLiveVersion(tx, env, live, latest);
      await recordChange(tx, env, now, decider, liveChange(workflow, live, approval.id));
    }
  } else {
    await recordChange(tx, env, now, decider, {
      kind: "approval_declined",
      workflowId: workflow.id,
      version: approval.version,
      sendApprovalId: approval.id,
    });
  }
  const decided: SendApprovalRecord = {
    ...approval,
    status: input.decision === "approve" ? "approved" : "declined",
    decidedLinkId: link.id,
    decidedBy: link.approverId,
    decidedAt: now,
  };
  await tx.sendApprovals.put(decided);
  return { status: "decided", approval: decided };
};

/**
 * The approval the workflow's latest version awaits: the latest one requested
 * for it, if it reads as `pending` now, as `getSendApproval` reports it; else null.
 */
export async function pendingSendApproval(
  tx: ProjectTx,
  workflow: WorkflowRecord,
  now: number,
): Promise<SendApprovalRecord | null> {
  const approval = await tx.sendApprovals.latestPending(workflow.id, workflow.latestVersion);
  return approval && sendApprovalStatus(approval, workflow.latestVersion, now) === "pending"
    ? approval
    : null;
}

/** An approval with the status it reads as now, or null if the project has no such approval. */
export const getSendApproval: ProjectCommand<
  { id: string },
  { approval: SendApprovalRecord; status: SendApprovalStatus } | null
> = async (tx, input, env) => {
  const approval = await tx.sendApprovals.get(input.id);
  const workflow = approval && (await tx.workflows.get(approval.workflowId));
  if (!approval || !workflow) return null;
  return {
    approval,
    status: sendApprovalStatus(approval, workflow.latestVersion, env.clock.now()),
  };
};
