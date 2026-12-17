// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { isHighBounce } from "../../metrics/bounce";
import {
  LAST_THIRTY_DAYS_WORDS,
  lastThirtyDaysDeliveryLink,
  useLastThirtyDays,
  type LastThirtyDaysRead,
} from "../../metrics/last-thirty-days";
import { formatPeriod } from "../../metrics/period";
import { figuresRefusal } from "../../metrics/refusal";
import { sentOfCreated, type Share } from "../../metrics/share";
import { ShareValue } from "../../metrics/ShareValue";
import { Button } from "../../ui/Button";
import { LinkedFigure } from "../../ui/LinkedFigure";
import {
  HUMAN_CLICKS_ARE_ESTIMATES,
  noneCouldRecord,
  OPENS_ARE_ESTIMATES,
  type EngagementKind,
} from "../../tracking/hints";
import { Status } from "../../ui/Status";
import { withChart, workflowDeliveryPath } from "./paths";

const LOWER_WORDS = LAST_THIRTY_DAYS_WORDS.toLowerCase();

/**
 * A workflow's key figures of the last 30 days, an item of its Overview tab's "At a glance" list
 * (DESIGN.md, "Workflows and Workflow"): sent of created, then delivered and bounced of sent, each
 * linking to the page's Delivery section on the same days, then the human opens and clicks,
 * linking to their series, and those days and their zone in words. Read on its own. A
 * failure is a quiet line with its reason and Try again, not an alert: the figures are a summary,
 * and Delivery has its own.
 */
export function LastThirtyDaysFigures({ workflowId }: { workflowId: string }) {
  const { state, reload } = useLastThirtyDays({ workflowId });
  let value: ReactNode;
  switch (state.status) {
    case "no-project":
      return null;
    case "loading":
      value = <span className="muted">Loading…</span>;
      break;
    case "error":
      value = (
        <span className="summary-value">
          <span className="muted">
            {`Could not read the ${LOWER_WORDS}. ${figuresRefusal(state.code, "This browser's time zone may be one the server does not know.")}`}
          </span>
          <Button size="small" onClick={reload}>
            Try again
          </Button>
        </span>
      );
      break;
    case "ready":
      value = <Figures workflowId={workflowId} read={state.data} />;
  }
  // Its own item, not SummaryItem: the figures are a list, which a summary value cannot hold.
  return (
    <li className="summary-last-days">
      <span className="summary-label">{LAST_THIRTY_DAYS_WORDS}</span>
      {value}
    </li>
  );
}

function Figures({ workflowId, read }: { workflowId: string; read: LastThirtyDaysRead }) {
  const { period, timeZone, report } = read;
  const { total } = report;
  if (total.messages === 0) {
    return <span className="muted">{`None sent in the ${LOWER_WORDS}`}</span>;
  }
  const link = lastThirtyDaysDeliveryLink(timeZone);
  const to = workflowDeliveryPath(workflowId, link);
  const figure = (share: Share, words: string) => (
    <LinkedFigure to={to} what="Delivery:">
      <ShareValue share={share} words={words} />
    </LinkedFigure>
  );
  // A human open or click figure opens its series of the chart on Metrics; with no message that
  // could record one, a sentence says so, never 0%.
  const engaged = (share: Share, words: string, chart: EngagementKind, none: string) => {
    if (share.outOf === 0) return <span className="muted">{none}</span>;
    return (
      <LinkedFigure to={workflowDeliveryPath(workflowId, withChart(link, chart))} what="Metrics:">
        <ShareValue share={share} words={words} />
      </LinkedFigure>
    );
  };
  return (
    <>
      {/* A list by its role too: WebKit takes that of a list with no markers away. */}
      <ul className="summary-figures" role="list">
        <li>{figure(sentOfCreated(total), "sent")}</li>
        {total.sent === 0 ? null : (
          <>
            <li>{figure(total.rates.delivery, "delivered")}</li>
            <li>
              {figure(total.rates.bounce, "bounced")}
              {/* The Overview's mark, by the same rule: a hint, which pauses nothing. */}
              {isHighBounce(total.rates.bounce) ? (
                <>
                  {" "}
                  <Status tone="danger">High</Status>
                </>
              ) : null}
            </li>
            <li>
              {engaged(
                total.rates.humanOpen,
                "opened by a person",
                "opens",
                noneCouldRecord("opens"),
              )}
            </li>
            <li>
              {engaged(
                total.rates.humanClick,
                "clicked by a person",
                "clicks",
                noneCouldRecord("clicks"),
              )}
            </li>
          </>
        )}
      </ul>
      <span className="muted">{`${formatPeriod(period.firstDay, period.lastDay)} · days in ${timeZone}`}</span>
      {total.openTracked === 0 && total.clickTracked === 0 ? null : (
        <span className="muted">{`${OPENS_ARE_ESTIMATES} ${HUMAN_CLICKS_ARE_ESTIMATES}`}</span>
      )}
    </>
  );
}
