// SPDX-License-Identifier: AGPL-3.0-only
import type { MessageEventType } from "../project/project-client";

// The message event types a webhook endpoint can take, in the groups the dashboard chooses them
// in (ADR 0059, "The dashboard"), as core's MESSAGE_EVENT_TYPE_GROUPS has them. A message event
// is something that happened to a message the project sent; it is not an event of
// `events.track`.

interface EventTypeGroup {
  name: string;
  types: readonly { type: MessageEventType; label: string }[];
}

export const EVENT_TYPE_GROUPS = [
  {
    name: "Delivery",
    types: [
      { type: "message.sent", label: "Sent" },
      { type: "message.delivered", label: "Delivered" },
      { type: "message.delayed", label: "Delayed" },
      { type: "message.content_rejected", label: "Content rejected" },
      { type: "message.failed", label: "Failed" },
    ],
  },
  {
    name: "Problems",
    types: [
      { type: "message.bounced", label: "Bounced" },
      { type: "message.soft_bounced", label: "Soft bounced" },
      { type: "message.complained", label: "Complained" },
    ],
  },
  {
    name: "Engagement",
    types: [
      { type: "message.opened", label: "Opened" },
      { type: "message.clicked", label: "Clicked" },
    ],
  },
  { name: "Subscription", types: [{ type: "message.unsubscribed", label: "Unsubscribed" }] },
] as const satisfies readonly EventTypeGroup[];

type Listed = (typeof EVENT_TYPE_GROUPS)[number]["types"][number]["type"];
// Fails to compile when the API gains a type no group lists.
const everyTypeListed: Exclude<MessageEventType, Listed> extends never ? true : never = true;
void everyTypeListed;

/** Every type, in the order the groups list them. */
export const MESSAGE_EVENT_TYPES: readonly MessageEventType[] = EVENT_TYPE_GROUPS.flatMap((group) =>
  group.types.map(({ type }) => type),
);

const LABELS = new Map<string, string>(
  EVENT_TYPE_GROUPS.flatMap((group) => group.types.map(({ type, label }) => [type, label])),
);

/**
 * The types an endpoint takes, in words: "All event types", or each type's label in the
 * groups' order.
 */
export function eventTypesInWords(types: readonly MessageEventType[]): string {
  const words = (list: readonly MessageEventType[]) =>
    list.map((type) => LABELS.get(type) ?? type).join(", ");
  const left = MESSAGE_EVENT_TYPES.filter((type) => !types.includes(type));
  if (left.length === 0) return "All event types";
  // All but a few: the few left out are shorter to read than the many chosen.
  if (left.length <= 3 && left.length < types.length) return `All except ${words(left)}`;
  return words(MESSAGE_EVENT_TYPES.filter((type) => types.includes(type)));
}
