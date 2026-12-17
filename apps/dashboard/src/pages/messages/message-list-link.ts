// SPDX-License-Identifier: AGPL-3.0-only
import type { MessagesQuery } from "../../project/project-client";

// The link of the Messages page (DESIGN.md, "Customers, Customer, Message and Events"): the
// filters of messages.list as search parameters, and the zone a period's days are said in. A
// figure links here with the filters that select the messages it counts.

/** Which messages the page lists: messages.list's filters, without the cursor of a page. */
export type MessageFilters = Omit<MessagesQuery, "cursor">;

/**
 * Each filter of a link, in its parameters' order, and whether it is text or a number. Keyed by
 * the filters, so a filter messages.list adds fails the type check until the link has it.
 */
const FILTER_KINDS = {
  engagement: "text",
  state: "text",
  reason: "text",
  workflowId: "text",
  version: "number",
  stepId: "text",
  customerId: "text",
  from: "number",
  to: "number",
  limit: "number",
} as const satisfies Record<keyof MessageFilters, "text" | "number">;

const FILTER_KEYS = Object.keys(FILTER_KINDS) as (keyof MessageFilters)[];

/** The zone a period's days are said in. messages.list counts instants, so it is not sent. */
const ZONE_KEY = "tz";

/**
 * The page that lists the messages `filters` name. With a period, `timeZone` is the zone its
 * days were counted in, so the page says the same days.
 */
export function messagesPath(filters: MessageFilters, timeZone?: string): string {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined) params.set(key, String(value));
  }
  if (timeZone !== undefined && filters.from !== undefined) params.set(ZONE_KEY, timeZone);
  const search = params.toString();
  return search === "" ? "/messages" : `/messages?${search}`;
}

/** A number filter as the link wrote it, to say one that is not a number as it was given. */
export type GivenNumbers = Partial<Record<keyof MessageFilters, string>>;

/**
 * The filters a link names, as it names them: the server checks them, so a value it does not
 * take is sent as it is and refused. A number that is not one is sent as NaN, which it refuses;
 * `given` keeps the link's words for each number. An empty value, `tz` too, is no value.
 */
export function readMessagesLink(params: URLSearchParams): {
  filters: MessageFilters;
  timeZone: string | null;
  given: GivenNumbers;
} {
  const filters: Record<string, string | number> = {};
  const given: GivenNumbers = {};
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value === null || value === "") continue;
    if (FILTER_KINDS[key] === "number") {
      filters[key] = Number(value);
      given[key] = value;
    } else {
      filters[key] = value;
    }
  }
  const zone = params.get(ZONE_KEY);
  return {
    filters: filters as MessageFilters,
    timeZone: zone === null || zone === "" ? null : zone,
    given,
  };
}

/** Whether `filters` name any messages but all of them; a limit alone does not. */
export function isFiltered(filters: MessageFilters): boolean {
  return FILTER_KEYS.some((key) => key !== "limit" && filters[key] !== undefined);
}
