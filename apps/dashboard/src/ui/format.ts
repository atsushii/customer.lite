// SPDX-License-Identifier: AGPL-3.0-only
const COUNT = new Intl.NumberFormat();

/** A count in the viewer's locale, with its digits grouped. */
export function formatCount(count: number): string {
  return COUNT.format(count);
}

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** A date in the viewer's locale, from milliseconds since the Unix epoch. */
export function formatDate(epochMs: number): string {
  return DATE.format(epochMs);
}

const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** A time of day, in hours and minutes, in the viewer's locale and time zone, from milliseconds since the Unix epoch. */
export function formatTime(epochMs: number): string {
  return TIME.format(epochMs);
}

const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A date and time of day in the viewer's locale and time zone, from milliseconds since the Unix epoch. */
export function formatDateTime(epochMs: number): string {
  return DATE_TIME.format(epochMs);
}

const DATE_TIME_SECONDS = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

/** As `formatDateTime`, to the second: for a log, whose entries are often seconds apart. */
export function formatDateTimeToSecond(epochMs: number): string {
  return DATE_TIME_SECONDS.format(epochMs);
}
