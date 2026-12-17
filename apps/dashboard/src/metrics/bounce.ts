// SPDX-License-Identifier: AGPL-3.0-only
import type { Share } from "./share";

// The Overview's bounce mark (DESIGN.md, "Figures and the chart"): a hint, which pauses nothing.

/** The bounce share that marks a workflow: the warning rate of ADR 0024, as a percentage. */
export const HIGH_BOUNCE_PERCENT = 2;

/** The fewest sent a workflow needs before its bounces are marked: the dashboard's own floor. */
export const HIGH_BOUNCE_MIN_SENT = 100;

/** Whether a bounce share of sent is marked "High": 2% or more, of at least 100 sent. */
export function isHighBounce({ count, outOf }: Share): boolean {
  // In whole numbers, so 2 of 100 is exactly at the rate.
  return outOf >= HIGH_BOUNCE_MIN_SENT && count * 100 >= outOf * HIGH_BOUNCE_PERCENT;
}
