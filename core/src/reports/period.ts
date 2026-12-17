// SPDX-License-Identifier: AGPL-3.0-only
// A report's period and its intervals (ADR 0047): the period is the range of
// instants [from, to), and its intervals are the days or Monday-to-Sunday weeks
// of the report's time zone that it covers. An interval the period cuts short
// is partial. metrics.get takes these inputs; a report with no intervals can
// share the bounds and the check that `to` comes after `from`.

import { z } from "zod";
import {
  isoDate,
  localDay,
  mondayOnOrBefore,
  startOfLocalDay,
  type TimeZone,
  timeZone,
} from "./time-zone";

export const REPORT_INTERVALS = ["none", "day", "week"] as const;
export type ReportInterval = (typeof REPORT_INTERVALS)[number];

/** A report has at most this many intervals (ADR 0047). */
export const MAX_REPORT_INTERVALS = 92;

/** A report's default time zone, until projects have a time zone setting (ADR 0047). */
export const DEFAULT_REPORT_TIME_ZONE = "UTC";

/**
 * The latest bound a period takes: 30 December 9999 in UTC, still in the year
 * 9999 in every zone (at most 14 hours ahead), so every interval's date has a
 * four-digit year and its zone offsets can be computed.
 */
export const MAX_REPORT_INSTANT = Date.UTC(9999, 11, 30);

/**
 * Bounds from 1e9 up to 1e11 are seconds since the Unix epoch, from 2001 to the
 * year 5138, rather than milliseconds, which there fall between 12 January 1970
 * and March 1973, before any data this service holds.
 */
const SECONDS_LIKE = { from: 1e9, below: 1e11 };

/**
 * A period's bound as an input: milliseconds since the Unix epoch. Every
 * refusal says so, a missing bound's too, as coercion makes it NaN; a value in
 * seconds is refused rather than read as a day in 1970.
 */
export const reportInstantInput = z.coerce
  .number({
    error:
      "must be given as milliseconds since the Unix epoch: a whole number such as Date.now() returns, not a date string",
  })
  // Before the whole-number check, so seconds with a fraction, as time.time() gives, get this hint.
  .refine((at) => at < SECONDS_LIKE.from || at >= SECONDS_LIKE.below, {
    message:
      "looks like seconds since the Unix epoch; give milliseconds (multiply by 1000), as Date.now() returns",
    abort: true,
  })
  .int()
  .min(0)
  .max(MAX_REPORT_INSTANT)
  .describe("Milliseconds since the Unix epoch.");

export const timeZoneInput = z
  .string()
  .default(DEFAULT_REPORT_TIME_ZONE)
  .refine((name) => timeZone(name) !== null, {
    message: "must be an IANA time zone name, such as Europe/Berlin or UTC",
  })
  .describe("An IANA time zone name, such as Europe/Berlin; days and weeks are counted in it.");

export const reportIntervalInput = z
  .enum(REPORT_INTERVALS)
  .default("none")
  .describe(
    "Count by `day`, by `week` (Monday to Sunday), both in `timezone`, or `none` for the whole period.",
  );

/** A period with the zone and interval it is counted in. */
export interface ReportPeriod {
  from: number;
  to: number;
  zone: TimeZone;
  interval: ReportInterval;
}

/** One interval of a period: its own bounds, its first local date, and whether the period cuts it short. */
export interface ReportBucket {
  start: number;
  end: number;
  /** The interval's first local date, such as `2026-11-23`; a week's Monday. */
  date: string;
  partial: boolean;
}

/** A field of a period input that is refused, and why. */
export interface PeriodIssue {
  path: "from" | "to";
  message: string;
}

/**
 * Why the period `from`, `to`, counted by `interval` in the zone named
 * `timezone`, is refused: `to` not after `from`, or more intervals than a
 * report has. An unknown zone is refused by its own field.
 */
export function periodIssues(input: {
  from: number;
  to: number;
  timezone: string;
  interval: ReportInterval;
}): PeriodIssue[] {
  if (input.to <= input.from) return [{ path: "to", message: "must be after from" }];
  const zone = timeZone(input.timezone);
  if (zone === null || input.interval === "none") return [];
  if (firstDays({ ...input, zone }).length > MAX_REPORT_INTERVALS) {
    return [
      {
        path: "to",
        message: `the period has more than ${MAX_REPORT_INTERVALS} ${input.interval}s in ${input.timezone}, the most a report has`,
      },
    ];
  }
  return [];
}

/**
 * The intervals of `period`, in order, with no gap or overlap: none for
 * `none`. A local day the zone skipped entirely is not an interval. Throws for
 * a period `periodIssues` refuses for its length.
 */
export function reportBuckets(period: ReportPeriod): ReportBucket[] {
  if (period.interval === "none") return [];
  const days = firstDays(period);
  if (days.length > MAX_REPORT_INTERVALS) {
    throw new Error(`reportBuckets: more than ${MAX_REPORT_INTERVALS} intervals`);
  }
  const step = period.interval === "day" ? 1 : 7;
  const starts = [...days, days[days.length - 1]! + step].map((day) => ({
    day,
    at: startOfLocalDay(day, period.zone),
  }));
  const buckets: ReportBucket[] = [];
  for (let i = 0; i + 1 < starts.length; i += 1) {
    const start = starts[i]!.at;
    const end = starts[i + 1]!.at;
    if (end <= start) continue;
    buckets.push({
      start,
      end,
      date: isoDate(starts[i]!.day),
      partial: start < period.from || end > period.to,
    });
  }
  return buckets;
}

/** The first local day of each interval the period touches, at most one more than a report has. */
function firstDays(period: ReportPeriod): number[] {
  const first = localDay(period.from, period.zone);
  // Where the clocks go back over midnight, a later instant can have an earlier date.
  const last = Math.max(first, localDay(period.to - 1, period.zone));
  const step = period.interval === "day" ? 1 : 7;
  const start = period.interval === "day" ? first : mondayOnOrBefore(first);
  const days: number[] = [];
  for (let day = start; day <= last && days.length <= MAX_REPORT_INTERVALS; day += step) {
    days.push(day);
  }
  return days;
}
