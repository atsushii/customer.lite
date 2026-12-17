// SPDX-License-Identifier: AGPL-3.0-only
import type {
  FirstRun,
  RunCount,
  RunStatus,
  StepEnd,
  StepReach,
  WorkflowReportQuery,
} from "@customer-lite/core";
import { sql, type Kysely, type RawBuilder } from "kysely";
import type { DB } from "./schema";
import type { StoreDialect } from "./store-dialect";

// The store's counts of one workflow's runs for metrics.workflow (ADR 0047): the
// runs started in a period, read through `runs_workflow_started` (migration 15,
// rebuilt by migration 25 with the run ID last), their step logs through
// `step_logs_run`, and each version's earliest run through
// `runs_workflow_version_started` (migration 15). The period's reads name their
// index: without statistics, SQLite may pick the version index, which has no
// range on the start, and read every run of the workflow. And they read the
// runs first and each run's logs after (CROSS JOIN, with the join's terms in
// WHERE, since Postgres takes no ON after it), never every step log of the
// project.

/** The index of one workflow's runs by start (migration 15, rebuilt by migration 25); runs.list reads it too. */
export const RUNS_BY_START = "runs_workflow_started";

const periodRuns = (projectId: string, query: WorkflowReportQuery) =>
  sql`r.project_id = ${projectId} AND r.workflow_id = ${query.workflowId}
      AND r.created_at >= ${query.from} AND r.created_at < ${query.to}`;

/** The runs started in the period, by version, status, reason, and a waiting run's step. */
export function runCountsQuery(
  dialect: StoreDialect,
  projectId: string,
  query: WorkflowReportQuery,
): RawBuilder<{
  version: number;
  status: string;
  reason: string | null;
  waiting_at: string | null;
  n: number;
}> {
  return sql`SELECT r.version AS version, r.status AS status, r.reason AS reason,
      CASE WHEN r.status = 'waiting' THEN r.current_step_id END AS waiting_at, COUNT(*) AS n
    FROM runs r ${dialect.indexHint(RUNS_BY_START)}
    WHERE ${periodRuns(projectId, query)}
    GROUP BY 1, 2, 3, 4`;
}

/**
 * For each version and step, the runs started in the period with a step-log entry at the step. The
 * trigger's `started` entry is left out by its outcome, not its step ID, which a step may also have.
 */
export function stepReachQuery(
  dialect: StoreDialect,
  projectId: string,
  query: WorkflowReportQuery,
): RawBuilder<{ version: number; step_id: string; n: number }> {
  return sql`SELECT r.version AS version, l.step_id AS step_id, COUNT(DISTINCT r.id) AS n
    FROM runs r ${dialect.indexHint(RUNS_BY_START)}
    CROSS JOIN step_logs l
    WHERE l.project_id = r.project_id AND l.run_id = r.id AND ${periodRuns(projectId, query)}
      AND l.outcome <> 'started'
    GROUP BY r.version, l.step_id`;
}

/**
 * For each version and step, the runs started in the period that exited or failed there, by the
 * `status:reason` outcome a run logs once, at the step it ends on. A message's own outcomes (such
 * as `failed:provider_rejected`) are logged with its ID, so they are left out.
 */
export function stepEndQuery(
  dialect: StoreDialect,
  projectId: string,
  query: WorkflowReportQuery,
): RawBuilder<{ version: number; step_id: string; outcome: string; n: number }> {
  return sql`SELECT r.version AS version, l.step_id AS step_id, l.outcome AS outcome,
      COUNT(DISTINCT r.id) AS n
    FROM runs r ${dialect.indexHint(RUNS_BY_START)}
    CROSS JOIN step_logs l
    WHERE l.project_id = r.project_id AND l.run_id = r.id AND ${periodRuns(projectId, query)}
      AND r.status IN ('exited', 'failed')
      AND l.message_id IS NULL AND (l.outcome = r.status OR l.outcome LIKE r.status || ':%')
    GROUP BY r.version, l.step_id, l.outcome`;
}

/** The start of one version's earliest retained run. */
export function firstRunQuery(
  projectId: string,
  workflowId: string,
  version: number,
): RawBuilder<{ at: number | null }> {
  return sql`SELECT MIN(created_at) AS at
    FROM runs
    WHERE project_id = ${projectId} AND workflow_id = ${workflowId} AND version = ${version}`;
}

export async function countStartedRuns(
  db: Kysely<DB>,
  dialect: StoreDialect,
  projectId: string,
  query: WorkflowReportQuery,
): Promise<RunCount[]> {
  const { rows } = await runCountsQuery(dialect, projectId, query).execute(db);
  return rows.map((row) => ({
    version: Number(row.version),
    status: row.status as RunStatus,
    reason: row.reason,
    waitingAt: row.waiting_at,
    count: Number(row.n),
  }));
}

export async function countReachedSteps(
  db: Kysely<DB>,
  dialect: StoreDialect,
  projectId: string,
  query: WorkflowReportQuery,
): Promise<StepReach[]> {
  const { rows } = await stepReachQuery(dialect, projectId, query).execute(db);
  return rows.map((row) => ({
    version: Number(row.version),
    stepId: row.step_id,
    runs: Number(row.n),
  }));
}

export async function countEndedAtSteps(
  db: Kysely<DB>,
  dialect: StoreDialect,
  projectId: string,
  query: WorkflowReportQuery,
): Promise<StepEnd[]> {
  const { rows } = await stepEndQuery(dialect, projectId, query).execute(db);
  return rows.map((row) => {
    const [status, ...reason] = row.outcome.split(":");
    return {
      version: Number(row.version),
      stepId: row.step_id,
      status: status as StepEnd["status"],
      reason: reason.length === 0 ? null : reason.join(":"),
      runs: Number(row.n),
    };
  });
}

export async function firstRuns(
  db: Kysely<DB>,
  projectId: string,
  workflowId: string,
  versions: readonly number[],
): Promise<FirstRun[]> {
  const found: FirstRun[] = [];
  // One indexed MIN per version: SQLite reads only the first entry of each version's range.
  for (const version of versions) {
    const { rows } = await firstRunQuery(projectId, workflowId, version).execute(db);
    const at = rows[0]?.at;
    if (at !== null && at !== undefined) found.push({ version, at: Number(at) });
  }
  return found;
}
