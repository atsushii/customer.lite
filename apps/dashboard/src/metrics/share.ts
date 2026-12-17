// SPDX-License-Identifier: AGPL-3.0-only
import type { DeliveryFigures } from "../project/project-client";
import { formatCount } from "../ui/format";

// How the dashboard writes a share (DESIGN.md, "Figures and the chart"): the count, then "of",
// the denominator and what it counts, then the percentage, only when the denominator is at least
// MIN_PERCENT_BASE: "489 of 516 sent · 94.8%". Below it, the two counts alone. A share has the
// shape of the API's rates (ADR 0047), so a rate is written with the denominator it carries.

/** The smallest denominator a percentage is shown for. */
export const MIN_PERCENT_BASE = 20;

/** A count out of a denominator, and what the denominator counts, as the API's rates name it. */
export interface Share {
  count: number;
  outOf: number;
  of: string;
}

/**
 * The sent figure's share: of all the messages created in the period, those sent. Its
 * denominator is every message created, whatever its state, not only those sent. The API gives
 * the other figures as rates of sent; this one is built from its counts.
 */
export function sentOfCreated({
  sent,
  messages,
}: Pick<DeliveryFigures, "sent" | "messages">): Share {
  return { count: sent, outOf: messages, of: "messages" };
}

/** What each denominator counts, in words; a name not here is shown as the API gives it. */
const DENOMINATOR_WORDS: Readonly<Record<string, string>> = {
  sent: "sent",
  messages: "messages created",
  runs: "runs started",
  openTracked: "sent with open tracking",
  clickTracked: "sent with tracked links",
};

const PERCENT = new Intl.NumberFormat(undefined, {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** The percentage after a share's words: " · 94.8%", or nothing below the base. */
export function percentAfter({ count, outOf }: Pick<Share, "count" | "outOf">): string {
  return outOf < MIN_PERCENT_BASE ? "" : ` · ${PERCENT.format(count / outOf)}`;
}

/** What follows the count: "of 516 sent · 94.8%", or "of 12 sent" below the base. */
export function shareOf(share: Share): string {
  const { outOf, of } = share;
  return (
    `of ${formatCount(outOf)} ${Object.hasOwn(DENOMINATOR_WORDS, of) ? DENOMINATOR_WORDS[of] : of}` +
    percentAfter(share)
  );
}

const LIST = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

/** Names in a sentence: "v2", "v2 and v3", "v1, v2, and v3". */
export function listWords(names: readonly string[]): string {
  return LIST.format(names);
}

/** The parts `listWords` writes, each name an "element" between "literal" words and commas. */
export function listParts(names: readonly string[]): ReturnType<Intl.ListFormat["formatToParts"]> {
  return LIST.formatToParts(names);
}
