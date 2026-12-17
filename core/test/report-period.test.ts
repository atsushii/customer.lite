// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  MAX_REPORT_INSTANT,
  MAX_REPORT_INTERVALS,
  periodIssues,
  reportBuckets,
  type ReportInterval,
} from "../src/reports/period";
import { rate } from "../src/reports/rate";
import { startOfLocalDay, timeZone, type TimeZone } from "../src/reports/time-zone";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (iso: string) => Date.parse(iso);
const zone = (name: string): TimeZone => {
  const found = timeZone(name);
  if (found === null) throw new Error(`no zone ${name}`);
  return found;
};
const dayOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const buckets = (from: string, to: string, name: string, interval: ReportInterval = "day") =>
  reportBuckets({ from: at(from), to: at(to), zone: zone(name), interval });

describe("time zones", () => {
  it("knows IANA names and refuses offsets and unknown names", () => {
    for (const name of ["UTC", "Asia/Tokyo", "America/New_York", "Asia/Kathmandu"]) {
      expect(timeZone(name)?.name).toBe(name);
    }
    for (const name of ["", "Nope/Zone", "+05:30", "-08:00", "x".repeat(65)]) {
      expect(timeZone(name)).toBeNull();
    }
  });

  it("starts a day at local midnight, with half-hour and 45-minute offsets", () => {
    expect(startOfLocalDay(dayOf("2026-11-22"), zone("UTC"))).toBe(at("2026-11-22T00:00:00Z"));
    expect(startOfLocalDay(dayOf("2026-11-22"), zone("Asia/Kolkata"))).toBe(
      at("2026-11-21T18:30:00Z"),
    );
    expect(startOfLocalDay(dayOf("2026-11-22"), zone("Asia/Kathmandu"))).toBe(
      at("2026-11-21T18:15:00Z"),
    );
    expect(startOfLocalDay(dayOf("2026-11-22"), zone("America/St_Johns"))).toBe(
      at("2026-11-22T03:30:00Z"),
    );
  });

  it("starts a day where the clocks skip midnight at the instant they jump to", () => {
    // Chile moves 00:00 to 01:00 on 6 September 2026.
    expect(startOfLocalDay(dayOf("2026-09-06"), zone("America/Santiago"))).toBe(
      at("2026-09-06T04:00:00Z"),
    );
  });

  it("starts a day whose midnight happens twice at the first one", () => {
    // Cuba moves 01:00 back to 00:00 on 1 November 2026.
    expect(startOfLocalDay(dayOf("2026-11-01"), zone("America/Havana"))).toBe(
      at("2026-11-01T04:00:00Z"),
    );
  });
});

describe("report intervals", () => {
  it("has no intervals for none", () => {
    expect(buckets("2026-11-01T00:00:00Z", "2026-11-04T00:00:00Z", "UTC", "none")).toEqual([]);
  });

  it("covers the period with whole UTC days", () => {
    expect(buckets("2026-11-01T00:00:00Z", "2026-11-03T00:00:00Z", "UTC")).toEqual([
      {
        start: at("2026-11-01T00:00:00Z"),
        end: at("2026-11-02T00:00:00Z"),
        date: "2026-11-01",
        partial: false,
      },
      {
        start: at("2026-11-02T00:00:00Z"),
        end: at("2026-11-03T00:00:00Z"),
        date: "2026-11-02",
        partial: false,
      },
    ]);
  });

  it("marks the intervals the period cuts short as partial", () => {
    expect(
      buckets("2026-11-01T12:00:00Z", "2026-11-03T06:00:00Z", "UTC").map((b) => [
        b.date,
        b.partial,
      ]),
    ).toEqual([
      ["2026-11-01", true],
      ["2026-11-02", false],
      ["2026-11-03", true],
    ]);
  });

  it("counts days in the report's zone, a 30-minute daylight saving change included", () => {
    // Lord Howe Island goes from +10:30 to +11:00 at 02:00 on 4 October 2026.
    const days = buckets("2026-10-03T13:30:00Z", "2026-10-05T13:00:00Z", "Australia/Lord_Howe");
    expect(days.map((b) => [b.date, b.end - b.start, b.partial])).toEqual([
      ["2026-10-04", 23.5 * HOUR, false],
      ["2026-10-05", 24 * HOUR, false],
    ]);
  });

  it("has a 23-hour day and a 25-hour day where daylight saving starts and ends", () => {
    const spring = buckets("2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z", "America/New_York");
    expect(spring.map((b) => [b.date, b.end - b.start, b.partial])).toEqual([
      ["2026-03-08", 23 * HOUR, false],
    ]);
    const autumn = buckets("2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z", "America/New_York");
    expect(autumn.map((b) => [b.date, b.end - b.start, b.partial])).toEqual([
      ["2026-11-01", 25 * HOUR, false],
    ]);
  });

  it("leaves out a day the zone skipped", () => {
    // Samoa skipped 30 December 2011.
    const days = buckets("2011-12-29T10:00:00Z", "2011-12-31T10:00:00Z", "Pacific/Apia");
    expect(days.map((b) => [b.date, b.start, b.end])).toEqual([
      ["2011-12-29", at("2011-12-29T10:00:00Z"), at("2011-12-30T10:00:00Z")],
      ["2011-12-31", at("2011-12-30T10:00:00Z"), at("2011-12-31T10:00:00Z")],
    ]);
  });

  it("starts weeks on Monday in the report's zone", () => {
    // Sunday 22 November 2026, 20:00 UTC, is Monday 23 November in Tokyo.
    const weeks = buckets("2026-11-22T20:00:00Z", "2026-12-01T00:00:00Z", "Asia/Tokyo", "week");
    expect(weeks).toEqual([
      {
        start: at("2026-11-22T15:00:00Z"),
        end: at("2026-11-29T15:00:00Z"),
        date: "2026-11-23",
        partial: true,
      },
      {
        start: at("2026-11-29T15:00:00Z"),
        end: at("2026-12-06T15:00:00Z"),
        date: "2026-11-30",
        partial: true,
      },
    ]);
    expect(buckets("2026-11-22T20:00:00Z", "2026-11-23T00:00:00Z", "UTC", "week")[0]?.date).toBe(
      "2026-11-16",
    );
  });

  it("leaves no gap or overlap between intervals", () => {
    for (const name of ["Europe/London", "Australia/Lord_Howe", "America/Santiago"]) {
      const days = buckets("2026-01-01T00:00:00Z", "2026-12-31T00:00:00Z", name, "week");
      days.slice(1).forEach((b, i) => expect(b.start).toBe(days[i]!.end));
    }
  });
});

describe("the latest period", () => {
  it("has four-digit dates in every zone, the earliest and the latest", () => {
    for (const name of ["Pacific/Kiritimati", "UTC", "Pacific/Pago_Pago"]) {
      for (const interval of ["day", "week"] as const) {
        const dates = reportBuckets({
          from: MAX_REPORT_INSTANT - 20 * DAY,
          to: MAX_REPORT_INSTANT,
          zone: zone(name),
          interval,
        }).map((b) => b.date);
        expect(dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))).toBe(true);
      }
    }
  });
});

describe("period issues", () => {
  const issues = (from: string, to: string, interval: ReportInterval, timezone = "UTC") =>
    periodIssues({ from: at(from), to: at(to), timezone, interval });

  it("refuses a period whose end is not after its start", () => {
    expect(issues("2026-11-02T00:00:00Z", "2026-11-02T00:00:00Z", "none")).toEqual([
      { path: "to", message: "must be after from" },
    ]);
  });

  it(`allows ${MAX_REPORT_INTERVALS} intervals and refuses one more`, () => {
    const from = at("2026-01-01T00:00:00Z");
    const check = (days: number, interval: ReportInterval) =>
      periodIssues({ from, to: from + days * DAY, timezone: "UTC", interval });
    expect(check(MAX_REPORT_INTERVALS, "day")).toEqual([]);
    expect(check(MAX_REPORT_INTERVALS + 1, "day")).toEqual([
      { path: "to", message: "the period has more than 92 days in UTC, the most a report has" },
    ]);
    // 1 January 2026 is a Thursday, so 92 weeks from it touch 93 Monday-to-Sunday weeks.
    expect(check(7 * MAX_REPORT_INTERVALS - 4, "week")).toEqual([]);
    expect(check(7 * MAX_REPORT_INTERVALS, "week")).toHaveLength(1);
    expect(check(100_000, "none")).toEqual([]);
  });

  it("counts the limit in the report's zone", () => {
    // 92 UTC days from 00:00 UTC touch 93 days in New York.
    const from = at("2026-01-01T00:00:00Z");
    expect(
      periodIssues({ from, to: from + 92 * DAY, timezone: "America/New_York", interval: "day" }),
    ).toHaveLength(1);
  });
});

describe("rates", () => {
  it("states its denominator and has no value out of nothing", () => {
    expect(rate(3, 4, "sent")).toEqual({ count: 3, outOf: 4, of: "sent", value: 0.75 });
    expect(rate(0, 0, "sent")).toEqual({ count: 0, outOf: 0, of: "sent", value: null });
  });
});
