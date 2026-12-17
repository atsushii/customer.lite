// SPDX-License-Identifier: AGPL-3.0-only
import type { ChangeDetail, WorkflowRecord } from "../records";

/**
 * The workflow with its latest version made live (ADR 0033), or null if the
 * latest version is already live on an active workflow. On a workflow that is
 * not active this is activation: it becomes active and its activation epoch
 * increments, which stops runs of an earlier activation (ADR 0017). On an active
 * workflow it is publishing: the epoch is unchanged, so runs already started
 * stay on the version they pinned and keep running and sending.
 */
export function makeLatestLive(workflow: WorkflowRecord, now: number): WorkflowRecord | null {
  const active = workflow.status === "active";
  if (active && workflow.liveVersion === workflow.latestVersion) return null;
  return {
    ...workflow,
    status: "active",
    liveVersion: workflow.latestVersion,
    activationEpoch: active ? workflow.activationEpoch : workflow.activationEpoch + 1,
    updatedAt: now,
  };
}

/**
 * The change of a workflow whose latest version `makeLatestLive` made live (ADR 0057): an
 * activation when the epoch moved, else a publication (ADR 0033).
 */
export function liveChange(
  before: WorkflowRecord,
  after: WorkflowRecord,
  sendApprovalId: string | null,
): ChangeDetail {
  return {
    kind: after.activationEpoch === before.activationEpoch ? "published" : "activated",
    workflowId: after.id,
    liveVersionBefore: before.status === "active" ? before.liveVersion : null,
    liveVersionAfter: after.latestVersion,
    activationEpoch: after.activationEpoch,
    sendApprovalId,
  };
}
