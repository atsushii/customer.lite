// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkflowDefinition } from "../engine/definition";
import type { SendApprovalRecord, WorkflowRecord, WorkflowVersionRecord } from "../records";

/** How long an approval can be decided after it was requested (ADR 0033). */
export const SEND_APPROVAL_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Every status an approval reads as: the stored ones and the two derived ones. */
export const SEND_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "declined",
  "cancelled",
  "expired",
  "superseded",
] as const;
export type SendApprovalStatus = (typeof SEND_APPROVAL_STATUSES)[number];

/**
 * The status an approval reads as at `now`. A pending approval reads as
 * `superseded` once its workflow's latest version is another one, and as
 * `expired` once its lifetime has passed; neither is stored.
 */
export function sendApprovalStatus(
  approval: SendApprovalRecord,
  latestVersion: number,
  now: number,
): SendApprovalStatus {
  if (approval.status !== "pending") return approval.status;
  if (latestVersion !== approval.version) return "superseded";
  if (now >= approval.expiresAt) return "expired";
  return "pending";
}

/** A sending version has at least one `send_email` step (ADR 0033); only those need an approval. */
export function isSendingDefinition(definition: WorkflowDefinition): boolean {
  return definition.steps.some((step) => step.type === "send_email");
}

/**
 * Why an approval cannot be decided. `reentry_policy_changed`,
 * `sender_not_verified` (an approve refused because a `from` domain is no longer
 * verified, ADR 0034), and `approver_removed` (the link's approver is no longer
 * a recipient of approval links) are not shown as a status: the approval stays
 * pending. Every non-pending status is one; `sendApprovalRefusal` does not
 * type-check otherwise.
 */
export const SEND_APPROVAL_REFUSALS = [
  "approved",
  "declined",
  "cancelled",
  "expired",
  "superseded",
  "reentry_policy_changed",
  "sender_not_verified",
  "approver_removed",
] as const;
export type SendApprovalRefusal = (typeof SEND_APPROVAL_REFUSALS)[number];

/**
 * Whether the approval can still be decided, checking every value it binds
 * (ADR 0033): null if it can, else why not. A definition hash that differs from
 * the latest version's reads as superseded.
 */
export function sendApprovalRefusal(
  approval: SendApprovalRecord,
  workflow: WorkflowRecord,
  latest: WorkflowVersionRecord,
  now: number,
): SendApprovalRefusal | null {
  const status = sendApprovalStatus(approval, workflow.latestVersion, now);
  if (status !== "pending") return status;
  if (latest.definitionHash !== approval.definitionHash) return "superseded";
  if (workflow.reentryPolicy !== approval.reentryPolicy) return "reentry_policy_changed";
  return null;
}
