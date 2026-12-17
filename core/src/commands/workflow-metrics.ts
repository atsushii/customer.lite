// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkflowStep } from "../engine/definition";
import type { ProjectCommand } from "../ports";
import {
  countedVersions,
  workflowMessageCounts,
  workflowReport,
  type WorkflowReport,
  type WorkflowReportQuery,
} from "../reports/workflow-report";

/**
 * One workflow's funnel by version over the runs started in [from, to) (ADR 0047), or null when
 * the project has no such workflow. Every figure is read in this one transaction, so the run,
 * step, and message counts agree with each other.
 */
export const getWorkflowMetrics: ProjectCommand<
  WorkflowReportQuery,
  WorkflowReport | null
> = async (tx, query) => {
  if ((await tx.workflows.get(query.workflowId)) === null) return null;
  const runs = await tx.runs.countStarted(query);
  const versions = countedVersions(runs);
  if (versions.length === 0) {
    return workflowReport(query, {
      definitions: new Map(),
      runs,
      reached: [],
      ended: [],
      firstRuns: [],
      messages: [],
    });
  }
  const definitions = new Map<number, readonly WorkflowStep[]>();
  for (const version of versions) {
    const record = await tx.workflows.getVersion(query.workflowId, version);
    if (record === null)
      throw new Error(`getWorkflowMetrics: version ${version} has runs but no row`);
    definitions.set(version, record.definition.steps);
  }
  return workflowReport(query, {
    definitions,
    runs,
    reached: await tx.runs.countReached(query),
    ended: await tx.runs.countEnded(query),
    firstRuns: await tx.runs.firstRuns(query.workflowId, versions),
    messages: await tx.messages.count(workflowMessageCounts(query)),
  });
};
