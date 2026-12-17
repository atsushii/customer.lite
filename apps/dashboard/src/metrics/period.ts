// SPDX-License-Identifier: AGPL-3.0-only
import type { MetricsQuery } from "../project/project-client";
import { isoDate, localDay, startOfLocalDay, timeZone } from "./time-zone";

// The period of a Delivery section (DESIGN.md, "Figures and the chart"): a preset of the last 7,
// 30 or 90 days, counted by day or by week in a time zone, as the link names it. The days are the
// zone's calendar days, counted as metrics.get counts them (./time-zone.ts).

export const PERIOD_PRESETS = {
  "7d": { days: 7, words: "Last 7 days" },
  "30d": { days: 30, words: "Last 30 days" },
  "90d": { days: 90, words: "Last 90 days" },
} as const;
export type PeriodPreset = keyof typeof PERIOD_PRESETS;
/** What a column of the chart is: metrics.get's intervals but `none`. */
export type DeliveryInterval = Exclude<NonNullable<MetricsQuery["interval"]>, "none">;

/** A chart has at most this many columns, so a longer period is shown by week. */
export const MAX_DAY_COLUMNS = 31;

/** Why Day is not offered, beside it and when a link asked for it. */
export const DAYS_AT_MOST = `${MAX_DAY_COLUMNS} days at most`;

/** The parameters of the page's link that a Delivery section owns. */
const LINK_KEYS = { preset: "period", interval: "interval", timeZone: "tz" } as const;

/** What a Delivery link names: the preset, the interval and the time zone. */
export interface DeliveryLink {
  preset: PeriodPreset;
  interval: DeliveryInterval;
  timeZone: string;
}

const DEFAULT_PRESET: PeriodPreset = "30d";

/** Whether the preset's days fit in a chart by day. */
export function fitsByDay(preset: PeriodPreset): boolean {
  return PERIOD_PRESETS[preset].days <= MAX_DAY_COLUMNS;
}

/** `link` as it can be shown: a period too long for days is shown by week. */
export function normalizeDeliveryLink(link: DeliveryLink): DeliveryLink {
  return link.interval === "day" && !fitsByDay(link.preset) ? { ...link, interval: "week" } : link;
}

/**
 * The link's preset, interval and zone, with what the page says about what it changed: a period
 * too long for days is shown by week, and a zone this browser does not know is replaced by the
 * browser's own. A value it does not know is read as the default.
 */
export function readDeliveryLink(
  params: URLSearchParams,
  browserZone: string,
): { link: DeliveryLink; notes: string[] } {
  const notes: string[] = [];
  const period = params.get(LINK_KEYS.preset);
  const preset =
    period !== null && Object.hasOwn(PERIOD_PRESETS, period)
      ? (period as PeriodPreset)
      : DEFAULT_PRESET;
  const askedInterval = params.get(LINK_KEYS.interval);
  const askedZone = params.get(LINK_KEYS.timeZone);
  let zone = browserZone;
  if (askedZone !== null) {
    // The link's text is not repeated: a link could put any words on the page.
    if (timeZone(askedZone) !== null) zone = askedZone;
    else
      notes.push(`The link's time zone is not one this browser knows: days are in ${browserZone}.`);
  }
  const link = normalizeDeliveryLink({
    preset,
    interval: askedInterval === "week" ? "week" : "day",
    timeZone: zone,
  });
  if (askedInterval === "day" && link.interval === "week")
    notes.push(`Shown by week: a chart shows ${DAYS_AT_MOST}.`);
  return { link, notes };
}

/** `params` with the three keys of `link` set; every other parameter is kept. */
export function writeDeliveryLink(
  link: DeliveryLink,
  params = new URLSearchParams(),
): URLSearchParams {
  const next = new URLSearchParams(params);
  next.set(LINK_KEYS.preset, link.preset);
  next.set(LINK_KEYS.interval, link.interval);
  next.set(LINK_KEYS.timeZone, link.timeZone);
  return next;
}

/** The browser's time zone, or UTC when the browser names none the page can count days in. */
export function browserTimeZone(): string {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof zone === "string" && timeZone(zone) !== null ? zone : "UTC";
}

/**
 * The zones to choose from: those this browser lists, UTC (metrics.get's default, which browsers
 * leave out of the list), and `include`, sorted. A browser that cannot list its zones offers those.
 */
export function timeZoneNames(include: readonly string[]): string[] {
  const listed =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...listed, "UTC", ...include])].sort();
}

/** A preset's instants as of `now`: from the start of its first day to the start of tomorrow. */
export interface DeliveryPeriod {
  from: number;
  to: number;
  /** The first and the last local date, such as `2026-11-22`. */
  firstDay: string;
  lastDay: string;
}

/** The period `preset` names in `zoneName` at `now`; the zone must be one `timeZone` knows. */
export function deliveryPeriod(
  preset: PeriodPreset,
  zoneName: string,
  now: number,
): DeliveryPeriod {
  const zone = timeZone(zoneName);
  if (zone === null) throw new Error(`deliveryPeriod: unknown time zone ${zoneName}`);
  const today = localDay(now, zone);
  const first = today - PERIOD_PRESETS[preset].days + 1;
  return {
    from: startOfLocalDay(first, zone),
    to: startOfLocalDay(today + 1, zone),
    firstDay: isoDate(first),
    lastDay: isoDate(today),
  };
}

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const DAY_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** A local date, such as `2026-11-22`, in the viewer's words: "Nov 22". */
export function formatDay(date: string): string {
  return DAY_FORMAT.format(Date.parse(date));
}

/** The local date of an instant in a zone `timeZone` knows, such as `2026-11-22`. */
export function dayIn(at: number, zoneName: string): string {
  const zone = timeZone(zoneName);
  if (zone === null) throw new Error(`dayIn: unknown time zone ${zoneName}`);
  return isoDate(localDay(at, zone));
}

/** A local date with its year, such as `2026-11-02`, in the viewer's words: "Nov 2, 2026". */
export function formatDayWithYear(date: string): string {
  return DAY_YEAR_FORMAT.format(Date.parse(date));
}

/**
 * Which messages a period's figures count, in words: "Oct 24 to Nov 22, 2026 · days in UTC · by the
 * day each message was first attempted, or created if it never was" (metrics.get's cohort).
 */
export function cohortLine(
  period: DeliveryPeriod,
  interval: DeliveryInterval,
  zoneName: string,
): string {
  const unit = interval === "day" ? "days" : "weeks from Monday";
  return `${formatPeriod(period.firstDay, period.lastDay)} · ${unit} in ${zoneName} · by the day each message was first attempted, or created if it never was`;
}

/** A period's first and last local dates in words: "Oct 24 to Nov 22, 2026". */
export function formatPeriod(firstDay: string, lastDay: string): string {
  const sameYear = firstDay.slice(0, 4) === lastDay.slice(0, 4);
  const first = (sameYear ? DAY_FORMAT : DAY_YEAR_FORMAT).format(Date.parse(firstDay));
  return `${first} to ${DAY_YEAR_FORMAT.format(Date.parse(lastDay))}`;
}
