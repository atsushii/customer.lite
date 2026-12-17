// SPDX-License-Identifier: AGPL-3.0-only
import { useInLabelledValues } from "../ui/labelled-values";

// Characters that print nothing, or reorder the text around them: control and format
// characters (zero-width and bidi ones among them), line and paragraph separators, spaces
// other than the plain one, what Unicode says to ignore by default (variation selectors, the
// Hangul fillers), and the Braille blank.
const INVISIBLE =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000]/gu;

function codePoint(char: string): string {
  return `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

/**
 * A machine value with what would not show made visible, such as `signup⟨U+200B⟩` or a
 * trailing `⟨U+0020⟩`, so two values that look alike can be told apart.
 */
function revealInvisible(text: string): string {
  return text
    .replace(INVISIBLE, codePoint)
    .replace(/^ +| +$/g, (spaces) => spaces.replace(/ /g, codePoint));
}

/**
 * Source text, such as an HTML body, with every invisible character but the line break and the
 * tab shown as its code point: in source, a bidi override would make what is shown differ from
 * what is sent.
 */
function revealInvisibleInSource(text: string): string {
  return text.replace(INVISIBLE, (char) =>
    char === "\n" || char === "\r" || char === "\t" ? char : codePoint(char),
  );
}

/** JSON with the format and separator characters JSON leaves as they are written as escapes. */
export function revealJson(value: unknown): string {
  return (JSON.stringify(value, null, 2) ?? String(value)).replace(
    /[\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u${char.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
}

/**
 * Text the workflow's author or the user's app wrote (names, events, attributes, values,
 * addresses, subjects, bodies), which must never read as the dashboard's own words. The call
 * site says what the text stands among:
 *
 * - `among="dashboard-words"` (the default): in a sentence, on a node, in a panel, or in a page
 *   heading, where the dashboard's own words appear too. The text is tinted.
 * - `among="author-values"`: in a place that holds only author values and is labelled so, a
 *   table column under its header or a summary item's value. There the label marks it, and
 *   the text is plain. Outside such a place (`LabelledValues`) it is tinted all the same.
 *
 * React escapes it; it is never parsed as HTML. It is isolated for bidirectional text, so
 * it cannot reorder the words around it. `mono` is for machine values, such as event
 * and attribute names, and shows the characters that would not show, as does any value
 * with nothing to see; `block` is for
 * multi-line text, whose line breaks it keeps, and is always tinted. A `mono` block is
 * source, such as an HTML body: left to right, with every invisible character but line
 * breaks and tabs shown.
 */
export function AuthorText({
  children,
  among = "dashboard-words",
  mono = false,
  block = false,
  id,
  clamped,
}: {
  children: string;
  among?: "dashboard-words" | "author-values";
  mono?: boolean;
  block?: boolean;
  id?: string;
  /** For a block: whether it is cut to a few lines. */
  clamped?: boolean;
}) {
  const labelled = useInLabelledValues();
  const mark = among === "author-values" && labelled && !block ? "plain" : "tinted";
  const className = [
    "author-text",
    mono ? "author-text-mono" : "",
    block ? "author-text-block" : "",
  ]
    .filter(Boolean)
    .join(" ");
  // A value with nothing to see, such as a name of one space, would leave an empty place
  // (and an empty link), so it is shown as a machine value is.
  const blank = children.replace(INVISIBLE, "").trim() === "";
  const text =
    (mono && !block) || blank
      ? revealInvisible(children)
      : mono
        ? revealInvisibleInSource(children)
        : children;
  if (!block) {
    return (
      <bdi id={id} className={className} data-author-text={mark}>
        {text}
      </bdi>
    );
  }
  return (
    <div
      id={id}
      // Source reads left to right whatever it holds.
      dir={mono ? "ltr" : "auto"}
      className={className}
      data-author-text={mark}
      data-clamped={clamped === undefined ? undefined : String(clamped)}
    >
      {/* Clamped on an inner element: the tint's padding would show part of the next line. */}
      <span className="author-text-lines">{text}</span>
    </div>
  );
}

/**
 * A workflow, step or customer ID that stands alone: not in a sentence and not as a page
 * heading, where it is `AuthorText`. It is author text too, set apart by mono, with the
 * characters that would not show made visible, and isolated for bidirectional text.
 */
export function AuthorId({ children }: { children: string }) {
  return (
    <bdi className="author-id" data-author-id="">
      {revealInvisible(children)}
    </bdi>
  );
}

/**
 * A value as raw JSON, folded: a step or trigger this dashboard cannot show as fields,
 * or an event's properties.
 */
export function RawJson({ summary, value }: { summary: string; value: unknown }) {
  return (
    <details className="raw-json">
      <summary>{summary}</summary>
      <div className="raw-json-value" dir="auto">
        {revealJson(value)}
      </div>
    </details>
  );
}
