// SPDX-License-Identifier: AGPL-3.0-only
// What a report reads from the project store (ADR 0047): counts of the message
// rows placed in a period by their cohort time, `COALESCE(first_attempted_at,
// created_at)`, or by the start of their run (metrics.workflow), split by
// interval, by the requested dimension, by state and reason, and by which of
// the requested first-time facts each message has.
// The store only counts; every figure a report shows is derived from these
// counts here in core, so each target answers the same.

import type { MessageFact } from "../messages/facts";
import type { MessageState } from "../messages/states";

/**
 * What a count can split messages by: whether each has a first-time fact, whether its links
 * were rewritten to the tracker (`trackedClicks`, ADR 0055), or whether it went out with the open
 * pixel (`trackedOpens`, ADR 0046).
 */
export type CountedFact = MessageFact | "trackedClicks" | "trackedOpens";

export const REPORT_DIMENSIONS = ["workflow", "version", "step"] as const;
/** What a report groups messages by: the workflow, the workflow's version, or the workflow's step. */
export type ReportDimension = (typeof REPORT_DIMENSIONS)[number];
/** What the store groups by: a report's dimension, or each step of each version (metrics.workflow). */
export type CountDimension = ReportDimension | "version_step";

/**
 * Which messages a count reads: those whose cohort time is in [from, to) (`cohort`, metrics.get), or
 * the messages of one workflow's runs started in [from, to) (`runs_started`, metrics.workflow, which
 * takes no intervals).
 */
export type MessagePeriod =
  | { by: "cohort"; from: number; to: number }
  | { by: "runs_started"; workflowId: string; from: number; to: number };

export interface MessageCountQuery {
  /** The messages the period places; every retained message when null, read without the cohort time. */
  period: MessagePeriod | null;
  /**
   * The start of each interval after the first, ascending and inside (from, to); none without a
   * period. A message is in interval i, counted from 0, when i of these starts are at or before its
   * cohort time.
   */
  intervalStarts: number[];
  groupBy: CountDimension | null;
  /** Only the messages of this workflow, of this version of it, or of this step of it, when set. */
  workflowId: string | null;
  version: number | null;
  stepId: string | null;
  /** The facts whose presence splits the counts. */
  facts: readonly CountedFact[];
}

/** A count of every retained message, split only by state, reason, and `facts`. */
export function allTimeCount(facts: readonly CountedFact[]): MessageCountQuery {
  return {
    period: null,
    intervalStarts: [],
    groupBy: null,
    workflowId: null,
    version: null,
    stepId: null,
    facts,
  };
}

/** How many messages share an interval, a group, a state and reason, and which facts they have. */
export interface MessageCount {
  interval: number;
  /**
   * The group's keys: the workflow for any dimension, and the version or step for those (both for
   * `version_step`). Null when
   * not grouped by them, and the workflow and version are null for messages of no known workflow.
   */
  workflowId: string | null;
  version: number | null;
  stepId: string | null;
  state: MessageState;
  reason: string | null;
  /** For each requested fact, whether these messages have it. */
  has: Partial<Record<CountedFact, boolean>>;
  count: number;
}
