// SPDX-License-Identifier: AGPL-3.0-only
import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import { HIGH_BOUNCE_MIN_SENT, HIGH_BOUNCE_PERCENT, isHighBounce } from "../metrics/bounce";
import { intervalColumns, NOTHING_TO_CHART } from "../metrics/chart-columns";
import { DELIVERY_SERIES, DeliveryChart } from "../metrics/DeliveryChart";
import {
  LAST_THIRTY_DAYS_WORDS,
  lastThirtyDaysDeliveryLink,
  type LastThirtyDaysRead,
} from "../metrics/last-thirty-days";
import { WhatSentAndDeliveredCount } from "../metrics/WhatSentAndDeliveredCount";
import { cohortLine, formatPeriod } from "../metrics/period";
import { sentOfCreated, shareOf, type Share } from "../metrics/share";
import { ShareValue } from "../metrics/ShareValue";
import type { Metrics, MetricsGroup } from "../project/project-client";
import { useProjectRead, type ProjectReadHandle } from "../project/project-read";
import { readRefusal } from "../project/refusals";
import { figuresRefusal } from "../metrics/refusal";
import { Button } from "../ui/Button";
import { formatCount } from "../ui/format";
import { SummaryItem } from "../ui/layout";
import { Status } from "../ui/Status";
import {
  CONVERSIONS_NOT_RECORDED,
  HUMAN_CLICKS_ARE_ESTIMATES,
  OPENS_ARE_ESTIMATES,
} from "../tracking/hints";
import { Table } from "../ui/Table";
import { AuthorId, AuthorText } from "../workflows";
import { workflowDeliveryPath } from "./workflows/paths";
import { FigureLink } from "./messages/MessagesLink";

/**
 * The names of the project's workflows by ID, as Needs attention read them: "loading" until then,
 * and null when they cannot be read. That read lists at most 100 workflows, so a workflow
 * beyond them is named by its ID.
 */
export type WorkflowNames = ReadonlyMap<string, string> | "loading" | null;

/**
 * The Overview's Sending section: the last 30 days by workflow, then the project's four totals of
 * all time. Each is read on its own from `metrics.get`, so neither waits for the other and Needs
 * attention waits for neither. A failure is a polite status with its own Try again, not an alert:
 * when the project cannot be read at all, Needs attention's alert already says so.
 */
export function OverviewSending({
  names,
  lastThirtyDays,
}: {
  names: WorkflowNames;
  lastThirtyDays: ProjectReadHandle<LastThirtyDaysRead>;
}) {
  return (
    <>
      <LastThirtyDays names={names} read={lastThirtyDays} />
      <AllTime />
    </>
  );
}

/** The bounce mark's rate in the viewer's number format. */
const PERCENT = new Intl.NumberFormat(undefined, { style: "percent" });

const LOWER_WORDS = LAST_THIRTY_DAYS_WORDS.toLowerCase();

/** The row key of the messages no workflow created, which no workflow ID can be. */
const NOT_FROM_A_WORKFLOW = "";

/** The last 30 days by workflow and by day: the Overview's one read, which its cards share. */
function LastThirtyDays({
  names,
  read: { state, reload },
}: {
  names: WorkflowNames;
  read: ProjectReadHandle<LastThirtyDaysRead>;
}) {
  const headingId = useId();
  const loading = (
    <p className="muted" role="status">
      {`Loading the ${LOWER_WORDS}…`}
    </p>
  );
  let body: ReactNode;
  switch (state.status) {
    case "error":
      body = (
        <div className="stack-tight">
          <p className="muted" role="status">
            {`Could not read the ${LOWER_WORDS}. ${figuresRefusal(state.code, "This browser's time zone may be one the server does not know.")}`}
          </p>
          <div>
            <Button onClick={reload}>Try again</Button>
          </div>
        </div>
      );
      break;
    case "no-project":
      return null;
    case "ready":
      // The names come with the figures, so a row is never named by its ID and then renamed.
      body = names === "loading" ? loading : <ByWorkflow read={state.data} names={names} />;
      break;
    case "loading":
      body = loading;
  }
  return (
    <section className="stack-tight" aria-labelledby={headingId}>
      <h3 id={headingId}>{LAST_THIRTY_DAYS_WORDS}</h3>
      {body}
    </section>
  );
}

/**
 * A workflow as the Workflows table names it, linking to its Delivery section; by its ID alone
 * without a name. Where the table is narrower than its columns and scrolls, "High" is also beside the name.
 */
function WorkflowName({
  id,
  name,
  link,
  high,
}: {
  id: string;
  name: string | undefined;
  link: string;
  high: boolean;
}) {
  return (
    <span className="workflow-cell">
      <Link className="workflow-name" to={link}>
        {name === undefined ? (
          <AuthorId>{id}</AuthorId>
        ) : (
          <AuthorText among="author-values">{name}</AuthorText>
        )}
      </Link>
      {name === undefined ? null : <AuthorId>{id}</AuthorId>}
      {high ? (
        // A copy for the eye: the Bounced cell says it to a screen reader.
        <span className="overview-high-narrow" aria-hidden="true">
          <Status tone="danger">High</Status>
        </span>
      ) : null}
    </span>
  );
}

/**
 * A group's sending cells: of sent, or "None sent" when it sent nothing. A workflow's bounced and
 * complained figures link to those messages of the period, unless there are none; messages of no
 * workflow have no filter of messages.list to select them.
 */
function sendingCells(
  group: MetricsGroup,
  read: LastThirtyDaysRead,
  name: string | undefined,
): ReactNode[] {
  if (group.sent === 0)
    return [
      <ShareValue share={sentOfCreated(group)} />,
      ...[0, 1, 2].map(() => <span className="muted">None sent</span>),
    ];
  const { workflowId } = group;
  const linked = (what: "sent" | "delivered" | "bounced" | "complained", share: Share) => {
    const value = <ShareValue share={share} />;
    if (workflowId === null) return value;
    return (
      <FigureLink
        scope={{ workflowId, period: read.period, timeZone: read.timeZone }}
        what={`List the ${what} messages of ${name ?? workflowId}:`}
        filters={{ engagement: what === "sent" ? "sent" : `sent_${what}` }}
        count={share.count}
      >
        {value}
      </FigureLink>
    );
  };
  return [
    linked("sent", sentOfCreated(group)),
    linked("delivered", group.rates.delivery),
    <span className="overview-bounced">
      {linked("bounced", group.rates.bounce)}
      {isHighBounce(group.rates.bounce) ? <Status tone="danger">High</Status> : null}
    </span>,
    linked("complained", group.rates.complaint),
  ];
}

function ByWorkflow({
  read,
  names,
}: {
  read: LastThirtyDaysRead;
  names: ReadonlyMap<string, string> | null;
}) {
  const { period, timeZone, report } = read;
  const { total } = report;
  if (total.messages === 0) {
    return (
      <p className="muted">{`No messages were created from ${formatPeriod(period.firstDay, period.lastDay)}.`}</p>
    );
  }
  // The most sent first: those are the workflows whose figures say the most.
  const groups = [...report.groups].sort((a, b) => b.sent - a.sent);
  // A link to a workflow opens its Delivery section on the same days.
  const link = lastThirtyDaysDeliveryLink(timeZone);
  return (
    <>
      <p className="muted">{cohortLine(period, "day", timeZone)}</p>
      <p className="overview-delivery-totals">
        <FigureLink
          scope={{ workflowId: null, period, timeZone }}
          filters={{ engagement: "sent" }}
          count={total.sent}
          what="List the sent messages:"
        >{`${formatCount(total.sent)} sent ${shareOf(sentOfCreated(total))}.`}</FigureLink>
        {total.sent === 0 ? null : (
          // The count of the rate, which is of the sent messages, as its percentage is.
          <>
            {" "}
            <FigureLink
              scope={{ workflowId: null, period, timeZone }}
              filters={{ engagement: "sent_delivered" }}
              count={total.rates.delivery.count}
              what="List the delivered messages:"
            >{`${formatCount(total.rates.delivery.count)} delivered ${shareOf(total.rates.delivery)}.`}</FigureLink>
          </>
        )}
      </p>
      {total.sent === 0 ? (
        <p className="muted">{NOTHING_TO_CHART}</p>
      ) : (
        <DeliveryChart
          series={DELIVERY_SERIES}
          interval="day"
          columns={intervalColumns(read.report.intervals, "day", read.period.firstDay)}
        />
      )}
      <div className="overview-workflows">
        {/* Seen, so the table is not taken for the chart's; its caption names it to a screen reader. */}
        <p className="chart-title" aria-hidden="true">
          By workflow
        </p>
        <Table
          caption={`Messages sent in the ${LOWER_WORDS}, by workflow`}
          columns={["Workflow", "Sent", "Delivered", "Bounced", "Complained"]}
          rowKeys={groups.map((group) => group.workflowId ?? NOT_FROM_A_WORKFLOW)}
          rows={groups.map((group) => [
            group.workflowId === null ? (
              <span className="muted">Not from a workflow</span>
            ) : (
              <WorkflowName
                id={group.workflowId}
                name={names?.get(group.workflowId)}
                link={workflowDeliveryPath(group.workflowId, link)}
                high={isHighBounce(group.rates.bounce)}
              />
            ),

            ...sendingCells(
              group,
              read,
              group.workflowId === null ? undefined : names?.get(group.workflowId),
            ),
          ])}
          empty={null}
        />
      </div>
      <p className="muted">
        {`"High" marks a bounce share of ${PERCENT.format(HIGH_BOUNCE_PERCENT / 100)} or more once at least ${HIGH_BOUNCE_MIN_SENT} were sent. It is a hint and pauses nothing.`}
      </p>
      <Engagement read={read} />
      <WhatSentAndDeliveredCount />
      {groups.some((group) => group.workflowId === null) ? (
        <p className="muted">
          Messages without a recorded workflow are counted together. The message list cannot filter
          this group.
        </p>
      ) : null}
    </>
  );
}

/**
 * The project's human opens and clicks of the last 30 days, each over the sent messages that
 * could record one, and linked to those messages on Messages. With no such message the figure
 * says so, not 0 or 0%. The opens always say they are estimates: metrics.get always gives the
 * opens_unreliable caveat, so the sentence is not made to depend on reading it.
 */
function Engagement({ read }: { read: LastThirtyDaysRead }) {
  const { total } = read.report;
  const scope = { workflowId: null, period: read.period, timeZone: read.timeZone };
  const figure = (
    share: Share,
    engagement: "sent_human_opened" | "sent_human_clicked",
    what: string,
    none: string,
  ) =>
    share.outOf === 0 ? (
      <span className="muted">{none}</span>
    ) : (
      <FigureLink scope={scope} filters={{ engagement }} count={share.count} what={what}>
        <ShareValue share={share} strong />
      </FigureLink>
    );
  return (
    <>
      <ul className="summary-list delivery-figures" aria-label="Opens and clicks">
        <SummaryItem label="Human opens">
          {figure(
            total.rates.humanOpen,
            "sent_human_opened",
            "List the messages opened by a person:",
            `No message sent in the ${LOWER_WORDS} had open tracking.`,
          )}
        </SummaryItem>
        <SummaryItem label="Human clicks">
          {figure(
            total.rates.humanClick,
            "sent_human_clicked",
            "List the messages clicked by a person:",
            `No message sent in the ${LOWER_WORDS} had a tracked link.`,
          )}
        </SummaryItem>
      </ul>
      <p className="muted">{`${OPENS_ARE_ESTIMATES} ${HUMAN_CLICKS_ARE_ESTIMATES} ${CONVERSIONS_NOT_RECORDED}`}</p>
    </>
  );
}

function AllTime() {
  const headingId = useId();
  const { state, reload } = useProjectRead("metrics", (client, projectId) =>
    client.getMetrics(projectId),
  );
  let body;
  switch (state.status) {
    case "loading":
      body = (
        <p className="muted" role="status">
          Loading the sending totals…
        </p>
      );
      break;
    case "error":
      body = (
        <div className="stack-tight">
          <p className="muted" role="status">
            {`Could not read the sending totals. ${readRefusal(state.code)}`}
          </p>
          <div>
            <Button onClick={reload}>Try again</Button>
          </div>
        </div>
      );
      break;
    case "no-project":
      return <p className="muted">No project yet, so nothing has been sent.</p>;
    case "ready":
      body = <Totals metrics={state.data} />;
  }
  return (
    <section className="stack-tight overview-all-time" aria-labelledby={headingId}>
      <h3 id={headingId}>All time</h3>
      {body}
    </section>
  );
}

function Totals({ metrics }: { metrics: Metrics }) {
  return (
    <div className="stack-tight">
      <p className="muted">Since the project was created.</p>
      <ul className="summary-list" aria-label="Sending totals">
        <SummaryItem label="Billable emails">
          <span className="numeric">{formatCount(metrics.billableEmails)}</span>
        </SummaryItem>
        <SummaryItem label="Delivered">
          <span className="numeric">{formatCount(metrics.delivered)}</span>
        </SummaryItem>
        <SummaryItem label="Bounced">
          <span className="numeric">{formatCount(metrics.bounced)}</span>
        </SummaryItem>
        <SummaryItem label="Complaints">
          <span className="numeric">{formatCount(metrics.complained)}</span>
        </SummaryItem>
      </ul>
      <p className="muted">
        Billable emails are those the provider reported sending within 72 hours of the attempt, less
        any it refused or dropped for a suppression list. Delivered, Bounced and Complaints each
        count the messages the provider reported delivered, bounced or complained about, once each:
        a message delivered and then complained about counts in both. Each can be more or less than
        the billable emails: a message dropped for a suppression list is not billable, but counts as
        bounced.
      </p>
    </div>
  );
}
