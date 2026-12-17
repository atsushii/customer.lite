// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";
import type { PagePosition } from "../page";

// How list actions page (ADR 0056; docs/architecture.md, "List pagination"): `limit` and
// an opaque `cursor` in, `nextCursor` out. A cursor is the JSON `[list, at, id]`
// of the last row a page returned, each UTF-16 code unit as 4 hex digits, so it
// needs no escaping in a query string (core has no TextEncoder or base64). It
// only positions the list that issued it; the list still reads only the
// caller's project, so a cursor made up or taken from another project reveals
// nothing. A cursor holds an external ID, so it is never logged (ADR 0032).

/** The lists that page with a cursor; a cursor of one is refused by the others. */
export type CursorList =
  | "audiences"
  | "audiencePreview"
  | "workflows"
  | "scheduleFailures"
  | "customers"
  | "events"
  | "messages"
  | "runs"
  | "changes";

/** Room for the longest position: an external ID of 256 characters, each escaped to 6 in JSON. */
const MAX_CURSOR_LENGTH = 8_192;

/** A list's page size: at most 100 a page, so an answer stays small. */
export const pageSize = z.coerce
  .number({ error: "must be a whole number from 1 to 100" })
  .int()
  .min(1)
  .max(100);

/** A list's page size, 50 unless given. */
export const pageLimit = pageSize.default(50);

export function encodeCursor(list: CursorList, position: PagePosition): string {
  const json = JSON.stringify([list, position.at, position.id]);
  let hex = "";
  for (let i = 0; i < json.length; i += 1) hex += json.charCodeAt(i).toString(16).padStart(4, "0");
  return hex;
}

/** The position a cursor of `list` holds, or null if it is not one `encodeCursor` made for it. */
export function decodeCursor(list: CursorList, cursor: string): PagePosition | null {
  if (!/^(?:[0-9a-f]{4})+$/.test(cursor)) return null;
  let json = "";
  for (let i = 0; i < cursor.length; i += 4) {
    json += String.fromCharCode(Number.parseInt(cursor.slice(i, i + 4), 16));
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value[0] !== list ||
    !Number.isSafeInteger(value[1]) ||
    typeof value[2] !== "string"
  ) {
    return null;
  }
  return { at: value[1] as number, id: value[2] };
}

/** A list action's `cursor` input: the `nextCursor` of the page before, passed back unchanged. */
export const cursorInput = (list: CursorList) =>
  z
    .string()
    .max(MAX_CURSOR_LENGTH)
    .refine((cursor) => decodeCursor(list, cursor) !== null, "not a cursor of this list")
    .optional()
    .describe("The `nextCursor` of the previous page, unchanged; omit it for the first page.");

/** A list action's `nextCursor` output. */
export const nextCursorOutput = z
  .string()
  .nullable()
  .describe("Pass it as `cursor` to read the next page; null on the last page.");

/** Where a page of `list` starts: after a validated `cursor`, or at the newest row without one. */
export const pageAfter = (list: CursorList, cursor: string | undefined): PagePosition | null =>
  cursor === undefined ? null : decodeCursor(list, cursor);

/** The `nextCursor` of a page of `list` whose next page starts after `next`. */
export const nextCursor = (list: CursorList, next: PagePosition | null): string | null =>
  next === null ? null : encodeCursor(list, next);
