// SPDX-License-Identifier: AGPL-3.0-only
// What a call that can start sends would send (ADR 0050), as the project store
// computes it. Its API view is `sendPreviewViewSchema`.

import type { SendEmailStep, WorkflowDefinition } from "../engine/definition";
import type { SendStepWarningCode } from "../workflows/send-step-warnings";

/**
 * Why a preview asks for a closer look. The commit is refused for `sender_not_verified` until the
 * domain is verified; a send step's warnings never refuse it (ADR 0054, amendments of 2026-11-24).
 */
export type SendPreviewWarning = "sender_not_verified" | SendStepWarningCode;

/**
 * A send step as written: its `from`, subject, body, and html when it has one (ADR 0054), and
 * the warnings on it.
 */
export interface SentContent {
  stepId: string;
  from: string;
  subject: string;
  body: string;
  html?: string;
  warnings: SendStepWarningCode[];
  branchPath?: BranchDecision[];
}

interface BranchDecision {
  stepId: string;
  branch: "yes" | "no";
}

/** The selected branches required to reach each step in an explicit workflow tree. */
export function branchPathsForPreview(
  graph: WorkflowDefinition["graph"],
): Map<string, BranchDecision[]> {
  const paths = new Map<string, BranchDecision[]>();
  if (!graph) return paths;
  const visit = (id: string | null, path: BranchDecision[]) => {
    if (id === null || paths.has(id)) return;
    paths.set(id, path);
    const transition = Object.hasOwn(graph.transitions, id) ? graph.transitions[id] : undefined;
    if (!transition) return;
    if ("next" in transition) {
      visit(transition.next, path);
    } else {
      visit(transition.yes, [...path, { stepId: id, branch: "yes" }]);
      visit(transition.no, [...path, { stepId: id, branch: "no" }]);
    }
  };
  visit(graph.entryStepId, []);
  return paths;
}

/** What a preview shows of one send step: all it sends, as written, and the warnings on it. */
export function sentContent(
  step: SendEmailStep,
  warnings: SendStepWarningCode[],
  branchPath: BranchDecision[] = [],
): SentContent {
  const { id, from, subject, body, html } = step;
  return {
    stepId: id,
    from,
    subject,
    body,
    ...(html === undefined ? {} : { html }),
    warnings,
    ...(branchPath.length > 0 && { branchPath }),
  };
}

/** What the preview shows: who would be sent what. */
export interface SendPreviewContent {
  /**
   * The workflow version that would go live, and the version live now; for a resume, which
   * changes no version, both are the live version.
   */
  workflow?: { id: string; name: string; version: number; liveVersion: number | null };
  recipients: {
    /** Whether the counts are exact and bound by the token; an estimate is not. */
    exact: boolean;
    /** For an event-triggered workflow: the trigger event, and the customers who had it in the last 30 days. */
    scheduledAt?: number;
    localTime?: string;
    audience?: string;
    timezone?: string;
    triggerEvent?: string;
    customersWithTriggerEventLast30Days?: number;
  };
  sends: SentContent[];
  /** Whether the confirmed call creates a send approval that a person decides (ADR 0033). */
  approvalRequired: boolean;
  warnings: SendPreviewWarning[];
  /** For a resume (ADR 0044): the messages the pause holds, which the confirmed call releases. */
  held?: { messages: number };
}

/**
 * A preview, and the values its token binds: a commit whose recomputed values
 * differ is refused. `bound` is JSON.
 */
export interface SendPreview {
  content: SendPreviewContent;
  bound: unknown;
}
