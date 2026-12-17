// SPDX-License-Identifier: AGPL-3.0-only
import { Link } from "react-router";
import { waitingSearch } from "./waiting-scope";
import { useId, type ReactNode } from "react";
import { dayIn, formatDayWithYear, formatPeriod, type DeliveryPeriod } from "../../metrics/period";
import { listWords, percentAfter, shareOf, type Share } from "../../metrics/share";
import { ShareValue } from "../../metrics/ShareValue";
import type {
  StepMetrics,
  VersionMetrics,
  Workflow,
  WorkflowMetrics,
} from "../../project/project-client";
import { useProjectRead } from "../../project/project-read";
import { readRefusal } from "../../project/refusals";
import { Button } from "../../ui/Button";
import { formatCount } from "../../ui/format";
import { ErrorState } from "../../ui/states";
import { Table } from "../../ui/Table";
import type { WorkspacesErrorCode } from "../../workspaces/workspaces-client";
import { LOG_REASON_WORDS } from "../messages/message-codes";
import { VersionMarks } from "./VersionMarks";
import type { ChartFirstRun } from "../../metrics/chart-columns";

// A workflow's runs started in the Delivery section's period, by version and step
// (metrics.workflow; DESIGN.md, "Figures and the chart"): the counts beside each step of the
// version on screen, and the versions side by side under Delivery. They count runs by when they
// started, not messages by when they were sent, so the words always say which runs they count.

/** An answer of metrics.workflow, with the period and the zone it was asked for. */
export interface RunsAnswer {
  metrics: WorkflowMetrics;
  period: DeliveryPeriod;
  /** The zone the period's days are in, for the day each version first ran. */
  timeZone: string;
}

/**
 * The runs on screen. Another period is read over the answer on screen, which keeps its own
 * period, so its words never name the period being read. A failed read replaces it: it is not the
 * period asked for.
 */
export type Runs =
  | { status: "loading" }
  | { status: "error"; code: WorkspacesErrorCode | null; retry: () => void }
  | { status: "ready"; answer: RunsAnswer; reading: boolean };

/** Reads the runs started in `period`, counting its days in `timeZone`. */
export function useWorkflowRuns(
  workflowId: string,
  period: DeliveryPeriod,
  timeZone: string,
): Runs {
  const { from, to } = period;
  const { state, reload, refresh } = useProjectRead(
    `runs:${workflowId}:${from}:${to}:${timeZone}`,
    async (client, projectId): Promise<RunsAnswer> => ({
      metrics: await client.getWorkflowMetrics(projectId, { id: workflowId, from, to }),
      period,
      timeZone,
    }),
    { keepShownOnNewKey: true },
  );
  switch (state.status) {
    case "error":
      return { status: "error", code: state.code, retry: reload };
    case "ready":
      return state.refresh.status === "error"
        ? { status: "error", code: state.refresh.code, retry: refresh }
        : { status: "ready", answer: state.data, reading: state.refresh.status === "loading" };
    // A page with no project never gets this far: it shows NoProject before the workflow.
    default:
      return { status: "loading" };
  }
}

/**
 * Reads the workflow's runs started in the period once for what shows them, the step counts on
 * Steps and the versions on Metrics (DESIGN.md, "Workflows and Workflow"). A page renders it once
 * either tab is first chosen, so the read waits until then.
 */
export function WorkflowRunsRead({
  workflowId,
  period,
  timeZone,
  children,
}: {
  workflowId: string;
  period: DeliveryPeriod;
  timeZone: string;
  children: (runs: Runs) => ReactNode;
}) {
  return children(useWorkflowRuns(workflowId, period, timeZone));
}

function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

function reasonWords(reason: string): string {
  return Object.hasOwn(LOG_REASON_WORDS, reason) ? LOG_REASON_WORDS[reason]! : reason;
}

/** The figures of one version's runs, if the answer on screen has any. */
export function versionRuns(runs: Runs, version: number): VersionMetrics | undefined {
  return runs.status === "ready"
    ? runs.answer.metrics.versions.find((entry) => entry.version === version)
    : undefined;
}

/** When a version first ran, if that is inside the period of the answer on screen: the chart marks it. */
export type FirstRun = ChartFirstRun;

/** The versions that first ran inside the answer's period: for the chart's marks. */
export function firstRuns(runs: Runs): FirstRun[] {
  if (runs.status !== "ready") return [];
  const { metrics, period } = runs.answer;
  return metrics.versions
    .filter((entry) => entry.firstRunAt >= period.from && entry.firstRunAt < period.to)
    .map((entry) => ({ version: entry.version, at: entry.firstRunAt }));
}

/**
 * The line above the chain: which runs the counts beside the steps are, in the words of the
 * answer on screen. While another period is read it says so; when the read fails it says that,
 * quietly, with a way to read them again: the alert for the failure is under Delivery.
 */
export function StepCountsLine({ runs, version }: { runs: Runs; version: number }) {
  let words: string;
  switch (runs.status) {
    case "loading":
      words = "Reading the step counts…";
      break;
    case "error":
      return (
        <div className="version-note" role="status">
          <p>{`Could not read the step counts. ${readRefusal(runs.code)}`}</p>
          <Button size="small" onClick={runs.retry}>
            Try again
          </Button>
        </div>
      );
    case "ready": {
      const { period } = runs.answer;
      const days = formatPeriod(period.firstDay, period.lastDay);
      const entry = versionRuns(runs, version);
      words =
        entry === undefined
          ? `No runs started on v${version} from ${days}.`
          : `Beside each step: the ${plural(entry.runs.started, "run", "runs")} that started on v${version} from ${days}.`;
      if (runs.reading) words += " Reading another period…";
    }
  }
  return (
    <p className="muted" role="status">
      {words}
    </p>
  );
}

/** What the runs of `entry` did at each step, for the chain's `stepAside`. */
export function stepCounts(
  runs: Runs,
  version: number,
  params: URLSearchParams,
): (stepId: string, canWait: boolean) => ReactNode {
  return (stepId, canWait) => {
    if (runs.status !== "ready")
      return canWait ? (
        <span className="muted">
          {runs.status === "loading" ? "Loading waiting count…" : "Waiting count unavailable"}
        </span>
      ) : null;
    const entry = versionRuns(runs, version);
    const step = entry?.steps.find((candidate) => candidate.stepId === stepId);
    if (entry && !step)
      return canWait ? <span className="muted">Waiting count unavailable</span> : null;
    const { from, to } = runs.answer.metrics;
    const count = step?.waiting ?? 0;
    const link = !canWait ? null : count === 0 ? (
      <span>0 waiting here now</span>
    ) : (
      <Link
        className="figure-link"
        to={{
          search: waitingSearch(params, { version, step: stepId, from, to }, runs.answer.timeZone),
        }}
        aria-label={`${count} waiting here now at ${stepId} on v${version}`}
      >
        <strong className="numeric">{formatCount(count)}</strong> waiting here now
      </Link>
    );
    return step && entry ? (
      <StepCounts step={step} started={entry.runs.started} waiting={link} />
    ) : (
      link
    );
  };
}

function StepCounts({
  step,
  started,
  waiting,
}: {
  step: StepMetrics;
  started: number;
  waiting: ReactNode;
}) {
  const lines: [key: string, count: number, words: string][] = [
    [
      "reached",
      step.reached,
      `of ${plural(started, "run", "runs")} reached it${percentAfter({ count: step.reached, outOf: started })}`,
    ],
  ];
  if (waiting !== null) lines.push(["waiting", step.waiting, "waiting here now"]);
  for (const [reason, n] of Object.entries(step.exitedBy)) {
    lines.push([`exited:${reason}`, n, `exited here: ${reasonWords(reason)}`]);
  }
  for (const [reason, n] of Object.entries(step.failedBy)) {
    lines.push([`failed:${reason}`, n, `failed here: ${reasonWords(reason)}`]);
  }
  const delivery = step.delivery;
  if (delivery !== undefined) {
    const ended = [...Object.values(delivery.skipped), ...Object.values(delivery.failed)].reduce(
      (sum, n) => sum + n,
      0,
    );
    lines.push([
      "sent",
      delivery.sent,
      ended === 0 ? "sent" : `sent · ${formatCount(ended)} skipped or failed`,
    ]);
    // Each of sent, from its rate: a count and its share of the same messages, the sent ones.
    const { delivery: delivered, bounce, complaint } = delivery.rates;
    if (delivery.sent > 0)
      lines.push(["delivered", delivered.count, `delivered ${shareOf(delivered)}`]);
    if (bounce.count > 0) lines.push(["bounced", bounce.count, `bounced ${shareOf(bounce)}`]);
    if (complaint.count > 0) {
      lines.push(["complained", complaint.count, `complained ${shareOf(complaint)}`]);
    }
  }
  return (
    <ul className="step-counts" aria-label="Runs at this step">
      {lines.map(([key, count, words]) => (
        <li key={key}>
          {key === "waiting" ? (
            waiting
          ) : (
            <>
              <strong className="numeric">{formatCount(count)}</strong> {words}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A version's sending figures: the sums of its send steps'. */
function versionSending(entry: VersionMetrics) {
  const sum = (pick: (delivery: NonNullable<StepMetrics["delivery"]>) => number) =>
    entry.steps.reduce(
      (total, { delivery }) => total + (delivery === undefined ? 0 : pick(delivery)),
      0,
    );
  const sent = sum((d) => d.sent);
  const ofSent = (count: number): Share => ({ count, outOf: sent, of: "sent" });
  return {
    sent,
    // The counts of the rates, which are of the sent messages, as the denominator is.
    delivered: ofSent(sum((d) => d.rates.delivery.count)),
    bounced: ofSent(sum((d) => d.rates.bounce.count)),
    complained: ofSent(sum((d) => d.rates.complaint.count)),
  };
}

/**
 * The versions side by side, under Delivery: their send steps' messages, then how many of the
 * runs completed and when each version first ran. Newest first, as in Version history. Versions
 * ran at different times, which it says.
 */
export function RunsByVersion({ runs, workflow }: { runs: Runs; workflow: Workflow }) {
  const headingId = useId();
  let body: ReactNode;
  let cohort: ReactNode = null;
  switch (runs.status) {
    case "loading":
      body = (
        <p className="muted" role="status">
          Reading the runs by version…
        </p>
      );
      break;
    case "error":
      body = (
        <ErrorState title="Could not load the runs by version" onRetry={runs.retry}>
          {readRefusal(runs.code)}
        </ErrorState>
      );
      break;
    case "ready": {
      const { metrics, period, timeZone } = runs.answer;
      const words = formatPeriod(period.firstDay, period.lastDay);
      cohort = (
        <p className="muted">
          {`The runs that started from ${words}, by the version they ran, and the messages their send steps created, however late they were sent. The message list filters by first send attempt or creation, so it cannot reproduce these version and step totals.`}
        </p>
      );
      body =
        metrics.versions.length === 0 ? (
          <p className="muted">{`No runs started from ${words}.`}</p>
        ) : (
          <VersionsTable
            versions={metrics.versions}
            caveats={metrics.caveats}
            period={period}
            timeZone={timeZone}
            workflow={workflow}
          />
        );
    }
  }
  return (
    <section
      className="stack-tight delivery-versions"
      aria-labelledby={headingId}
      aria-busy={runs.status === "ready" && runs.reading}
    >
      <h3 id={headingId}>Runs by version</h3>
      {cohort}
      {body}
    </section>
  );
}

function VersionsTable({
  versions,
  caveats,
  period,
  timeZone,
  workflow,
}: {
  versions: readonly VersionMetrics[];
  caveats: WorkflowMetrics["caveats"];
  period: DeliveryPeriod;
  timeZone: string;
  workflow: Workflow;
}) {
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);
  const firstDay = (entry: VersionMetrics) => dayIn(entry.firstRunAt, timeZone);
  const earlier = newestFirst
    .filter((entry) => firstDay(entry) < period.firstDay)
    .map((entry) => `v${entry.version}`);
  return (
    <>
      <Table
        caption={`Runs started from ${formatPeriod(period.firstDay, period.lastDay)}, by version`}
        columns={["Version", "Delivered", "Bounced", "Complained", "Completed", "First run"]}
        rowKeys={newestFirst.map((entry) => String(entry.version))}
        rows={newestFirst.map((entry) => {
          const sending = versionSending(entry);
          const first = firstDay(entry);
          return [
            <span className="version-cell">
              <span className="numeric mono">v{entry.version}</span>
              <VersionMarks workflow={workflow} version={entry.version} />
            </span>,
            ...(sending.sent === 0
              ? [0, 1, 2].map(() => <span className="muted">None sent</span>)
              : [
                  <ShareValue share={sending.delivered} />,
                  <ShareValue share={sending.bounced} />,
                  <ShareValue share={sending.complained} />,
                ]),
            <ShareValue
              share={{ count: entry.runs.completed, outOf: entry.runs.started, of: "runs" }}
            />,
            <span className="numeric">
              {first < period.firstDay
                ? `Before ${formatDayWithYear(period.firstDay)}`
                : formatDayWithYear(first)}
            </span>,
          ];
        })}
        empty={null}
      />
      {earlier.length === 0 ? null : (
        <p className="muted">
          {`${listWords(earlier)} first ran before ${formatDayWithYear(period.firstDay)}: ${earlier.length === 1 ? "its figures count" : "their figures count"} only the runs that started from then.`}
        </p>
      )}
      {caveats.includes("versions_not_concurrent") ? (
        <p className="muted">
          The versions ran at different times, so a difference between them does not show that a
          change caused it.
        </p>
      ) : null}
    </>
  );
}
