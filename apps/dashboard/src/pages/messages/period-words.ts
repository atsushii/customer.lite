// SPDX-License-Identifier: AGPL-3.0-only
import { browserTimeZone, dayIn, formatPeriod } from "../../metrics/period";
import { timeZone as knownZone } from "../../metrics/time-zone";

// How Messages says a link's period: in the days of the zone the link names, as the figure it came
// from counted them; in the browser's when it names none; and in UTC when it names one this
// browser does not know, which the words then say.

/**
 * The zone a link's period is said in, and whether the link named one this browser does not
 * know.
 */
export interface WordsZone {
  name: string;
  unknown: boolean;
}

export function wordsZone(timeZone: string | null): WordsZone {
  if (timeZone === null) return { name: browserTimeZone(), unknown: false };
  return knownZone(timeZone) === null
    ? { name: "UTC", unknown: true }
    : { name: timeZone, unknown: false };
}

/** The latest instant a Date holds, less a day each way for any zone's offset. */
const LAST_INSTANT = 8.64e15 - 86_400_000;

/** Whether `at` is an instant a page can say as a day. */
function isInstant(at: number): boolean {
  return Number.isFinite(at) && Math.abs(at) <= LAST_INSTANT;
}

/**
 * "Oct 24 to Nov 22, 2026": `to` is excluded, so the last day is the one before it. Null for a
 * bound that is no instant a page can say as a day, such as one changed by hand: the server
 * judges it.
 */
export function periodInWords(from: number, to: number, zone: WordsZone): string | null {
  if (!isInstant(from) || !isInstant(to - 1)) return null;
  return formatPeriod(dayIn(from, zone.name), dayIn(to - 1, zone.name));
}
