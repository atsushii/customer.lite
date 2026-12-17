// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useMemo, type ComponentProps, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { engagementColumns, intervalColumns, NOTHING_TO_CHART } from "../../metrics/chart-columns";
import {
  CLICKS_SERIES,
  DELIVERY_SERIES,
  DeliveryChart,
  OPENS_SERIES,
} from "../../metrics/DeliveryChart";
import { figuresRefusal } from "../../metrics/refusal";
import type { PeriodView } from "../../metrics/period-link";
import { ShareValue } from "../../metrics/ShareValue";
import { WhatSentAndDeliveredCount } from "../../metrics/WhatSentAndDeliveredCount";
import {
  cohortLine,
  DAYS_AT_MOST,
  fitsByDay,
  formatPeriod,
  PERIOD_PRESETS,
  timeZoneNames,
  type DeliveryInterval,
  type DeliveryLink,
  type DeliveryPeriod,
  type PeriodPreset,
} from "../../metrics/period";
import { sentOfCreated, type Share } from "../../metrics/share";
import type { DeliveryFigures, MetricsReport, Workflow } from "../../project/project-client";
import { useProjectRead } from "../../project/project-read";
import {
  CONVERSIONS_NOT_RECORDED,
  ENGAGEMENT_COHORT,
  HUMAN_CLICKS_ARE_ESTIMATES,
  notMeasured,
  noneTrackedInPeriod,
  type EngagementKind,
  notTrackedForWorkflow,
  OPENS_ARE_ESTIMATES,
} from "../../tracking/hints";
import { formatCount } from "../../ui/format";
import { Section, SummaryItem } from "../../ui/layout";
import { EmptyState, ErrorState, LoadingState } from "../../ui/states";
import { Table } from "../../ui/Table";
import { mayHaveBeenSent, REASON_WORDS } from "../messages/message-codes";
import type { MessageFilters } from "../messages/message-list-link";
import { FigureLink, type FigureScope } from "../messages/MessagesLink";
import {
  DELIVERY_ID,
  readChartSeries,
  withoutVersionLink,
  withChart,
  withTab,
  type ChartSeriesName,
} from "./paths";
import { firstRuns, RunsByVersion, type FirstRun, type Runs } from "./WorkflowRuns";

// A workflow's Delivery section (DESIGN.md, "Figures and the chart"): the messages its steps
// created in a period, by the day each was first attempted (metrics.get's cohort), as figures
// with their denominators, one stacked-column chart, and the messages skipped or failed, by
// reason. The period, the interval and the zone are in the link, so a link shows what it names.

interface DeliveryRead {
  period: DeliveryPeriod;
  report: MetricsReport;
  /** The zone the answer counted its days in. */
  timeZone: string;
}

export function WorkflowDelivery({
  workflow,
  view,
  runs,
}: {
  workflow: Workflow;
  /** The period, interval and zone the link names, shared with the step counts. */
  view: PeriodView;
  /** The workflow's runs started in the period, for the versions and their marks on the chart. */
  runs: Runs;
}) {
  const workflowId = workflow.id;
  const { link, notes, browserZone, period, change } = view;

  // Another period is read over the one on screen, which stays until its answer arrives.
  const { state, reload, refresh } = useProjectRead(
    `delivery:${workflowId}:${period.from}:${period.to}:${link.timeZone}:${link.interval}`,
    async (client, projectId): Promise<DeliveryRead> => {
      const metrics = await client.getMetrics(projectId, {
        from: period.from,
        to: period.to,
        timezone: link.timeZone,
        interval: link.interval,
        workflowId,
      });
      if (metrics.report === null) throw new Error("metrics.get answered a period with no report");
      return { period, report: metrics.report, timeZone: metrics.timezone };
    },
    { keepShownOnNewKey: true },
  );

  const reading = state.status === "ready" && state.refresh.status === "loading";
  const failure =
    state.status === "error"
      ? state.code
      : state.status === "ready" && state.refresh.status === "error"
        ? state.refresh.code
        : undefined;
  return (
    <Section title="Delivery" id={DELIVERY_ID}>
      <DeliveryControls link={link} browserZone={browserZone} onChange={change} />
      {notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {/* Always there, so a screen reader is told when its words change. */}
      <p role="status" className="muted delivery-reading">
        {reading ? "Reading the figures again…" : ""}
      </p>
      {state.status === "loading" ? <LoadingState label="Loading the delivery figures" /> : null}
      {failure !== undefined ? (
        // A failed read of another period replaces the figures: they are not the period asked for.
        <ErrorState
          title="Could not load the delivery figures"
          onRetry={state.status === "ready" ? refresh : reload}
        >
          {figuresRefusal(failure, "Choose another time zone, such as UTC.")}
        </ErrorState>
      ) : null}
      {state.status === "ready" && failure === undefined ? (
        <div className="delivery-body" aria-busy={reading}>
          <DeliveryFiguresView read={state.data} workflow={workflow} firstRuns={firstRuns(runs)} />
        </div>
      ) : null}
      {/* The runs are read on their own, so they show while the messages load or cannot be read. */}
      <RunsByVersion runs={runs} workflow={workflow} />
      {state.status === "ready" && failure === undefined && state.data.report.total.messages > 0 ? (
        <p className="muted">
          Delivered, bounced and complained count each message on its own: one delivered and then
          complained about is in both, so together they can be more than the messages sent.{" "}
          {CONVERSIONS_NOT_RECORDED}
        </p>
      ) : null}
    </Section>
  );
}

function DeliveryControls({
  link,
  browserZone,
  onChange,
}: {
  link: DeliveryLink;
  browserZone: string;
  onChange: (next: Partial<DeliveryLink>) => void;
}) {
  const id = useId();
  const zones = useMemo(
    () => timeZoneNames([browserZone, link.timeZone]),
    [browserZone, link.timeZone],
  );
  const byDay = fitsByDay(link.preset);
  return (
    <div className="delivery-controls">
      <div className="field">
        <label htmlFor={`${id}-period`}>Period</label>
        <select
          id={`${id}-period`}
          className="select"
          value={link.preset}
          onChange={(event) => onChange({ preset: event.target.value as PeriodPreset })}
        >
          {(Object.keys(PERIOD_PRESETS) as PeriodPreset[]).map((preset) => (
            <option key={preset} value={preset}>
              {PERIOD_PRESETS[preset].words}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-interval`}>Shown by</label>
        <select
          id={`${id}-interval`}
          className="select"
          value={link.interval}
          onChange={(event) => onChange({ interval: event.target.value as DeliveryInterval })}
        >
          <option value="day" disabled={!byDay}>
            {byDay ? "Day" : `Day (${DAYS_AT_MOST})`}
          </option>
          <option value="week">Week</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-zone`}>Time zone</label>
        <select
          id={`${id}-zone`}
          className="select"
          value={link.timeZone}
          onChange={(event) => onChange({ timeZone: event.target.value })}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone === browserZone ? `${zone} (this browser's)` : zone}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function DeliveryFiguresView({
  read,
  workflow,
  firstRuns,
}: {
  read: DeliveryRead;
  workflow: Workflow;
  /** When versions first ran in the period, marked on the chart. */
  firstRuns: readonly FirstRun[];
}) {
  const workflowId = workflow.id;
  const [params, setParams] = useSearchParams();
  const series = readChartSeries(params);
  const { period, report, timeZone } = read;
  const words = formatPeriod(period.firstDay, period.lastDay);
  const { total } = report;
  if (total.messages === 0) {
    return <EmptyState title={`No messages were created from ${words}`} />;
  }
  const interval: DeliveryInterval = report.interval === "week" ? "week" : "day";
  const ofSent = (count: number): Share => ({ count, outOf: total.sent, of: "sent" });
  // The messages a figure counts, as messages.list selects them: the same workflow and period.
  const scope: FigureScope = { workflowId, period, timeZone };
  return (
    <>
      <p className="muted">{cohortLine(period, interval, timeZone)}</p>
      <ul className="summary-list delivery-figures" aria-label="Delivery figures">
        <Figure
          label="Sent"
          share={sentOfCreated(total)}
          list={{ scope, what: "List the sent messages:", filters: { engagement: "sent" } }}
        />
        {total.sent === 0 ? null : (
          <>
            <Figure
              label="Delivered"
              share={total.rates.delivery}
              list={{
                scope,
                what: "List the delivered messages:",
                filters: { engagement: "sent_delivered" },
              }}
            />
            <Figure
              label="Bounced"
              share={total.rates.bounce}
              list={{
                scope,
                what: "List the bounced messages:",
                filters: { engagement: "sent_bounced" },
              }}
            />
            <Figure
              label="Complained"
              share={total.rates.complaint}
              list={{
                scope,
                what: "List the complained messages:",
                filters: { engagement: "sent_complained" },
              }}
            />
            <Figure label="No delivery result" share={ofSent(total.deliveryOutcomes.pending)} />
          </>
        )}
      </ul>
      {total.deliveryOutcomes.pending > 0 ? (
        <p className="muted">
          Messages cannot filter just the sent messages with no delivery result yet.
        </p>
      ) : null}
      {total.sent === 0 ? (
        <p className="muted">{NOTHING_TO_CHART}</p>
      ) : (
        <>
          <ChartChoice
            figures={total}
            scope={scope}
            chosen={series}
            onChoose={(next) =>
              // As a period change: the address names the chart, with no history entry.
              setParams((current) => withChart(current, next), {
                replace: true,
                preventScrollReset: true,
              })
            }
          />
          {/* Beside the opens and clicks figures above, whatever series is shown (ADR 0046). */}
          <p className="muted">{`${OPENS_ARE_ESTIMATES} ${HUMAN_CLICKS_ARE_ESTIMATES}`}</p>
          {series === "delivery" ? (
            <DeliveryChart
              // Another period's columns start with none pointed at.
              key={`${report.from}:${report.interval}`}
              series={DELIVERY_SERIES}
              interval={interval}
              columns={intervalColumns(
                read.report.intervals,
                interval,
                read.period.firstDay,
                firstRuns,
              )}
            />
          ) : (
            <EngagementChart
              kind={series}
              read={read}
              interval={interval}
              firstRuns={firstRuns}
              trackedForWorkflow={workflow.tracking[series]}
              settings={settingsSearch(params)}
            />
          )}
        </>
      )}
      {/* After the chart, so the figures lead to it. */}
      <WhatSentAndDeliveredCount />
      <NotSent figures={total} scope={scope} />
    </>
  );
}

/** The page's address on Settings, keeping the period: where the workflow's tracking changes. */
function settingsSearch(params: URLSearchParams): string {
  return `?${withChart(withTab(withoutVersionLink(params), "settings"), "delivery").toString()}`;
}

/**
 * The chart's series, one at a time (DESIGN.md, "Figures and the chart"): native radios before
 * the chart, each with its share and denominator written out, and the human figures linked to
 * those messages. An engagement series with no tracked message says so, never 0%.
 */
function ChartChoice({
  figures,
  scope,
  chosen,
  onChoose,
}: {
  figures: DeliveryFigures;
  scope: FigureScope;
  chosen: ChartSeriesName;
  onChoose: (next: ChartSeriesName) => void;
}) {
  const id = useId();
  const engaged = (
    share: Share,
    words: string,
    what: string,
    engagement: "sent_human_opened" | "sent_human_clicked",
    none: string,
  ) =>
    share.outOf === 0 ? (
      <span className="muted">{none}</span>
    ) : (
      <FigureLink scope={scope} filters={{ engagement }} count={share.count} what={what}>
        <ShareValue share={share} words={words} />
      </FigureLink>
    );
  const options: { value: ChartSeriesName; label: string; figure: ReactNode }[] = [
    {
      value: "delivery",
      label: "Sent and delivered",
      figure: <ShareValue share={figures.rates.delivery} words="delivered" />,
    },
    {
      value: "opens",
      label: "Human opens",
      figure: engaged(
        figures.rates.humanOpen,
        "opened by a person",
        "List the messages opened by a person:",
        "sent_human_opened",
        notMeasured("opens"),
      ),
    },
    {
      value: "clicks",
      label: "Human clicks",
      figure: engaged(
        figures.rates.humanClick,
        "clicked by a person",
        "List the messages clicked by a person:",
        "sent_human_clicked",
        notMeasured("clicks"),
      ),
    },
  ];
  return (
    <fieldset className="chart-choice">
      <legend>Chart</legend>
      {options.map(({ value, label, figure }) => (
        <div key={value} className="chart-choice-option">
          <input
            type="radio"
            id={`${id}-${value}`}
            name={`${id}-chart`}
            value={value}
            checked={chosen === value}
            aria-describedby={`${id}-${value}-figure`}
            onChange={() => onChoose(value)}
          />
          <label htmlFor={`${id}-${value}`}>{label}</label>
          <span id={`${id}-${value}-figure`} className="chart-choice-figure">
            {figure}
          </span>
        </div>
      ))}
    </fieldset>
  );
}

/**
 * The human opens or clicks by interval, over the messages that could record one, with their
 * caveats in words. With none tracked in the period, a line says why in place of the chart: off
 * for the workflow, with Settings to change it, or none tracked.
 */
function EngagementChart({
  kind,
  read,
  interval,
  firstRuns,
  trackedForWorkflow,
  settings,
}: {
  kind: EngagementKind;
  read: DeliveryRead;
  interval: DeliveryInterval;
  firstRuns: readonly FirstRun[];
  trackedForWorkflow: boolean;
  /** The page's address on its Settings tab. */
  settings: string;
}) {
  const { report, period } = read;
  const tracked = kind === "opens" ? report.total.openTracked : report.total.clickTracked;
  if (tracked === 0) {
    return trackedForWorkflow ? (
      <p className="muted">{noneTrackedInPeriod(kind)}</p>
    ) : (
      <p className="muted">
        {notTrackedForWorkflow(kind)} <Link to={settings}>Change it in Settings</Link>
      </p>
    );
  }
  return (
    <>
      <DeliveryChart
        key={`${report.from}:${report.interval}:${kind}`}
        series={kind === "opens" ? OPENS_SERIES : CLICKS_SERIES}
        interval={interval}
        columns={engagementColumns(kind, report.intervals, interval, period.firstDay, firstRuns)}
      />
      <p className="muted">{ENGAGEMENT_COHORT}</p>
    </>
  );
}

/** The messages a figure counts, on Messages, and what a link to them says it opens. */
type MessagesOf = Omit<ComponentProps<typeof FigureLink>, "children" | "count">;

/** A figure, linked to the messages it counts when it has a filter for them. */
function Figure({ label, share, list }: { label: string; share: Share; list?: MessagesOf }) {
  const value = <ShareValue share={share} strong />;
  return (
    <SummaryItem label={label}>
      {list === undefined ? (
        value
      ) : (
        <FigureLink {...list} count={share.count}>
          {value}
        </FigureLink>
      )}
    </SummaryItem>
  );
}

/**
 * A reason in words. A message whose outcome stayed unknown says it may have been sent
 * (ADR 0012), so no one sends it again by hand.
 */
function reasonWords(state: "skipped" | "failed", reason: string): string {
  const words = `${state === "skipped" ? "Skipped" : "Failed"}: ${Object.hasOwn(REASON_WORDS, reason) ? REASON_WORDS[reason] : reason}`;
  return mayHaveBeenSent(state, reason) ? `${words} (may have been sent)` : words;
}

/** The skipped and the failed messages by reason, and how many are neither sent nor ended. */
function NotSent({ figures, scope }: { figures: DeliveryFigures; scope: FigureScope }) {
  const headingId = useId();
  const rows = [
    ...Object.entries(figures.skipped).map(([reason, n]) => ["skipped", reason, n] as const),
    ...Object.entries(figures.failed).map(([reason, n]) => ["failed", reason, n] as const),
  ];
  const ended = rows.reduce((sum, [, , n]) => sum + n, 0);
  // A lower bound: a failed message the provider reported sending late is in both sets, and the
  // line is left out when the count comes to 0.
  const inProgress = Math.max(0, figures.messages - figures.sent - ended);
  return (
    <section className="stack-tight delivery-reasons" aria-labelledby={headingId}>
      <h3 id={headingId}>Messages skipped or failed, by reason</h3>
      {rows.length === 0 ? (
        <p className="muted">No message was skipped or failed.</p>
      ) : (
        <Table
          caption="Messages skipped or failed, by reason"
          columns={["Reason", "Messages"]}
          rowKeys={rows.map(([state, reason]) => `${state}:${reason}`)}
          rows={rows.map(([state, reason, n]) => [
            // The server's code, so a reason this build does not know is linked as well.
            <FigureLink
              scope={scope}
              what="List the messages:"
              filters={{ state, reason: reason as MessageFilters["reason"] }}
              count={n}
            >
              {reasonWords(state, reason)}
            </FigureLink>,
            <span className="numeric">{formatCount(n)}</span>,
          ])}
          empty={null}
        />
      )}
      {inProgress === 0 ? null : (
        <p className="muted">
          {`At least ${formatCount(inProgress)} ${inProgress === 1 ? "message is" : "messages are"} still in progress: queued, waiting, being sent, with an outcome not known yet, or with no Send event yet.`}
        </p>
      )}
    </section>
  );
}
