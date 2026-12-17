// SPDX-License-Identifier: AGPL-3.0-only
// The sending figures of a set of messages (ADR 0047, amendment of
// 2026-11-22), derived from the store's counts:
//
// - `sent`: the messages with a Send event (`sentAt`), billed or not.
// - The `delivered`, `bounced`, and `complained` totals: every message with the
//   fact, sent or not.
// - The rates: over `sent`, each counting only sent messages, so a rate's count
//   never exceeds its denominator.
// - The delivery outcome of each sent message, exactly one, the first that
//   applies: `problem` (bounced, complained, or rejected), `delivered_ok`
//   (delivered, with none of those), or `pending`. The three add up to `sent`.
// - Skipped and failed messages by stored reason; views show them by the reason messages show
//   (ADR 0077).
//
// - Clicks (ADR 0046): among the sent messages whose links were rewritten to
//   the tracker (`clickTracked`), those with a recorded click, and those with
//   one that was not a machine's; the human click rate is over `clickTracked`.
// - Opens (ADR 0046), the same way among the sent messages that went out with
//   the pixel (`openTracked`), and the share of opened messages that only a
//   machine opened. Estimates: see the `opens_unreliable` caveat.
//
// Counts not measured yet (conversions) are absent, never 0.

import type { CountedFact, MessageCount } from "./message-counts";
import { rate, type Rate } from "./rate";

/** The facts the figures read. */
export const DELIVERY_FIGURE_FACTS = [
  "sentAt",
  "deliveredAt",
  "bouncedAt",
  "complainedAt",
  "rejectedAt",
  "trackedClicks",
  "firstClickAt",
  "firstHumanClickAt",
  "trackedOpens",
  "firstOpenAt",
  "firstHumanOpenAt",
] as const satisfies readonly CountedFact[];

/** The facts of the all-time totals (`delivered`, `bounced`, `complained`); the store covers them with an index. */
export const TOTAL_FIGURE_FACTS = [
  "deliveredAt",
  "bouncedAt",
  "complainedAt",
] as const satisfies readonly CountedFact[];

export interface DeliveryFigures {
  /** Every message counted, in any state. */
  messages: number;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  /** Sent messages with at least one link rewritten to the tracker. */
  clickTracked: number;
  /** Of `clickTracked`, those with a recorded click, a machine's included. */
  clicks: number;
  /** Of `clickTracked`, those with a recorded click that was not a machine's. */
  humanClicks: number;
  /** Sent messages that went out with the open pixel. */
  openTracked: number;
  /** Of `openTracked`, those with a recorded open, a machine's included. */
  opens: number;
  /** Of `openTracked`, those with a recorded open that was not a machine's. */
  humanOpens: number;
  rates: {
    delivery: Rate<"sent">;
    bounce: Rate<"sent">;
    complaint: Rate<"sent">;
    humanClick: Rate<"clickTracked">;
    humanOpen: Rate<"openTracked">;
    /** Of `opens`, those no person opened, as far as we can tell: `opens - humanOpens`. */
    machineOpenShare: Rate<"opens">;
  };
  deliveryOutcomes: { problem: number; delivered_ok: number; pending: number };
  /** Skipped and failed messages by reason; a reason with none is left out. */
  skipped: Record<string, number>;
  failed: Record<string, number>;
}

/** The figures of the messages `counts` describe. */
export function deliveryFigures(counts: readonly MessageCount[]): DeliveryFigures {
  const n = {
    messages: 0,
    sent: 0,
    delivered: 0,
    bounced: 0,
    complained: 0,
    sentDelivered: 0,
    sentBounced: 0,
    sentComplained: 0,
    problem: 0,
    deliveredOk: 0,
    clickTracked: 0,
    clicks: 0,
    humanClicks: 0,
    openTracked: 0,
    opens: 0,
    humanOpens: 0,
  };
  const skipped: Record<string, number> = {};
  const failed: Record<string, number> = {};
  for (const { has, count, state, reason } of counts) {
    n.messages += count;
    if (has.deliveredAt) n.delivered += count;
    if (has.bouncedAt) n.bounced += count;
    if (has.complainedAt) n.complained += count;
    if (has.sentAt) {
      n.sent += count;
      if (has.deliveredAt) n.sentDelivered += count;
      if (has.bouncedAt) n.sentBounced += count;
      if (has.complainedAt) n.sentComplained += count;
      if (has.bouncedAt || has.complainedAt || has.rejectedAt) n.problem += count;
      else if (has.deliveredAt) n.deliveredOk += count;
      if (has.trackedClicks) {
        n.clickTracked += count;
        if (has.firstClickAt) n.clicks += count;
        if (has.firstHumanClickAt) n.humanClicks += count;
      }
      if (has.trackedOpens) {
        n.openTracked += count;
        if (has.firstOpenAt) n.opens += count;
        if (has.firstHumanOpenAt) n.humanOpens += count;
      }
    }
    const byReason = state === "skipped" ? skipped : state === "failed" ? failed : null;
    if (byReason !== null && reason !== null) byReason[reason] = (byReason[reason] ?? 0) + count;
  }
  return {
    messages: n.messages,
    sent: n.sent,
    delivered: n.delivered,
    bounced: n.bounced,
    complained: n.complained,
    clickTracked: n.clickTracked,
    clicks: n.clicks,
    humanClicks: n.humanClicks,
    openTracked: n.openTracked,
    opens: n.opens,
    humanOpens: n.humanOpens,
    rates: {
      delivery: rate(n.sentDelivered, n.sent, "sent"),
      bounce: rate(n.sentBounced, n.sent, "sent"),
      complaint: rate(n.sentComplained, n.sent, "sent"),
      humanClick: rate(n.humanClicks, n.clickTracked, "clickTracked"),
      humanOpen: rate(n.humanOpens, n.openTracked, "openTracked"),
      machineOpenShare: rate(n.opens - n.humanOpens, n.opens, "opens"),
    },
    deliveryOutcomes: {
      problem: n.problem,
      delivered_ok: n.deliveredOk,
      pending: n.sent - n.problem - n.deliveredOk,
    },
    skipped,
    failed,
  };
}
