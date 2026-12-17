// SPDX-License-Identifier: AGPL-3.0-only
// The message event types a webhook endpoint can take (ADR 0059). A message event is something
// that happened to a message the project sent; it is not an event in the sense of `events.track`.

export const MESSAGE_EVENT_TYPES = [
  "message.sent",
  "message.delivered",
  "message.delayed",
  "message.soft_bounced",
  "message.bounced",
  "message.complained",
  "message.content_rejected",
  "message.opened",
  "message.clicked",
  "message.unsubscribed",
  "message.failed",
] as const;
export type MessageEventType = (typeof MESSAGE_EVENT_TYPES)[number];

/** The groups the dashboard chooses event types in, each type in exactly one. */
export const MESSAGE_EVENT_TYPE_GROUPS = [
  {
    group: "delivery",
    types: [
      "message.sent",
      "message.delivered",
      "message.delayed",
      "message.content_rejected",
      "message.failed",
    ],
  },
  { group: "problems", types: ["message.bounced", "message.soft_bounced", "message.complained"] },
  { group: "engagement", types: ["message.opened", "message.clicked"] },
  { group: "subscription", types: ["message.unsubscribed"] },
] as const satisfies readonly { group: string; types: readonly MessageEventType[] }[];

/** How often an endpoint takes an event type: every event, or only the first of each type per message. */
export const WEBHOOK_FREQUENCIES = ["every", "first"] as const;
export type WebhookFrequency = (typeof WEBHOOK_FREQUENCIES)[number];
