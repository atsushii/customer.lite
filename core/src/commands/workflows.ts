// SPDX-License-Identifier: AGPL-3.0-only
import { resolveAudience } from "../audiences/selection";
import { drainStoppedActivation, scheduleLiveVersion, occurrenceId } from "../engine/once";
import { onceInstant, recipientDescription } from "../engine/once-time";
import { readPage, type Page, type PagePosition } from "../page";
import { isSendingDefinition } from "../approvals/status";
import { recordChange } from "../changes/record";
import { exceedsDefinitionSize, type WorkflowDefinition } from "../engine/definition";
import { definitionHash } from "../hash";
import type { CommandEnv, ProjectCommand, ProjectTx } from "../ports";
import type {
  CallerPrincipalRef,
  OnceOccurrence,
  ScheduleFailure,
  SendApprovalRecord,
  TrackingSettings,
  WorkflowRecord,
  WorkflowVersionRecord,
} from "../records";
import {
  branchPathsForPreview,
  sentContent,
  type SendPreview,
} from "../send-confirmations/preview";
import type { SendConfirmationClaim } from "../send-confirmations/token";
import { DEFAULT_TRACKING, sameTracking } from "../tracking/settings";
import { liveChange, makeLatestLive } from "../workflows/live-version";
import {
  SEND_STEP_WARNINGS,
  sendStepWarnings,
  warningsOfSendStep,
  type SendStepWarning,
  type WorkflowTracking,
} from "../workflows/send-step-warnings";
import { projectTracking } from "./project-settings";
import { verifySendConfirmation } from "./send-confirmations";
import { unverifiedSendSteps } from "./sender-replica";
import {
  pendingSendApproval,
  requestSendApproval,
  type ApprovalLinkHash,
  type SendApprovalRequestResult,
} from "./send-approvals";

/** A workflow with the definition of its latest version. */
export interface WorkflowView extends WorkflowRecord {
  definition: WorkflowDefinition;
}

/**
 * A save with the warnings on its send steps, or its refusal because the latest version is not
 * the one the caller expected.
 */
export type UpsertWorkflowResult =
  | { status: "saved"; workflow: WorkflowView; warnings: SendStepWarning[] }
  | { status: "conflict"; latestVersion: number }
  | { status: "invalid_recipients"; path: string; message: string };

/** The tracking `workflow`'s send steps start from: its project's and its own, as they are now. */
async function trackingOf(tx: ProjectTx, workflow: WorkflowRecord): Promise<WorkflowTracking> {
  return { project: await projectTracking(tx), workflow: workflow.tracking };
}

/** The answer to a save of `workflow`, with the warnings on its send steps as they are now. */
async function savedResult(tx: ProjectTx, workflow: WorkflowView): Promise<UpsertWorkflowResult> {
  const warnings = sendStepWarnings(workflow.definition, await trackingOf(tx, workflow));
  return { status: "saved", workflow, warnings };
}

/**
 * Creates the workflow, or saves a new version when the definition changed.
 * Saving never changes the live version, so new runs keep starting on it until
 * the workflow is activated again; started runs stay pinned to their version
 * (ADR 0007, ADR 0033).
 *
 * With `expectedLatestVersion`, a save that would write is refused unless the
 * latest version (0 when there is no such workflow) is that one. The check runs
 * in the transaction that writes, so of two saves on the same version only one
 * writes. Only a changed definition makes a new version, so a rename alone is
 * not guarded. A save that writes nothing (the same name and definition as the
 * latest version) is never refused, so a retry of a save that was written is
 * answered with the workflow. Each version it makes is recorded as a change by `by` (ADR 0057).
 */
export const upsertWorkflow: ProjectCommand<
  {
    id: string;
    name: string;
    definition: WorkflowDefinition;
    expectedLatestVersion?: number;
    by: CallerPrincipalRef;
  },
  UpsertWorkflowResult
> = async (tx, input, env) => {
  const now = env.clock.now();
  const existing = await tx.workflows.get(input.id);
  const latest = existing && (await tx.workflows.getVersion(existing.id, existing.latestVersion));
  if (input.definition.trigger.type === "once") {
    const trigger = input.definition.trigger;
    const recipients = trigger.recipients;
    const path = "definition.trigger.recipients";
    if ("customerCount" in recipients) {
      // Use the caller's own workflow version. A replay of a successful save may now
      // have an older base; below, an unchanged definition returns the already saved result.
      const base =
        input.expectedLatestVersion === latest?.version
          ? latest
          : input.expectedLatestVersion
            ? await tx.workflows.getVersion(input.id, input.expectedLatestVersion)
            : null;
      const previous = base?.definition.trigger;
      if (
        previous?.type !== "once" ||
        !("customerCount" in previous.recipients) ||
        previous.recipients.customerCount !== recipients.customerCount ||
        !previous.pinned
      )
        return {
          status: "invalid_recipients",
          path,
          message:
            "Supply a saved audience or customer IDs, or keep the recipients of the version this save is based on.",
        };
      input = {
        ...input,
        definition: { ...input.definition, trigger: { ...trigger, pinned: previous.pinned } },
      };
    } else {
      const result = await resolveAudience(tx, recipients);
      if ("error" in result)
        return {
          status: "invalid_recipients",
          path:
            result.error === "not_found"
              ? path + ".inAudience"
              : path + ".customers." + result.index,
          message:
            result.error === "not_found"
              ? "Audience not found in this project."
              : "Customer not found in this project.",
        };
      input = {
        ...input,
        definition: {
          ...input.definition,
          trigger: {
            ...trigger,
            recipients:
              "customers" in recipients
                ? { customerCount: new Set(recipients.customers).size }
                : recipients,
            pinned: result.condition,
            ...(result.audienceName !== undefined && { audienceName: result.audienceName }),
          },
        },
      };
    }
    if (exceedsDefinitionSize(input.definition))
      return {
        status: "invalid_recipients",
        path: "definition",
        message:
          "The saved definition with its pinned audience exceeds 1,000,000 bytes. Shorten the send content or use fewer steps.",
      };
  }
  const hash = definitionHash(input.definition);
  // A version without a stored hash (written by code older than ADR 0033) never
  // matches, so saving it again creates a new, hashed version.
  const unchanged = latest !== null && latest.definitionHash === hash;
  if (existing !== null && unchanged && existing.name === input.name) {
    return savedResult(tx, { ...existing, definition: latest.definition });
  }
  const latestVersion = existing?.latestVersion ?? 0;
  if (input.expectedLatestVersion !== undefined && input.expectedLatestVersion !== latestVersion) {
    return { status: "conflict", latestVersion };
  }
  if (existing !== null) {
    const version = unchanged ? existing.latestVersion : existing.latestVersion + 1;
    if (!unchanged) {
      await tx.workflows.putVersion({
        workflowId: existing.id,
        version,
        definition: input.definition,
        definitionHash: hash,
        createdAt: now,
      });
      await recordChange(tx, env, now, input.by, {
        kind: "version_saved",
        workflowId: existing.id,
        version,
      });
    }
    const workflow = { ...existing, name: input.name, latestVersion: version, updatedAt: now };
    await tx.workflows.put(workflow);
    return savedResult(tx, { ...workflow, definition: input.definition });
  }
  const workflow: WorkflowRecord = {
    id: input.id,
    name: input.name,
    status: "draft",
    latestVersion: 1,
    liveVersion: null,
    activationEpoch: 0,
    reentryPolicy: "no-while-active",
    tracking: { ...DEFAULT_TRACKING },
    paused: null,
    createdAt: now,
    updatedAt: now,
  };
  await tx.workflows.put(workflow);
  await tx.workflows.putVersion({
    workflowId: workflow.id,
    version: 1,
    definition: input.definition,
    definitionHash: hash,
    createdAt: now,
  });
  await recordChange(tx, env, now, input.by, {
    kind: "version_saved",
    workflowId: workflow.id,
    version: 1,
  });
  return savedResult(tx, { ...workflow, definition: input.definition });
};

/** The workflow with the definition of its latest version, or null. */
export const getWorkflow: ProjectCommand<{ id: string }, WorkflowView | null> = async (
  tx,
  input,
) => {
  const workflow = await tx.workflows.get(input.id);
  const latest = workflow && (await tx.workflows.getVersion(workflow.id, workflow.latestVersion));
  return workflow && latest ? { ...workflow, definition: latest.definition } : null;
};

/**
 * Replaces the workflow's own tracking (ADR 0046, amendment of 2026-11-23) and answers it as
 * stored, or null when the project has no such workflow. It makes no version and needs no
 * approval: `claimSend` reads it at each claim, so it applies to messages not yet sent. A change
 * updates the workflow's `updatedAt` and is recorded as one by `by` (ADR 0057); setting what it
 * has does neither.
 */
export const setWorkflowTracking: ProjectCommand<
  { id: string; by: CallerPrincipalRef } & TrackingSettings,
  TrackingSettings | null
> = async (tx, input, env) => {
  const workflow = await tx.workflows.get(input.id);
  if (workflow === null) return null;
  const tracking = { opens: input.opens, clicks: input.clicks };
  if (!sameTracking(workflow.tracking, tracking)) {
    const now = env.clock.now();
    await tx.workflows.put({ ...workflow, tracking, updatedAt: now });
    // Recorded as the project's own settings are, by `by` (ADR 0057).
    await recordChange(tx, env, now, input.by, {
      kind: "tracking_changed",
      workflowId: workflow.id,
      tracking,
    });
  }
  return tracking;
};

/** A workflow with its latest definition and the approval that version awaits (`pendingSendApproval`). */
export interface WorkflowDetail extends WorkflowView {
  schedule?: Pick<OnceOccurrence, "version" | "status" | "fireAt" | "selected">;
  pendingApproval: SendApprovalRecord | null;
}

/** What `workflows.get` shows: `getWorkflow` and the pending approval, read in one transaction. */
export const getWorkflowDetail: ProjectCommand<{ id: string }, WorkflowDetail | null> = async (
  tx,
  input,
  env,
) => {
  const workflow = await getWorkflow(tx, input, env);
  if (workflow === null) return null;
  return withReviewStatus(tx, env, workflow);
};

async function withReviewStatus(
  tx: ProjectTx,
  env: CommandEnv,
  workflow: WorkflowView,
): Promise<WorkflowDetail> {
  const live =
    workflow.liveVersion === workflow.latestVersion
      ? workflow.definition
      : workflow.liveVersion === null
        ? null
        : (await tx.workflows.getVersion(workflow.id, workflow.liveVersion))?.definition;
  const slot =
    live?.trigger.type === "once"
      ? await tx.occurrences.get(occurrenceId(env.scope.projectId, workflow.id, live.trigger.at))
      : null;
  return {
    ...workflow,
    ...(slot && {
      schedule: {
        version: slot.version,
        status: slot.status,
        fireAt: slot.fireAt,
        selected: slot.selected,
      },
    }),
    pendingApproval: await pendingSendApproval(tx, workflow, env.clock.now()),
  };
}

/** Failed occurrences stay visible after a workflow is edited or rescheduled. */
export const listScheduleFailures: ProjectCommand<
  { limit: number; after: PagePosition | null },
  Page<ScheduleFailure>
> = async (tx, input) =>
  readPage(
    input.limit,
    (limit) => tx.occurrences.listFailures(input.after, limit),
    (row) => ({ at: row.fireAt, id: row.id }),
  );

/** Stop the occurrence shown in the live workflow, including any runs it already queued. */
export const cancelSchedule: ProjectCommand<
  { id: string; version: number; by: CallerPrincipalRef },
  "cancelled" | "conflict" | "not_found"
> = async (tx, input, env) => {
  const workflow = await tx.workflows.get(input.id);
  if (!workflow) return "not_found";
  if (workflow.liveVersion === null) return "conflict";
  const live = await tx.workflows.getVersion(input.id, workflow.liveVersion);
  const trigger = live?.definition.trigger;
  if (trigger?.type !== "once") return "conflict";
  const slot = await tx.occurrences.get(occurrenceId(env.scope.projectId, input.id, trigger.at));
  if (!slot || slot.version !== input.version) return "conflict";
  if (slot.status === "cancelled") return "cancelled";
  if (
    workflow.status !== "active" ||
    slot.activationEpoch !== workflow.activationEpoch ||
    !["scheduled", "selecting", "sending", "completed"].includes(slot.status)
  )
    return "conflict";
  const now = env.clock.now();
  await drainStoppedActivation(tx, env, {
    ...slot,
    status: "cancelled",
    dueAt: null,
    remaining: [],
    cursor: null,
    wakeFailures: 0,
  });
  await tx.workflows.put({ ...workflow, status: "stopped", updatedAt: now });
  const pending = await tx.sendApprovals.latestPending(workflow.id, workflow.latestVersion);
  if (pending) await tx.sendApprovals.put({ ...pending, status: "cancelled" });
  await recordChange(tx, env, now, input.by, {
    kind: "stopped",
    workflowId: workflow.id,
    activationEpoch: workflow.activationEpoch,
  });
  return "cancelled";
};

/** Workflows in the requested newest-first order, at most `limit`, each as `getWorkflowDetail` reads it. */
export const listWorkflows: ProjectCommand<
  { limit: number; order: "updated" | "created"; after: PagePosition | null },
  Page<WorkflowDetail>
> = async (tx, input, env) => {
  const details: WorkflowDetail[] = [];
  // One read of the latest version and one of its approval per workflow, bounded by `limit`.
  const page =
    input.order === "created"
      ? await readPage(
          input.limit,
          (limit) => tx.workflows.list(limit, "created", input.after),
          (row) => ({ at: row.createdAt, id: row.id }),
        )
      : { items: await tx.workflows.list(input.limit, "updated", null), next: null };
  for (const workflow of page.items) {
    const latest = await tx.workflows.getVersion(workflow.id, workflow.latestVersion);
    // Saving writes a workflow and its latest version in one transaction (`upsertWorkflow`).
    if (latest === null) throw new Error("workflow without its latest version");
    details.push(await withReviewStatus(tx, env, { ...workflow, definition: latest.definition }));
  }
  return { items: details, next: page.next };
};

export const searchWorkflowNames: ProjectCommand<
  { query: string; limit: number },
  { workflows: { id: string; name: string }[]; hasMore: boolean }
> = async (tx, { query, limit }) => {
  const rows = await tx.workflows.searchNames(query, limit + 1);
  return { workflows: rows.slice(0, limit), hasMore: rows.length > limit };
};

/** The workflow's versions, the newest first, at most `limit`; null if there is no such workflow. */
export const listWorkflowVersions: ProjectCommand<
  { id: string; limit: number },
  WorkflowVersionRecord[] | null
> = async (tx, input) => {
  const workflow = await tx.workflows.get(input.id);
  return workflow && tx.workflows.listVersions(workflow.id, input.limit);
};

/** One version of the workflow, or null if the project has no such workflow or version. */
export const getWorkflowVersion: ProjectCommand<
  { id: string; version: number },
  WorkflowVersionRecord | null
> = (tx, input) => tx.workflows.getVersion(input.id, input.version);

const ESTIMATE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The values a token for activating `latest` binds (ADR 0050): the version,
 * its definition hash, the workflow's status, re-entry policy, and live
 * version, and whether the workspace requires approval (ADR 0044). Null when activating it starts
 * no sends: the version sends nothing. Read from the records and the setting alone, so the commit
 * recomputes them without the preview's queries.
 */
function activationBound(
  workflow: WorkflowRecord,
  latest: WorkflowVersionRecord,
  approvalRequired: boolean,
): unknown {
  if (!isSendingDefinition(latest.definition)) return null;
  return {
    workflowId: workflow.id,
    version: latest.version,
    definitionHash: latest.definitionHash,
    status: workflow.status,
    reentryPolicy: workflow.reentryPolicy,
    liveVersion: workflow.liveVersion,
    approvalRequired,
  };
}

/**
 * The preview of `workflows.activate` (ADR 0050): what activating the latest
 * version would send, or null when it starts no sends: it is live already,
 * sends nothing, or does not exist. The customers who had the trigger event in
 * the last 30 days are an estimate and not bound.
 */
export const previewWorkflowActivation: ProjectCommand<
  { id: string; approvalRequired: boolean },
  SendPreview | null
> = async (tx, input, env) => {
  const now = env.clock.now();
  const workflow = await tx.workflows.get(input.id);
  const latest = workflow && (await tx.workflows.getVersion(workflow.id, workflow.latestVersion));
  if (!workflow || !latest || makeLatestLive(workflow, now) === null) return null;
  const bound = activationBound(workflow, latest, input.approvalRequired);
  if (bound === null) return null;
  const { trigger, steps } = latest.definition;
  const unverified = unverifiedSendSteps(latest.definition, await tx.senderReplica.get());
  const tracking = await trackingOf(tx, workflow);
  const paths = branchPathsForPreview(latest.definition.graph);
  const sends = steps.flatMap((step) =>
    step.type === "send_email"
      ? [sentContent(step, warningsOfSendStep(step, tracking), paths.get(step.id))]
      : [],
  );
  return {
    content: {
      workflow: {
        id: workflow.id,
        name: workflow.name,
        version: latest.version,
        liveVersion: workflow.liveVersion,
      },
      recipients:
        trigger.type === "once"
          ? {
              exact: false,
              scheduledAt: onceInstant(trigger.at, trigger.timezone)!,
              timezone: trigger.timezone,
              localTime: trigger.at,
              audience: recipientDescription(trigger.recipients, trigger.audienceName),
            }
          : {
              exact: false,
              triggerEvent: trigger.event,
              customersWithTriggerEventLast30Days: await tx.events.countCustomersSince(
                trigger.event,
                now - ESTIMATE_WINDOW_MS,
              ),
            },
      sends,
      approvalRequired: input.approvalRequired,
      warnings: [
        ...(unverified.length > 0 ? (["sender_not_verified"] as const) : []),
        ...SEND_STEP_WARNINGS.filter((code) => sends.some((send) => send.warnings.includes(code))),
      ],
    },
    bound,
  };
};

export type ActivateWorkflowResult =
  | { status: "not_found" }
  /** The version would start sends, and `confirmation` is not a valid token for this call and preview; nothing changed. */
  | { status: "confirmation_invalid" }
  /** The latest version is live: it was activated or published now, or it already was. */
  | { status: "live"; workflow: WorkflowView }
  /** The latest version is sending: nothing changed on the workflow, and it awaits this approval. */
  | ({ status: "approval_pending"; workflow: WorkflowView } & Omit<
      Extract<SendApprovalRequestResult, { status: "approval_pending" }>,
      "status"
    >)
  | { status: "rate_limited" }
  /** The latest version is sending and no approver would get a link; nothing changed. */
  | { status: "no_approvers" }
  /** The latest version sends from a domain that is not verified in the project's replica; nothing changed. */
  | { status: "sender_not_verified"; stepIds: string[] };

/**
 * Makes the latest version live, as `makeLatestLive` decides. A sending version
 * is refused unless every send step's `from` domain is verified in the project's
 * sender replica (ADR 0034). Where the workspace requires approval (ADR 0044), a
 * sending version goes live only when a person approves it (ADR 0033): the
 * workflow is left unchanged and the version gets a pending approval whose links
 * carry the given secret hashes, unless there is no approver to give a link.
 * Elsewhere it goes live now, and a pending approval of it is cancelled (ADR 0060). If the
 * latest version is already live, nothing changes.
 *
 * Making a sending version live, or requesting its approval, is committing its sends, so it
 * needs `confirmation` to present a token issued for this call and its preview
 * as recomputed here (ADR 0050); the token is used in this transaction.
 *
 * A version made live, and an approval requested, are recorded as changes by `by` (ADR 0057).
 */
export const activateWorkflow: ProjectCommand<
  {
    id: string;
    /**
     * Null where the workspace does not require send approval (ADR 0044), read before this
     * command; otherwise the approvers' links, minted for this call, and the project's daily cap.
     */
    approval: { links: readonly ApprovalLinkHash[]; dailyLinkCap: number } | null;
    confirmation: SendConfirmationClaim | null;
    by: CallerPrincipalRef;
  },
  ActivateWorkflowResult
> = async (tx, input, env) => {
  const existing = await tx.workflows.get(input.id);
  if (existing === null) return { status: "not_found" };
  const latest = await tx.workflows.getVersion(existing.id, existing.latestVersion);
  if (latest === null) return { status: "not_found" };
  const unchanged = { ...existing, definition: latest.definition };
  const now = env.clock.now();
  const workflow = makeLatestLive(existing, now);
  if (workflow === null) return { status: "live", workflow: unchanged };
  const bound = activationBound(existing, latest, input.approval !== null);
  if (bound !== null) {
    const confirmation = await verifySendConfirmation(tx, env, input.confirmation, bound);
    if (confirmation === null) return { status: "confirmation_invalid" };
    // ADR 0034: checked against the project's replica before any approval or link exists.
    const stepIds = unverifiedSendSteps(latest.definition, await tx.senderReplica.get());
    if (stepIds.length > 0) return { status: "sender_not_verified", stepIds };
    if (input.approval !== null) {
      if (input.approval.links.length === 0) return { status: "no_approvers" };
      const request = await requestSendApproval(tx, env, existing, latest, {
        ...input.approval,
        by: input.by,
      });
      // Used after the request, not before: a request over the daily link cap writes nothing and
      // leaves the token usable. A failed use throws, so the request's writes roll back with it.
      if (request.status === "rate_limited") return request;
      await confirmation.use();
      return { ...request, workflow: unchanged };
    }
    await confirmation.use();
    // ADR 0044: going live directly ends the approval a person was asked for, if one is pending.
    const pending = await pendingSendApproval(tx, existing, now);
    if (pending !== null) await tx.sendApprovals.put({ ...pending, status: "cancelled" });
  }
  await tx.workflows.put(workflow);
  await scheduleLiveVersion(tx, env, workflow, latest);
  await recordChange(tx, env, now, input.by, liveChange(existing, workflow, null));
  return { status: "live", workflow: { ...workflow, definition: latest.definition } };
};
