// SPDX-License-Identifier: AGPL-3.0-only
import type { EmailContent, EmailPart, EmailPreview, FlatValue } from "./project-client";

// The fake's `emails.preview` (ADR 0072), for `vite` development and tests: an approximation of
// the API's renderer, enough to show the preview. It fills `{{ customer.KEY }}`,
// `{{ customer["KEY"] }}`, `{{ event.KEY }}` and a quoted string, with an optional
// `| default: "…"`, escapes values in the HTML, and reports any other tag as a problem, shown as
// written. The API's renderer is the one that sends.

/** What the variables are filled in from. */
export interface PreviewData {
  email: string | null;
  id: string | null;
  attributes: Record<string, FlatValue>;
  event: Record<string, FlatValue> | null;
}

const TAG = /\{\{([^}]+)\}\}/g;
const EXPRESSION =
  /^\s*(?:"([^"]*)"|(customer|event)(?:\.([A-Za-z_](?:[\w-]*[\w])?)|\[\s*(?:"([^"]*)"|'([^']*)')\s*\]))\s*(?:\|\s*default:\s*(?:"([^"]*)"|'([^']*)')\s*)?$/;

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export function fakeEmailPreview(
  content: EmailContent,
  data: PreviewData,
  includeLocations = false,
): EmailPreview {
  const variables = new Map<string, EmailPreview["variables"][number]>();
  const problems: EmailPreview["problems"] = [];
  const fill = (text: string, part: EmailPart) =>
    text.replace(TAG, (tag, inner: string, start: number) => {
      const location = { part, start, end: start + tag.length };
      const match = EXPRESSION.exec(inner);
      if (match === null) {
        problems.push({
          part,
          tag,
          ...(includeLocations ? { locations: [location] } : {}),
          reason: "This renderer cannot fill in this variable.",
        });
        return tag;
      }
      const [, quoted, object, plain, double, single, doubleFallback, singleFallback] = match;
      const fallback = doubleFallback ?? singleFallback;
      if (quoted !== undefined) return quoted;
      const key = (plain ?? double ?? single)!;
      const value: FlatValue | undefined =
        object === "event"
          ? data.event?.[key]
          : key === "email"
            ? data.email
            : key === "id"
              ? data.id
              : data.attributes[key];
      const missing = value === undefined || value === null || value === false || value === "";
      const output =
        missing && fallback !== undefined ? fallback : value == null ? "" : String(value);
      const expression = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
        ? `${object}.${key}`
        : key.includes('"')
          ? `${object}['${key}']`
          : `${object}["${key}"]`;
      const known = variables.get(expression);
      const state =
        missing && fallback !== undefined ? "default" : output === "" ? "empty" : "filled";
      if (known === undefined)
        variables.set(expression, {
          expression,
          parts: [part],
          state,
          ...(includeLocations ? { locations: [location] } : {}),
        });
      else {
        known.locations?.push(location);
        if (state === "empty" || (state === "default" && known.state === "filled"))
          known.state = state;
        if (!known.parts.includes(part)) known.parts.push(part);
      }
      // Control characters, which could add a header, become spaces.
      if (part === "subject") return output.replace(/\p{Cc}/gu, " ");
      return part === "html" ? escapeHtml(output) : output;
    });
  return {
    subject: fill(content.subject, "subject").slice(0, 998),
    text: fill(content.body, "body"),
    html: content.html === undefined ? null : fill(content.html, "html"),
    variables: [...variables.values()],
    problems,
  };
}
