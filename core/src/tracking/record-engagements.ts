// SPDX-License-Identifier: AGPL-3.0-only
import { scopeForTrackingEvent } from "../auth";
import type { ProjectCommands } from "../commands";
import { logError } from "../log";
import type { ControlStore, ProjectExecutor } from "../ports";
import type { EngagementWindows, TrackingJob } from "./engagement";

// The `tracking` queue's consumer (ADR 0046): the clicks and opens of one batch, applied
// to each project's store in one command per project. It runs where the
// project stores are, beside the delivery consumer, never in the tracker.

export interface EngagementRecordingDeps {
  executor: ProjectExecutor<ProjectCommands>;
  control: Pick<ControlStore, "findProject">;
  windows: EngagementWindows;
  /** `ENGAGEMENT_MAX_COUNT_PER_MESSAGE`. */
  maxRecordsPerMessage: number;
}

export interface RecordEngagementJobsResult {
  /** Projects whose clicks and opens were not applied, for the caller to retry; every other one is done. */
  failed: ReadonlySet<string>;
}

/**
 * Applies `jobs`, one project at a time, so one project's failing store never
 * holds back another's clicks and opens. A project the control plane does not know
 * (deleted since the mail went out) is dropped and logged by its ID. A project
 * whose scope or store throws is logged and returned in `failed`: every click
 * and open is applied once per event ID, so retrying them records none twice.
 */
export async function recordEngagementJobs(
  deps: EngagementRecordingDeps,
  jobs: readonly TrackingJob[],
): Promise<RecordEngagementJobsResult> {
  const byProject = new Map<string, TrackingJob[]>();
  for (const job of jobs) {
    const projectJobs = byProject.get(job.projectId);
    if (projectJobs === undefined) byProject.set(job.projectId, [job]);
    else projectJobs.push(job);
  }
  const failed = new Set<string>();
  for (const [projectId, projectJobs] of byProject) {
    try {
      const scope = await scopeForTrackingEvent(deps.control, projectId);
      if (scope === null) {
        logError(
          `dropping ${projectJobs.length} recorded clicks and opens of unknown project ${projectId}`,
        );
        continue;
      }
      const result = await deps.executor.execute(scope, "recordEngagements", {
        jobs: projectJobs,
        windows: deps.windows,
        maxRecordsPerMessage: deps.maxRecordsPerMessage,
      });
      if (result.unmatched > 0) {
        logError(
          `dropping ${result.unmatched} recorded clicks and opens of project ${projectId}: no such message`,
        );
      }
      if (result.closed > 0) {
        logError(
          `dropping ${result.closed} recorded clicks and opens of project ${projectId}: its workspace is closed`,
        );
      }
      if (result.capped > 0) {
        logError(
          `storing none of ${result.capped} recorded clicks and opens of project ${projectId}: their messages keep the most of them`,
        );
      }
    } catch (error) {
      logError(`recording clicks and opens of project ${projectId} failed`, error);
      failed.add(projectId);
    }
  }
  return { failed };
}
