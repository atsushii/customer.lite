// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  browserTimeZone,
  dayIn,
  deliveryPeriod,
  readDeliveryLink,
  timeZoneNames,
  writeDeliveryLink,
} from "../src/metrics/period";

const NOV_22_NOON_UTC = Date.UTC(2026, 10, 22, 12);

describe("the period a Delivery link names", () => {
  it("is the last 30 days by day in the browser's zone when the link names none", () => {
    expect(readDeliveryLink(new URLSearchParams(), "Europe/Berlin")).toEqual({
      link: { preset: "30d", interval: "day", timeZone: "Europe/Berlin" },
      notes: [],
    });
  });

  it("keeps the zone, the preset and the interval the link holds", () => {
    const params = new URLSearchParams({ period: "7d", interval: "week", tz: "Asia/Kolkata" });
    expect(readDeliveryLink(params, "Europe/Berlin").link).toEqual({
      preset: "7d",
      interval: "week",
      timeZone: "Asia/Kolkata",
    });
  });

  // DESIGN.md: a chart has at most 31 columns, so a link that asks for days gets weeks and a line.
  it("shows a period longer than 31 days by week, and says so when the link asked for days", () => {
    const asked = readDeliveryLink(new URLSearchParams({ period: "90d", interval: "day" }), "UTC");
    expect(asked.link.interval).toBe("week");
    expect(asked.notes).toEqual(["Shown by week: a chart shows 31 days at most."]);
    expect(readDeliveryLink(new URLSearchParams({ period: "90d" }), "UTC")).toEqual({
      link: { preset: "90d", interval: "week", timeZone: "UTC" },
      notes: [],
    });
  });

  it("uses the browser's zone, and says so, when the link's zone is not one", () => {
    const read = readDeliveryLink(new URLSearchParams({ tz: "Mars/Olympus" }), "UTC");
    expect(read.link.timeZone).toBe("UTC");
    expect(read.notes).toEqual([
      "The link's time zone is not one this browser knows: days are in UTC.",
    ]);
  });

  it("reads an unknown preset or interval as the default", () => {
    const params = new URLSearchParams({ period: "1y", interval: "hour" });
    expect(readDeliveryLink(params, "UTC").link).toEqual({
      preset: "30d",
      interval: "day",
      timeZone: "UTC",
    });
  });

  it("writes its three keys into the link, and keeps every other parameter", () => {
    const link = { preset: "7d", interval: "week", timeZone: "Europe/Berlin" } as const;
    expect(writeDeliveryLink(link).toString()).toBe("period=7d&interval=week&tz=Europe%2FBerlin");
    expect(
      writeDeliveryLink(link, new URLSearchParams({ version: "2", period: "30d" })).toString(),
    ).toBe("version=2&period=7d&interval=week&tz=Europe%2FBerlin");
  });

  it("offers UTC and the zones it is asked to, besides the browser's list", () => {
    const names = timeZoneNames(["Asia/Kolkata"]);
    expect(names).toContain("UTC");
    expect(names).toContain("Asia/Kolkata");
    expect(names).toEqual([...names].sort());
  });
});

describe("the instants of a period", () => {
  it("runs from the start of the first day to the start of tomorrow, in the zone", () => {
    expect(deliveryPeriod("7d", "UTC", NOV_22_NOON_UTC)).toEqual({
      from: Date.UTC(2026, 10, 16),
      to: Date.UTC(2026, 10, 23),
      firstDay: "2026-11-16",
      lastDay: "2026-11-22",
    });
  });

  it("starts the days at the zone's midnight, across a change of offset", () => {
    // Berlin leaves summer time on 25 Oct 2026: +02:00 before, +01:00 after.
    expect(deliveryPeriod("30d", "Europe/Berlin", NOV_22_NOON_UTC)).toEqual({
      from: Date.UTC(2026, 9, 23, 22),
      to: Date.UTC(2026, 10, 22, 23),
      firstDay: "2026-10-24",
      lastDay: "2026-11-22",
    });
  });

  it("takes the local date, which can differ from the UTC one", () => {
    // 22 Nov 20:00 UTC is already 23 Nov in Auckland (+13:00).
    const period = deliveryPeriod("7d", "Pacific/Auckland", Date.UTC(2026, 10, 22, 20));
    expect(period.lastDay).toBe("2026-11-23");
    expect(period.to).toBe(Date.UTC(2026, 10, 23, 11));
  });

  // The cases core's test/report-period.test.ts gives its copy of these rules.
  it("starts a day whose midnight the clocks skip when they jump past it", () => {
    // Chile moves 00:00 to 01:00 on 6 September 2026.
    const period = deliveryPeriod("7d", "America/Santiago", Date.UTC(2026, 8, 12, 15));
    expect(period.firstDay).toBe("2026-09-06");
    expect(period.from).toBe(Date.UTC(2026, 8, 6, 4));
  });

  it("starts a day whose midnight happens twice at the first one", () => {
    // Cuba moves 01:00 back to 00:00 on 1 November 2026.
    const period = deliveryPeriod("7d", "America/Havana", Date.UTC(2026, 10, 7, 17));
    expect(period.firstDay).toBe("2026-11-01");
    expect(period.from).toBe(Date.UTC(2026, 10, 1, 4));
  });

  it("handles a half-hour zone", () => {
    expect(deliveryPeriod("7d", "Asia/Kolkata", NOV_22_NOON_UTC).from).toBe(
      Date.UTC(2026, 10, 15, 18, 30),
    );
  });
});

describe("the day of an instant in a zone", () => {
  it("is the local date there, which can be the next day's or the day before", () => {
    const late = Date.UTC(2026, 10, 18, 23);
    expect(dayIn(late, "UTC")).toBe("2026-11-18");
    expect(dayIn(late, "Asia/Tokyo")).toBe("2026-11-19");
    expect(dayIn(Date.UTC(2026, 10, 18, 3), "America/Los_Angeles")).toBe("2026-11-17");
  });
});

describe("the browser's zone", () => {
  it("is UTC when the browser names a zone the page cannot count days in", () => {
    const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...resolvedOptions.call(this), timeZone: "Not/AZone" };
      });
    expect(browserTimeZone()).toBe("UTC");
    spy.mockRestore();
  });
});
