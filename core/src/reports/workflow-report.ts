// SPDX-License-Identifier: AGPL-3.0-only
// metrics.workflow's answer (ADR 0047, amendment of 2026-11-22): one
// workflow's funnel by version, over the runs started in the period. Every
// step of a version shares one denominator, the version's runs started in the
// period: a step's counts are the runs that reached it, that wait there now,
// and that exited or failed there, and a send step's figures are those runs'
// messages there, however late they were sent.
//
// Versions run at different times, so the answer always carries the caveat
// `versions_not_concurrent`, and `opens_unreliable` for its open figures. Re-entry skips, conversions (G5c), variants (G9),
// and per-link clicks (G7c) are not counted yet, so they are absent.

import type { WorkflowStep } from "../engine/definition";
import type { RunStatus } from "../records";
import type { ReportCaveat } from "./caveats";
import { DELIVERY_FIGURE_FACTS, deliveryFigures, type DeliveryFigures } from "./delivery-figures";
import type { MessageCount, MessageCountQuery } from "./message-counts";

/** metrics.workflow's question: one workflow's runs started in [from, to). */
export interface WorkflowReportQuery {
  workflowId: string;
  from: number;
  to: number;
}

/** The runs started in the period, by version, status, reason, and, for a waiting run, its step. */
export interface RunCount {
  version: number;
  status: RunStatus;
  reason: string | null;
  /** The step a waiting run waits at; null for a run in any other status. */
  waitingAt: string | null;
  count: number;
}

/** How many of the runs started in the period have a step-log entry at the step. */
export interface StepReach {
  version: number;
  stepId: string;
  runs: number;
}

/** How many of the runs started in the period exited or failed at the step, by reason. */
export interface StepEnd {
  version: number;
  stepId: string;
  status: "exited" | "failed";
  reason: string | null;
  runs: number;
}

/** When the version's earliest retained run started. */
export interface FirstRun {
  version: number;
  at: number;
}

/** The count of the messages of the period's runs, by version and step, that a send step's figures read. */
export function workflowMessageCounts(query: WorkflowReportQuery): MessageCountQuery {
  return {
    period: { by: "runs_started", ...query },
    intervalStarts: [],
    groupBy: "version_step",
    workflowId: null,
    version: null,
    stepId: null,
    facts: DELIVERY_FIGURE_FACTS,
  };
}

/** What `workflowReport` folds: the store's counts and each counted version's steps. */
export interface WorkflowReportCounts {
  definitions: ReadonlyMap<number, readonly WorkflowStep[]>;
  runs: readonly RunCount[];
  reached: readonly StepReach[];
  ended: readonly StepEnd[];
  firstRuns: readonly FirstRun[];
  /** The counts `workflowMessageCounts` asks for. */
  messages: readonly MessageCount[];
}

type ByReason = Record<string, number>;

export interface StepFigures {
  stepId: string;
  type: WorkflowStep["type"];
  /** The runs started in the period that reached the step. */
  reached: number;
  /** Those of them waiting at the step now. */
  waiting: number;
  /** Those that exited or failed at the step, by reason; a reason with none is left out. */
  exitedBy: ByReason;
  failedBy: ByReason;
  /** A send step's figures of those runs' messages there; absent for other steps. */
  delivery?: DeliveryFigures;
}

export interface VersionFigures {
  version: number;
  firstRunAt: number;
  runs: { started: number } & Record<RunStatus, number>;
  /** Exited and failed runs by reason; a reason with none is left out. */
  exitedBy: ByReason;
  failedBy: ByReason;
  steps: StepFigures[];
}

export interface WorkflowReport {
  workflowId: string;
  from: number;
  to: number;
  /** What the period selects: the runs that started in it, and their messages. */
  cohort: "runs_started";
  caveats: ReportCaveat[];
  /** Each version with a run started in the period, the earliest first. */
  versions: VersionFigures[];
}

/** The versions with a run in `runs`, the earliest first. */
export function countedVersions(runs: readonly RunCount[]): number[] {
  return [...new Set(runs.map((r) => r.version))].sort((a, b) => a - b);
}

export function workflowReport(
  query: WorkflowReportQuery,
  counts: WorkflowReportCounts,
): WorkflowReport {
  return {
    workflowId: query.workflowId,
    from: query.from,
    to: query.to,
    cohort: "runs_started",
    caveats: ["versions_not_concurrent", "opens_unreliable"],
    versions: countedVersions(counts.runs).map((version) => versionFigures(version, counts)),
  };
}

function add(byReason: ByReason, reason: string | null, count: number): void {
  if (reason !== null) byReason[reason] = (byReason[reason] ?? 0) + count;
}

function versionFigures(version: number, counts: WorkflowReportCounts): VersionFigures {
  const steps = counts.definitions.get(version);
  const firstRun = counts.firstRuns.find((f) => f.version === version);
  if (steps === undefined || firstRun === undefined) {
    throw new Error(`workflowReport: version ${version} has runs but no definition or first run`);
  }
  const runs = { started: 0, active: 0, waiting: 0, completed: 0, exited: 0, failed: 0 };
  const exitedBy: ByReason = {};
  const failedBy: ByReason = {};
  const ofVersion = counts.runs.filter((r) => r.version === version);
  for (const { status, reason, count } of ofVersion) {
    runs.started += count;
    runs[status] += count;
    if (status === "exited") add(exitedBy, reason, count);
    if (status === "failed") add(failedBy, reason, count);
  }
  return {
    version,
    firstRunAt: firstRun.at,
    runs,
    exitedBy,
    failedBy,
    steps: steps.map((step) => stepFigures(version, step, ofVersion, counts)),
  };
}

function stepFigures(
  version: number,
  step: WorkflowStep,
  runs: readonly RunCount[],
  counts: WorkflowReportCounts,
): StepFigures {
  const here = <T extends { version: number; stepId: string }>(rows: readonly T[]) =>
    rows.filter((r) => r.version === version && r.stepId === step.id);
  const exitedBy: ByReason = {};
  const failedBy: ByReason = {};
  for (const { status, reason, runs: n } of here(counts.ended)) {
    add(status === "exited" ? exitedBy : failedBy, reason, n);
  }
  const figures: StepFigures = {
    stepId: step.id,
    type: step.type,
    reached: here(counts.reached).reduce((sum, r) => sum + r.runs, 0),
    waiting: runs
      .filter((r) => r.status === "waiting" && r.waitingAt === step.id)
      .reduce((sum, r) => sum + r.count, 0),
    exitedBy,
    failedBy,
  };
  if (step.type === "send_email")
    figures.delivery = deliveryFigures(here(counts.messages.map(withStep)));
  return figures;
}

/** A message count's step, for `here`: the counts `workflowMessageCounts` asks for are grouped by step. */
function withStep(count: MessageCount): MessageCount & { version: number; stepId: string } {
  if (count.version === null || count.stepId === null) {
    throw new Error("workflowReport: a message count is not grouped by version and step");
  }
  return { ...count, version: count.version, stepId: count.stepId };
}
