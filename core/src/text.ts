// SPDX-License-Identifier: AGPL-3.0-only
import { z } from "zod";

/**
 * Every line break a reader of text may see: CRLF, LF, CR, and Unicode's other
 * mandatory breaks (VT, FF, NEL, LS, PS). The approval mail splits author-written
 * text on these before quoting each line (ADR 0033). `singleLineText` refuses
 * every one of them.
 */
export const LINE_BREAK = /\r\n|[\n\v\f\r\x85\u2028\u2029]/;

/**
 * The characters, as a regular expression class, that break a line or can reorder the text
 * around it: C0 and C1 controls and DEL (which cover every `LINE_BREAK` but LS and PS), LS and
 * PS, and bidi embeddings, overrides, and isolates (U+202A-U+202E, U+2066-U+2069), which could
 * reverse text the service writes on the same line. The left-to-right and right-to-left marks
 * are not among them. C0 and C1 are written as `\x` ranges, which
 * RE2 also reads. A subject as filled in has them replaced by spaces (ADR 0072).
 */
export const NOT_ONE_LINE_CHARACTERS = String.raw`\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069`;

/** The longest subject line (RFC 5322's line limit), as saved and as filled in (ADR 0072). */
export const MAX_SUBJECT_CHARACTERS = 998;

/** The longest key of a customer attribute or an event property. */
export const MAX_ATTRIBUTE_KEY_CHARACTERS = 128;

/** Text with none of `NOT_ONE_LINE_CHARACTERS`. */
export const singleLineText = z.string().regex(new RegExp(`^[^${NOT_ONE_LINE_CHARACTERS}]*$`), {
  message: "must be one line, without control characters or bidirectional formatting characters",
});

/** The name of an event, as a workflow's trigger names it. */
export const eventName = singleLineText.min(1).max(128);
