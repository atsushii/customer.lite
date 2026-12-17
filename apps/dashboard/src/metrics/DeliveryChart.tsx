// SPDX-License-Identifier: AGPL-3.0-only
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { formatCount } from "../ui/format";
import { Table } from "../ui/Table";
import type { DeliveryInterval } from "./period";

/** The delivery outcomes a report counts, the keys of DELIVERY_SERIES' segments. */
export type DeliveryOutcome = "delivered_ok" | "pending" | "problem";

// The one chart type the dashboard draws (DESIGN.md, "Figures and the chart"): stacked columns
// of message counts, one column for each interval, its segments the parts of the messages it
// counts, from the baseline. Its series says what a column counts and what its segments are, such
// as the sent messages by delivery outcome (DELIVERY_SERIES). It is HTML and CSS: a list of
// columns whose segments' heights are custom properties, so nothing is measured. Its words carry
// everything its colours do: each column's text, the line under the chart, and the same figures
// as a table.

/**
 * A part of a column: the key of its count in a column, its fill, its name in the legend and the
 * table, and its words in a column's text.
 */
export interface ChartSegment<Key extends string = string> {
  key: Key;
  className: string;
  name: string;
  words: string;
}

/**
 * What the columns count, and the segments that make each up, in order from the baseline. A
 * message is in exactly one segment, so a column's total is the sum of its segments.
 */
export interface ChartSeries<Key extends string = string> {
  /** The chart's title for an interval: "Messages sent each day, by delivery result". */
  title: (interval: DeliveryInterval) => string;
  /** The table's caption for an interval: "Messages sent each day". */
  caption: (interval: DeliveryInterval) => string;
  /** A column's whole, in the table's header ("Sent") and in a column's text ("sent"). */
  total: { name: string; words: string };
  segments: readonly ChartSegment<Key>[];
}

/** The sent messages, by their one delivery outcome. */
export const DELIVERY_SERIES: ChartSeries<DeliveryOutcome> = {
  title: (interval) => `Messages sent each ${interval}, by delivery result`,
  caption: (interval) => `Messages sent each ${interval}`,
  total: { name: "Sent", words: "sent" },
  segments: [
    {
      key: "delivered_ok",
      className: "chart-delivered",
      name: "Delivered, no problem",
      words: "delivered, no problem",
    },
    {
      key: "pending",
      className: "chart-no-result",
      name: "No delivery result",
      words: "with no delivery result",
    },
    {
      key: "problem",
      className: "chart-problem",
      name: "Bounced, complained or rejected",
      words: "bounced, complained or rejected",
    },
  ],
};

/** The two parts of an engagement series' column: engaged by a person, and not. */
export type Engaged = "engaged" | "not_engaged";

/** The sent messages with open tracking, by whether a person opened them (an estimate). */
export const OPENS_SERIES: ChartSeries<Engaged> = {
  title: (interval) => `Messages sent with open tracking each ${interval}, by human open`,
  caption: (interval) => `Messages sent with open tracking each ${interval}`,
  total: { name: "With open tracking", words: "sent with open tracking" },
  segments: [
    {
      key: "engaged",
      className: "chart-engaged",
      name: "Opened by a person",
      words: "opened by a person",
    },
    {
      key: "not_engaged",
      className: "chart-no-result",
      name: "No human open recorded",
      words: "with no human open recorded",
    },
  ],
};

/** The sent messages with tracked links, by whether a person clicked one (an estimate). */
export const CLICKS_SERIES: ChartSeries<Engaged> = {
  title: (interval) => `Messages sent with tracked links each ${interval}, by human click`,
  caption: (interval) => `Messages sent with tracked links each ${interval}`,
  total: { name: "With tracked links", words: "sent with tracked links" },
  segments: [
    {
      key: "engaged",
      className: "chart-engaged",
      name: "Clicked by a person",
      words: "clicked by a person",
    },
    {
      key: "not_engaged",
      className: "chart-no-result",
      name: "No human click recorded",
      words: "with no human click recorded",
    },
  ],
};

/** One interval's column: what it is called, and its count in each segment of its series. */
export interface ChartColumn<Key extends string = string> {
  key: string;
  /** The interval in words, such as "Nov 22" or "Nov 22, so far". */
  label: string;
  /** The interval's first day in short, for the axis: "Nov 22". */
  shortLabel: string;
  /** Its count in each of the series' segments, by the segment's key. */
  counts: Readonly<Record<Key, number>>;
  /** The versions that first ran in the interval, such as "v3", marked before its column. */
  firstRan?: readonly string[] | undefined;
}

/** A column's count in a segment. A column without it is a mistake, not a zero. */
function countOf<Key extends string>(column: ChartColumn<Key>, segment: ChartSegment<Key>): number {
  const count = column.counts[segment.key] as number | undefined;
  if (count === undefined) throw new Error(`A chart column has no count for "${segment.key}".`);
  return count;
}

const totalOf = <Key extends string>(series: ChartSeries<Key>, column: ChartColumn<Key>) =>
  series.segments.reduce((sum, segment) => sum + countOf(column, segment), 0);

/** A column's figures in words: "Nov 22: 9 sent: 6 delivered, no problem; …". */
function columnWords<Key extends string>(
  series: ChartSeries<Key>,
  column: ChartColumn<Key>,
): string {
  const total = totalOf(series, column);
  const head = `${column.label}: ${formatCount(total)} ${series.total.words}`;
  if (total === 0) return head;
  const parts = series.segments.map((s) => `${formatCount(countOf(column, s))} ${s.words}`);
  return `${head}: ${parts.join("; ")}`;
}

/** The words over a marked column, and on which side of its rule they stand. */
export interface MarkLabel {
  words: string;
  /** "start" from the rule rightwards; "end", in the last third, leftwards to the rule. */
  align: "start" | "end";
}

/**
 * The labels over the marked columns. A label is about 70px wide and a day's column at 390px about
 * 8px, so marks nearer than half the chart share one label, at the later rule: "v2, v3
 * first run". Every marked column keeps its rule, and its own words in its text and the table.
 */
export function markLabels(columns: readonly ChartColumn[]): (MarkLabel | undefined)[] {
  const labels: (MarkLabel | undefined)[] = columns.map(() => undefined);
  const near = Math.max(1, Math.ceil(columns.length / 2));
  let last: { index: number; versions: string[] } | null = null;
  columns.forEach((column, index) => {
    const versions = column.firstRan ?? [];
    if (versions.length === 0) return;
    const together = last !== null && index - last.index < near;
    if (together) labels[last!.index] = undefined;
    last = { index, versions: together ? [...last!.versions, ...versions] : [...versions] };
    labels[index] = {
      words: `${last.versions.join(", ")} first run`,
      align: index >= (columns.length * 2) / 3 ? "end" : "start",
    };
  });
  return labels;
}

/**
 * A round top for the axis: the step between its marks is 1, 2 or 5 times a power of ten, so
 * that at most four steps reach the tallest column.
 */
export function axisScale(tallest: number): { top: number; step: number } {
  if (tallest <= 0) return { top: 1, step: 1 };
  const rough = tallest / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, ([1, 2, 5, 10].find((m) => m * power >= rough) ?? 10) * power);
  return { top: Math.ceil(tallest / step) * step, step };
}

export function DeliveryChart<Key extends string>({
  series,
  interval,
  columns,
}: {
  /** What the columns count and their segments, such as DELIVERY_SERIES. */
  series: ChartSeries<Key>;
  /** What a column is: a day or a week. */
  interval: DeliveryInterval;
  columns: readonly ChartColumn<Key>[];
}) {
  const titleId = useId();
  const [active, setActive] = useState(0);
  const [shown, setShown] = useState<number | null>(null);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  const focused = useRef<number | null>(null);
  // About five dates under the axis, whatever the number of columns.
  const labelEvery = Math.ceil(columns.length / 5);
  const totals = columns.map((column) => totalOf(series, column));
  const { top, step } = axisScale(Math.max(0, ...totals));
  const marks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const current = Math.min(active, columns.length - 1);
  const labels = markLabels(columns);
  const title = series.title(interval);

  function moveTo(index: number) {
    setActive(index);
    items.current[index]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLOListElement>) {
    const last = columns.length - 1;
    const next =
      event.key === "ArrowRight"
        ? Math.min(current + 1, last)
        : event.key === "ArrowLeft"
          ? Math.max(current - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    moveTo(next);
  }

  return (
    <div className="delivery-chart">
      <p className="chart-title" id={titleId}>
        {title}
      </p>
      <ul className="chart-legend" aria-hidden="true">
        {series.segments.map((segment) => (
          <li key={segment.key}>
            <span className={`chart-key ${segment.className}`} />
            {segment.name}
          </li>
        ))}
        {columns.some((column) => column.firstRan !== undefined) ? (
          <li>
            <span className="chart-key chart-key-mark" />A version first ran
          </li>
        ) : null}
      </ul>
      <div className="chart-frame">
        <ol className="chart-axis" aria-hidden="true">
          {marks.map((mark) => (
            <li key={mark} style={{ "--at": mark / top } as CSSProperties}>
              {formatCount(mark)}
            </li>
          ))}
        </ol>
        <div className="chart-plot">
          {marks.slice(1).map((mark) => (
            <span
              key={mark}
              className="chart-gridline"
              style={{ "--at": mark / top } as CSSProperties}
            />
          ))}
          <ol
            className="chart-columns"
            aria-labelledby={titleId}
            onKeyDown={onKeyDown}
            // Back to the column with the focus, if any, when the pointer leaves.
            onPointerLeave={() => setShown(focused.current)}
          >
            {columns.map((column, index) => (
              <li
                key={column.key}
                ref={(element) => {
                  items.current[index] = element;
                }}
                tabIndex={index === current ? 0 : -1}
                data-mark={column.firstRan === undefined ? undefined : ""}
                data-mark-align={labels[index]?.align}
                onFocus={() => {
                  focused.current = index;
                  setActive(index);
                  setShown(index);
                }}
                onBlur={() => {
                  focused.current = null;
                }}
                onPointerEnter={() => setShown(index)}
                onClick={() => setShown(index)}
              >
                {series.segments.map((segment) => {
                  const count = countOf(column, segment);
                  return count === 0 ? null : (
                    <span
                      key={segment.key}
                      aria-hidden="true"
                      className={`chart-segment ${segment.className}`}
                      style={{ "--share": count / top } as CSSProperties}
                    />
                  );
                })}
                {labels[index] === undefined ? null : (
                  <span className="chart-mark" aria-hidden="true">
                    {labels[index].words}
                  </span>
                )}
                <span className="visually-hidden">{columnWords(series, column)}</span>
              </li>
            ))}
          </ol>
        </div>
        <ol className="chart-x" aria-hidden="true">
          {columns.map((column, index) => (
            <li key={column.key}>{index % labelEvery === 0 ? column.shortLabel : ""}</li>
          ))}
        </ol>
        {/* Not a live region: a column moved to is read as it takes the focus. */}
        <p className="chart-readout">
          {shown === null || columns[shown] === undefined ? (
            <span className="muted">{`Point at a ${interval}, or move to it with the arrow keys, to read its figures.`}</span>
          ) : (
            columnWords(series, columns[shown])
          )}
        </p>
      </div>
      <details className="chart-table">
        <summary>The same figures as a table</summary>
        <Table
          caption={series.caption(interval)}
          columns={[
            interval === "day" ? "Day" : "Week",
            series.total.name,
            ...series.segments.map((s) => s.name),
          ]}
          rowKeys={columns.map((c) => c.key)}
          rows={columns.map((column, index) => [
            column.label,
            <span className="numeric">{formatCount(totals[index]!)}</span>,
            ...series.segments.map((s) => (
              <span className="numeric">{formatCount(countOf(column, s))}</span>
            )),
          ])}
          empty={null}
        />
      </details>
    </div>
  );
}
