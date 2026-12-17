// SPDX-License-Identifier: AGPL-3.0-only
// A message's first-time facts (ADR 0047): when it first became accepted, when we
// first applied each kind of provider event to it, when its one-click link
// unsubscribed its customer, when one of its links was first clicked, and when it
// was first opened. Each is our own clock's time, not the provider's.
// A fact is written once, from null to a time, and never moved or cleared
// (./transitions enforces it), so counts of facts cannot be inflated by a
// duplicate, redelivered, or out-of-order event.

export const MESSAGE_FACTS = [
  /** The message first became `accepted`: by the provider's response, or by its Send event. */
  "acceptedAt",
  /** The provider's Send event, whether or not it arrived in time to be billed (ADR 0012). */
  "sentAt",
  "deliveredAt",
  "delayedAt",
  "softBouncedAt",
  "bouncedAt",
  "complainedAt",
  "rejectedAt",
  /** The message's one-click link unsubscribed its customer (ADR 0036). */
  "unsubscribedAt",
  /** The first recorded click on one of its links, of any class (ADR 0046), by the tracker's clock. */
  "firstClickAt",
  /** The first recorded click that is not a machine's (ADR 0046), by the tracker's clock. */
  "firstHumanClickAt",
  /** The first recorded open, of any class (ADR 0046), by the tracker's clock. */
  "firstOpenAt",
  /** The first recorded open that is not a machine's (ADR 0046), by the tracker's clock. */
  "firstHumanOpenAt",
] as const;
export type MessageFact = (typeof MESSAGE_FACTS)[number];

/** The facts a provider event reports; the message writers and the unsubscribe link write the others. */
export type ProviderEventFact = Exclude<
  MessageFact,
  | "acceptedAt"
  | "unsubscribedAt"
  | "firstClickAt"
  | "firstHumanClickAt"
  | "firstOpenAt"
  | "firstHumanOpenAt"
>;

/** Each fact's time in milliseconds since the Unix epoch; null until it first happens. */
export type MessageFacts = Record<MessageFact, number | null>;

/** The facts of a new message: none yet. */
export const NO_MESSAGE_FACTS: MessageFacts = {
  acceptedAt: null,
  sentAt: null,
  deliveredAt: null,
  delayedAt: null,
  softBouncedAt: null,
  bouncedAt: null,
  complainedAt: null,
  rejectedAt: null,
  unsubscribedAt: null,
  firstClickAt: null,
  firstHumanClickAt: null,
  firstOpenAt: null,
  firstHumanOpenAt: null,
};
