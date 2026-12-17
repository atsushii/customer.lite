// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { LinkedFigure } from "../../ui/LinkedFigure";
import { messagesPath, type MessageFilters } from "./message-list-link";

/**
 * A figure linked to the messages it counts, on Messages. `what` comes first in the link's name,
 * for a screen reader, and says what the link opens: "List the bounced messages:".
 */
function MessagesLink({
  filters,
  timeZone,
  what,
  children,
}: {
  filters: MessageFilters;
  /** The zone the figure's days were counted in, so Messages says the same days. */
  timeZone: string;
  what: string;
  children: ReactNode;
}) {
  return (
    <LinkedFigure to={messagesPath(filters, timeZone)} what={what}>
      {children}
    </LinkedFigure>
  );
}

/**
 * What a figure counts: a workflow's messages of a period, or with `workflowId` null the
 * project's, with the zone its days were counted in.
 */
export interface FigureScope {
  workflowId: string | null;
  period: { from: number; to: number };
  timeZone: string;
}

/**
 * A figure of a period, a workflow's or the project's, linked to the messages it counts unless it
 * counts none (DESIGN.md, "From a figure to its messages"): `filters` say which of the scope's
 * messages, and the link adds the workflow, if any, and the period's from and to, as metrics.get
 * was asked for them.
 */
export function FigureLink({
  scope,
  filters,
  count,
  what,
  children,
}: {
  scope: FigureScope;
  filters: Omit<MessageFilters, "workflowId" | "from" | "to">;
  /** How many messages the figure counts: a figure of none opens no empty list. */
  count: number;
  what: string;
  children: ReactNode;
}) {
  if (count === 0) return children;
  const { workflowId, period, timeZone } = scope;
  return (
    <MessagesLink
      what={what}
      filters={{
        ...filters,
        ...(workflowId === null ? {} : { workflowId }),
        from: period.from,
        to: period.to,
      }}
      timeZone={timeZone}
    >
      {children}
    </MessagesLink>
  );
}
