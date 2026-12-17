// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import type { Run } from "../../project/project-client";
import { formatDateTime } from "../../ui/format";
import { Table } from "../../ui/Table";
import { CustomerLink } from "../customers/CustomerLink";
import { VersionStepLink, WorkflowVersionLink } from "../workflows/version-links";
import { isQuarantined, RunStatus } from "./run-status";

/**
 * Runs, newest started first as the API lists them (ADR 0061). The first column is the other
 * side of the list: a customer's runs start with the workflow and the version each pinned, and a
 * workflow's with the customer, and end with the version the run pinned. The status follows it, so a narrow
 * screen keeps both in view; then the step the run waits at or ended at, linked to that version
 * with its panel open, when a waiting run is next due, and when it started. Lines under the table
 * say what a quarantined run is, and why a run names no step, when a listed run needs them.
 */
export function RunTable({
  caption,
  runs,
  firstColumn,
  empty,
}: {
  caption: string;
  runs: readonly Run[];
  /**
   * What the first column names: the workflow and version, for one customer's runs, or the
   * customer, for one workflow's, which then end with a Version column.
   */
  firstColumn: "workflow" | "customer";
  empty: ReactNode;
}) {
  return (
    <div className="run-table">
      <Table
        caption={caption}
        columns={[
          firstColumn === "workflow" ? "Workflow" : "Customer",
          "Status",
          "Step",
          "Waiting until",
          "Started",
          ...(firstColumn === "customer" ? ["Version"] : []),
        ]}
        rowKeys={runs.map((run) => run.id)}
        rows={runs.map((run) => [
          firstColumn === "workflow" ? (
            <WorkflowVersionLink workflowId={run.workflowId} version={run.version} />
          ) : (
            <CustomerLink id={run.customerId} />
          ),
          <RunStatus run={run} />,
          <RunStep run={run} />,
          // Null unless waiting; a quarantined run is due nowhere, whatever the row still holds.
          run.waitingUntil === null || isQuarantined(run) ? (
            <span className="muted">None</span>
          ) : (
            <span className="numeric">{formatDateTime(run.waitingUntil)}</span>
          ),
          <span className="numeric">{formatDateTime(run.startedAt)}</span>,
          ...(firstColumn === "customer"
            ? [<span className="numeric">{`v${run.version}`}</span>]
            : []),
        ])}
        empty={empty}
      />
      {runs.some(isQuarantined) ? (
        <p className="muted">
          Quarantined: the run stopped advancing after repeated failures. It stays at its step, and
          nothing moves it on now.
        </p>
      ) : null}
      {runs.some((run) => run.currentStepId === null) ? (
        <p className="muted">
          A run that ended at its first step before such steps were recorded names no step.
        </p>
      ) : null}
    </div>
  );
}

/** The step the run waits at or ended at, in the version it pinned; "Not recorded" without one. */
function RunStep({ run }: { run: Run }) {
  if (run.currentStepId === null) return <span className="muted">Not recorded</span>;
  return (
    <VersionStepLink workflowId={run.workflowId} version={run.version} stepId={run.currentStepId} />
  );
}
