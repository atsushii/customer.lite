// SPDX-License-Identifier: AGPL-3.0-only
// A copy of core/src/reports/time-zone.ts, which counts metrics.get's days: the dashboard may not
// import core (ADR 0018), so the period it asks for is built by the same rules.
// test/time-zone-copy.test.ts keeps the two the same, and test/delivery-period.test.ts runs
// core's cases through it.

// Calendar days in an IANA time zone, for reports that count by day or week
// (ADR 0047). Zone rules come from the runtime's Intl time zone data, which is
// a pure function of an instant and a zone, not a reading of the clock: the
// same instant and zone always give the same local time on a given runtime.
// Every offset, including half-hour and 45-minute ones and those that change
// at daylight saving time, is read from the rules at that instant, so a day's
// bounds are exact instants.

const DAY_MS = 86_400_000;

/** A time zone, by its IANA name, whose local time this module can read. */
export interface TimeZone {
  /** The name the caller gave, as reports repeat it. */
  readonly name: string;
  /** The zone's offset from UTC at instant `at`, in milliseconds (local time = `at` + offset). */
  offsetAt(at: number): number;
}

/**
 * The zone named `name`, or null when the name is not a time zone the runtime
 * knows. Only names are accepted: an offset such as `+05:30`, which Intl also
 * takes, is not an IANA time zone and is refused.
 */
export function timeZone(name: string): TimeZone | null {
  if (name.length === 0 || name.length > 64 || /^[+-]/.test(name)) return null;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: name,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    return null;
  }
  return {
    name,
    offsetAt(at) {
      const field: Record<string, number> = {};
      for (const part of format.formatToParts(at)) {
        if (part.type !== "literal") field[part.type] = Number(part.value);
      }
      const local = Date.UTC(
        field.year!,
        field.month! - 1,
        field.day!,
        field.hour!,
        field.minute!,
        field.second!,
      );
      return local - (at - mod(at, 1_000));
    },
  };
}

/** Days since 1970-01-01 of the local date of instant `at` in `zone`. */
export function localDay(at: number, zone: TimeZone): number {
  return Math.floor((at + zone.offsetAt(at)) / DAY_MS);
}

/**
 * The first instant of local day `day` (days since 1970-01-01) in `zone`: its
 * midnight, the earlier one when midnight happens twice, and when the clocks
 * skip midnight, the instant they jump to past it. A day the zone skipped
 * entirely starts when the next day does, so it has no length.
 */
export function startOfLocalDay(day: number, zone: TimeZone): number {
  return instantAtLocalTime(day * DAY_MS, zone);
}

/** Resolve wall-clock fields encoded as UTC milliseconds; gaps advance and overlaps choose the earlier instant. */
export function instantAtLocalTime(nominal: number, zone: TimeZone): number {
  const candidates = [zone.offsetAt(nominal - DAY_MS), zone.offsetAt(nominal + DAY_MS)]
    .map((offset) => nominal - offset)
    .filter((at) => at + zone.offsetAt(at) === nominal);
  if (candidates.length > 0) return Math.min(...candidates);
  // The clocks skipped this wall time. Select the transition, the first valid local instant.
  let before = nominal - DAY_MS;
  let after = nominal + DAY_MS;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (middle + zone.offsetAt(middle) >= nominal) after = middle;
    else before = middle;
  }
  return after;
}

/** The Monday on or before local day `day`; 1970-01-01 was a Thursday. */
export function mondayOnOrBefore(day: number): number {
  return day - mod(day + 3, 7);
}

/** Local day `day` as an ISO 8601 calendar date, such as `2026-11-23`. */
export function isoDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}
