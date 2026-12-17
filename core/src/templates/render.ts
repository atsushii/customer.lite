// SPDX-License-Identifier: AGPL-3.0-only
import {
  decodeAttributeValue,
  textPlaces,
  trimSpace,
  type TextPlaces,
} from "../tracking/html-links";
import {
  MAX_ATTRIBUTE_KEY_CHARACTERS,
  MAX_SUBJECT_CHARACTERS,
  NOT_ONE_LINE_CHARACTERS,
} from "../text";

// The template language of send steps (ADR 0072): a small subset of Liquid's output tags. A tag
// is `{{`, then anything up to the next `}}` with no brace outside a quoted string. It holds a
// customer or event variable, optionally with `| default: "…"`, or a quoted string, which is
// output as written. Everything outside a tag, `{% %}` tags included, is sent as written. Every
// scan below moves forward only, so rendering and checking are linear in the text's length.

/** A flat attribute or property value, as customers and events hold them. */
type TemplateValue = string | number | boolean | null;
type TemplateValues = Readonly<Record<string, TemplateValue>>;

/** A part of a send step's content, named as the step's field. */
export type TemplatePart = "subject" | "body" | "html";

/** A send step's content, as written. */
export interface TemplateContent {
  subject: string;
  body: string;
  html?: string | undefined;
}

/** What the variables are filled in from: a customer (real or a sample) and the run's trigger event. */
export interface TemplateData {
  customer: { id: string | null; email: string | null; attributes: TemplateValues };
  /** The trigger event's properties; null when there is no event, so `event.*` is empty. */
  event: TemplateValues | null;
}

/** How a variable was filled in: by its value, by its `default`, or with nothing. */
export type TemplateVariableState = "filled" | "default" | "empty";

/** Half-open UTF-16 offsets in the submitted field, before rendering. */
interface TemplateLocation {
  part: TemplatePart;
  start: number;
  end: number;
}

export interface TemplateVariable {
  locations?: TemplateLocation[];
  /** The variable in its canonical spelling: `customer.first_name`, `customer["first name"]`. */
  expression: string;
  parts: TemplatePart[];
  /** The least filled of its places, so one empty place shows. */
  state: TemplateVariableState;
}

/** A tag that a save refuses, which rendering leaves as written. */
export interface TemplateProblem {
  locations?: TemplateLocation[];
  part: TemplatePart;
  /** Null for a problem of the whole HTML field or the count of remaining tag problems. */
  tag: string | null;
  reason: string;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string | null;
  variables: TemplateVariable[];
  problems: TemplateProblem[];
}

/** An email that is not rendered: the part that would be longer than `MAX_FILLED_CHARACTERS`. */
export interface OversizedEmail {
  oversized: TemplatePart;
}

/** The most output tags one part may have. */
export const MAX_TEMPLATE_TAGS = 200;

/**
 * The longest a part may be as filled in, escaping included: five times the longest one as
 * written. What rendering and then tracking a part cost is in proportion to it, which leaves a
 * Workers isolate's 128 MB room for the rest of the store's work.
 */
export const MAX_FILLED_CHARACTERS = 500_000;

/** The most problems of one part that are reported one by one; what is left is one more, or their count. */
export const MAX_TEMPLATE_PROBLEMS = 5;

type Expression =
  | { kind: "literal"; value: string }
  | { kind: "variable"; object: "customer" | "event"; key: string; fallback: string | null };

interface Tag {
  source: string;
  parsed: Expression | { kind: "invalid"; reason: string };
}

/** A `{{` that no `}}` closes, as its first characters; the text itself stays in the text pieces. */
interface Unclosed {
  unclosed: string;
}

/** How many characters of a tag, or of a name in it, a problem shows. */
const SHOWN_CHARACTERS = 60;

/**
 * Characters that show as nothing or as a plain space, reorder the text around them, or are not
 * text: the dashboard's set for author text, and lone surrogates.
 */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000]/gu;

/** `text` as a problem shows it: its start, with each hidden character as its code point. */
const shown = (text: string) =>
  (text.length <= SHOWN_CHARACTERS ? text : `${cut(text, SHOWN_CHARACTERS)}…`).replace(
    HIDDEN,
    (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );

/** The first `max` characters of `text`, never cut in a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

const isSpace = (c: string | undefined) =>
  c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v";
const isQuote = (c: string | undefined) => c === '"' || c === "'";
const isNameStart = (c: string | undefined) =>
  c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_");
const isNamePart = (c: string | undefined) =>
  isNameStart(c) || c === "-" || (c !== undefined && c >= "0" && c <= "9");

/** Whether `key` can be written after a dot: letters, digits, `_` and `-`, not starting with a digit or ending with `-`. */
function isPlainName(key: string): boolean {
  if (!isNameStart(key[0]) || key.endsWith("-")) return false;
  for (let k = 1; k < key.length; k += 1) if (!isNamePart(key[k])) return false;
  return true;
}

/**
 * Splits `text` into the text between tags and the tags, in order, and marks the first `{{` that
 * is not closed, a mistyped tag a save refuses.
 */
function scan(text: string): (string | Tag | Unclosed)[] {
  const pieces: (string | Tag | Unclosed)[] = [];
  let written = 0;
  let search = 0;
  let unclosed = false;
  for (;;) {
    const start = text.indexOf("{{", search);
    if (start < 0) break;
    const found = tagAt(text, start);
    if ("resume" in found) {
      if (found.unclosed && !unclosed) {
        unclosed = true;
        if (start > written) pieces.push(text.slice(written, start));
        written = start;
        pieces.push({ unclosed: text.slice(start, found.resume) });
      }
      search = found.resume;
      continue;
    }
    search = found.end;
    const content = text.slice(start + 2, found.end - 2);
    if (content.trim() === "") continue; // An empty tag is text.
    if (start > written) pieces.push(text.slice(written, start));
    pieces.push({ source: text.slice(start, found.end), parsed: parse(content) });
    written = found.end;
  }
  if (written < text.length) pieces.push(text.slice(written));
  return pieces;
}

/**
 * The tag that starts at `start`, the index of a `{{`: its end after the `}}`, or where to look
 * for the next `{{` when there is none. A quoted string runs to its closing quote, or stops short
 * of a `}`, so `{{ "{{" }}` is one tag.
 */
function tagAt(
  text: string,
  start: number,
): { end: number } | { resume: number; unclosed: boolean } {
  let k = start + 2;
  while (k < text.length) {
    const c = text[k];
    if (isQuote(c)) {
      k += 1;
      while (k < text.length && text[k] !== c && text[k] !== "}") k += 1;
      if (text[k] === c) k += 1;
    } else if (c === "{") {
      // Not a tag. Resume one before this brace, so a `{{` that starts there (as in `{{{`) or at
      // this brace is found next. Only `{{{` is not an unclosed `{{`.
      return { resume: k - 1, unclosed: k !== start + 2 };
    } else if (c === "}") {
      return text[k + 1] === "}" ? { end: k + 2 } : { resume: k + 1, unclosed: true };
    } else {
      k += 1;
    }
  }
  return { resume: text.length, unclosed: true };
}

const NOT_AN_EXPRESSION =
  'not a valid expression: write customer.KEY, event.KEY, or a quoted string, optionally with | default: "…", in plain quotes and spaces';
const DEFAULT_TAKES_A_STRING =
  'default takes a quoted string in plain quotes (not &quot; or curly quotes), such as | default: "there"';
const NOT_CLOSED = "a quoted string is not closed, or holds a }, which it cannot";
const TAG_NOT_CLOSED =
  'this {{ is not closed by }} (a quoted string in a tag cannot hold a }): close the tag, or write {{ "{{" }} for a literal {{';
const TRIPLE_BRACES =
  "{{{ }}} is not a tag here: drop the third brace (values are HTML-escaped in html), or write a space between it and the tag for a literal brace";

/** Parses what is between a tag's braces. */
function parse(content: string): Tag["parsed"] {
  let k = 0;
  const skipSpace = () => {
    while (isSpace(content[k])) k += 1;
  };
  const name = (): string | null => {
    if (!isNameStart(content[k])) return null;
    const from = k;
    while (isNamePart(content[k])) k += 1;
    return content.slice(from, k);
  };
  /** A quoted string at `k`: its value, or null when it is not closed. */
  const quoted = (): string | null => {
    const quote = content[k];
    const close = content.indexOf(quote!, k + 1);
    if (close < 0) return null;
    const value = content.slice(k + 1, close);
    k = close + 1;
    return value;
  };
  const invalid = (reason: string) => ({ kind: "invalid" as const, reason });

  skipSpace();
  if (isQuote(content[k])) {
    const value = quoted();
    if (value === null) return invalid(NOT_CLOSED);
    skipSpace();
    if (k === content.length) return { kind: "literal", value };
    return invalid(
      content[k] === "|"
        ? "default applies to a variable, not to a quoted string"
        : NOT_AN_EXPRESSION,
    );
  }
  const object = name();
  if (object === null) return invalid(NOT_AN_EXPRESSION);
  if (object !== "customer" && object !== "event") {
    return invalid(
      content[k] === "." || content[k] === "["
        ? `"${shown(object)}" is not an object: a variable starts with customer. or event.`
        : `"${shown(object)}" is not a variable: write customer.${shown(object)} or event.${shown(object)}`,
    );
  }
  let key: string | null;
  if (content[k] === ".") {
    k += 1;
    key = name();
    if (key === null) {
      const from = k;
      while (k < content.length && !isSpace(content[k]) && !".[]|:".includes(content[k]!)) k += 1;
      const written = content.slice(from, k);
      return invalid(
        written === ""
          ? NOT_AN_EXPRESSION
          : `a key that is not a plain name needs brackets, such as ${object}["${shown(written)}"]`,
      );
    }
    // So Liquid's white space control, `-}}`, never reads as part of a key.
    if (key.endsWith("-")) {
      return invalid(`a key that ends with - needs brackets: ${object}["${shown(key)}"]`);
    }
  } else if (content[k] === "[") {
    k += 1;
    skipSpace();
    if (!isQuote(content[k])) return invalid(NOT_AN_EXPRESSION);
    key = quoted();
    if (key === null) return invalid(NOT_CLOSED);
    skipSpace();
    if (content[k] !== "]") return invalid(NOT_AN_EXPRESSION);
    k += 1;
  } else {
    return invalid(`"${object}" needs a key, such as ${object}.first_name`);
  }
  if (key.length < 1 || key.length > MAX_ATTRIBUTE_KEY_CHARACTERS) {
    return invalid(`a key has 1 to ${MAX_ATTRIBUTE_KEY_CHARACTERS} characters`);
  }
  if (content[k] === "." || content[k] === "[") {
    return invalid(`attributes and event properties are flat: write one key, as in ${object}.KEY`);
  }
  skipSpace();
  if (k === content.length) return { kind: "variable", object, key, fallback: null };
  if (content[k] !== "|") return invalid(NOT_AN_EXPRESSION);
  k += 1;
  skipSpace();
  const filter = name();
  if (filter !== "default") {
    return invalid(
      `the only filter is default${filter === null ? "" : `; "${shown(filter)}" is not supported`}`,
    );
  }
  skipSpace();
  if (content[k] !== ":") return invalid(DEFAULT_TAKES_A_STRING);
  k += 1;
  skipSpace();
  if (!isQuote(content[k])) return invalid(DEFAULT_TAKES_A_STRING);
  const fallback = quoted();
  if (fallback === null) return invalid(NOT_CLOSED);
  skipSpace();
  if (k !== content.length) return invalid(NOT_AN_EXPRESSION);
  return { kind: "variable", object, key, fallback };
}

/** The variable's canonical spelling, which `variables` reports. */
function spelling(object: string, key: string): string {
  if (isPlainName(key)) return `${object}.${key}`;
  return key.includes('"') ? `${object}['${key}']` : `${object}["${key}"]`;
}

/** The variable's value; undefined when absent. Only own properties are read. */
function lookup(
  data: TemplateData,
  object: "customer" | "event",
  key: string,
): TemplateValue | undefined {
  if (object === "customer") {
    // Reserved: an attribute named email or id cannot be read in a template.
    if (key === "email") return data.customer.email;
    if (key === "id") return data.customer.id;
    return Object.hasOwn(data.customer.attributes, key) ? data.customer.attributes[key] : undefined;
  }
  return data.event !== null && Object.hasOwn(data.event, key) ? data.event[key] : undefined;
}

// Enough for the places a tag may be in html: text and quoted attribute values (`textPlaces`).
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

// Controls but tab, LF and CR, which a mail provider may refuse or a mail client act on.
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

// What `singleLineText` refuses in a subject as written: line breaks, controls, and bidi characters.
const NOT_ONE_LINE = new RegExp(`[${NOT_ONE_LINE_CHARACTERS}]`, "g");

/** The subject as filled in, on one line and at most 998 characters, never cut in a surrogate pair. */
function oneLineSubject(subject: string): string {
  return cut(subject.replace(NOT_ONE_LINE, " "), MAX_SUBJECT_CHARACTERS);
}

/** The quoted attributes a tag may be in: URLs, as `element attribute`, and text, on any element. */
const URL_ATTRIBUTES = ["a href", "img src"] as const;
const TEXT_ATTRIBUTES = ["alt", "title", "aria-label", "width", "height"] as const;

/** Where a tag may be in html, as problems, descriptions, and docs say it. */
export const TAG_PLACES = `text between tags, or in a quoted ${[
  ...URL_ATTRIBUTES.map((a) => a.replace(/^(\S+) (\S+)$/, "$2 of <$1>")),
  ...TEXT_ATTRIBUTES.slice(0, -1),
].join(", ")}, or ${TEXT_ATTRIBUTES.at(-1)} attribute`;

const MISPLACED = `in html, a tag goes in ${TAG_PLACES}; not in another attribute, a comment (Outlook's conditional ones included), <title>, <style>, or <script>`;
const unprovenMarkup = (unproven: NonNullable<TextPlaces["unproven"]>) =>
  "element" in unproven
    ? `this HTML holds <${unproven.element}>, which mail clients read differently, so none of its {{ }} tags can be filled in safely. Remove <${unproven.element}>, or the {{ }} tags`
    : `this HTML holds the conditional comment ${shown(unproven.condition)}, whose content Outlook may read on past its end, so none of its {{ }} tags can be filled in safely. For Outlook-only content, end the comment with <![endif]-->. Inside it, finish every tag and quoted value, close any <style>, <script>, <title> or <noscript>, and remove inner HTML comments and nested conditions. Remove unsupported elements: <svg>, <math>, <select>, <template>, <textarea>, <frameset>, <plaintext>, <xmp>, <iframe>, <noembed> and <noframes>. Or remove the conditional comment or replace the {{ }} tags with fixed text`;
const UNSAFE_URL =
  "without its tags, this URL is a javascript:, vbscript: or data: URL, or its scheme cannot be read: start it with https:// or with the tag, and write character references only after the first / or ?";
const TOO_MANY_TAGS = `a field may have at most ${MAX_TEMPLATE_TAGS} tags`;

/** A tag as both a save and rendering see it: the expression to fill in, or why it stays as written. */
type CheckedTag =
  | { source: string; expression: Expression }
  /**
   * `problem` is null for the tags after the first one past the limit, which is reported once. A problem of the whole HTML field has no `tag`.
   * An unclosed `{{` has no source, since its text is in the text pieces, and names itself in `tag`.
   */
  | {
      source: string;
      expression: null;
      problem: string | null;
      tag: string | null;
      range?: { from: number; to: number };
    };

/** A tag left as written, and how a problem shows it: null for a problem of the whole part. */
const refused = (
  source: string,
  problem: string | null,
  tag: string | null = source,
): Extract<CheckedTag, { expression: null }> => ({
  source,
  expression: null,
  problem,
  tag: tag === null ? null : shown(tag),
});

/** A URL attribute of an html part that holds tags: its text, and its tags by piece, in order. */
type UrlValue = (string | number)[];

interface CheckedPart {
  pieces: (string | CheckedTag)[];
  /** The URL attributes of an html part that hold tags to fill in. */
  urls: UrlValue[];
}

/**
 * The text and tags of `text`, each tag checked: one walk that the save check and rendering share,
 * so a save refuses exactly what rendering leaves as written.
 */
function checkPart(text: string, part: TemplatePart): CheckedPart {
  const pieces = expressionPieces(text);
  return part === "html" ? checkHtml(pieces) : { pieces, urls: [] };
}

/** The text and tags of `text`, each tag checked wherever it is. */
function expressionPieces(text: string): (string | CheckedTag)[] {
  let tags = 0;
  /** The literal `{` open so far, which a `}` after a tag may close, as in `{"n":{{ event.n }}}`. */
  let open = 0;
  const pieces = scan(text);
  return pieces.map((piece, i) => {
    if (typeof piece === "string") {
      for (const c of piece) {
        if (c === "{") open += 1;
        else if (c === "}") open = Math.max(0, open - 1);
      }
      return piece;
    }
    if ("unclosed" in piece) {
      return {
        ...refused("", TAG_NOT_CLOSED, piece.unclosed),
        range: { from: 0, to: piece.unclosed.length },
      };
    }
    tags += 1;
    if (tags > MAX_TEMPLATE_TAGS) {
      return refused(piece.source, tags === MAX_TEMPLATE_TAGS + 1 ? TOO_MANY_TAGS : null);
    }
    if (piece.parsed.kind === "invalid") return refused(piece.source, piece.parsed.reason);
    // Handlebars' {{{ }}}, or a mistyped half of it, reads as a tag beside braces, which would
    // reach every recipient.
    const before = pieces[i - 1];
    const after = pieces[i + 1];
    const opens = typeof before === "string" && before.endsWith("{");
    const closes = typeof after === "string" && after.startsWith("}");
    if (opens || (closes && open === 0)) {
      return {
        ...refused(
          piece.source,
          TRIPLE_BRACES,
          `${opens ? "{" : ""}${piece.source}${closes ? "}" : ""}`,
        ),
        range: { from: opens ? -1 : 0, to: piece.source.length + (closes ? 1 : 0) },
      };
    }
    return { source: piece.source, expression: piece.parsed };
  });
}

const isListed = (list: readonly string[], name: string) => list.includes(name);

/**
 * Leaves as written each tag of an html part that is not in text or in an attribute it may be in,
 * where an escaped value changes no markup, and every tag of one whose markup the reader does not
 * prove. So every filled-in copy has the version's links in the version's order, which click
 * reports rely on (ADR 0055).
 */
function checkHtml(pieces: (string | CheckedTag)[]): CheckedPart {
  const spans: { piece: number; from: number; to: number }[] = [];
  let html = "";
  pieces.forEach((piece, i) => {
    const from = html.length;
    html += typeof piece === "string" ? piece : asText(piece);
    if (typeof piece !== "string" && piece.expression !== null) {
      spans.push({ piece: i, from, to: html.length });
    }
  });
  if (spans.length === 0) return { pieces, urls: [] };
  const checked = [...pieces];
  const refuse = (piece: number, problem: string | null, scope: "tag" | "field" = "tag") => {
    const { source } = pieces[piece] as CheckedTag;
    checked[piece] = refused(source, problem, scope === "field" ? null : source);
  };
  const { places, unproven } = textPlaces(html);
  if (unproven !== null) {
    // Once, and naming no tag: it is the html that cannot hold tags, not a tag that is misplaced.
    spans.forEach(({ piece }, i) =>
      refuse(piece, i === 0 ? unprovenMarkup(unproven) : null, "field"),
    );
    return { pieces: checked, urls: [] };
  }
  const urls: UrlValue[] = [];
  let s = 0;
  for (const { from, to, attribute } of places) {
    for (; s < spans.length && spans[s]!.from < from; s += 1) refuse(spans[s]!.piece, MISPLACED);
    const inside: typeof spans = [];
    for (; s < spans.length && spans[s]!.to <= to; s += 1) inside.push(spans[s]!);
    if (attribute === null) {
      // A value after a `<` could open a tag.
      for (const span of inside) if (html[span.from - 1] === "<") refuse(span.piece, MISPLACED);
    } else if (isListed(URL_ATTRIBUTES, `${attribute.element} ${attribute.name}`)) {
      if (inside.length === 0) continue;
      const url: UrlValue = [];
      let at = from;
      for (const span of inside) {
        url.push(html.slice(at, span.from), span.piece);
        at = span.to;
      }
      url.push(html.slice(at, to));
      const written = url.filter((piece) => typeof piece === "string");
      if (opensNoScript(written)) urls.push(url);
      else for (const span of inside) refuse(span.piece, UNSAFE_URL);
    } else if (!isListed(TEXT_ATTRIBUTES, attribute.name)) {
      for (const span of inside) refuse(span.piece, MISPLACED);
    }
  }
  for (; s < spans.length; s += 1) refuse(spans[s]!.piece, MISPLACED);
  return { pieces: checked, urls };
}

/** A tag as html text: its source, escaped as a value is when it can be filled in. */
const asText = (tag: CheckedTag) => (tag.expression === null ? tag.source : escapeHtml(tag.source));

const SCRIPT_SCHEME = /^(?:javascript|vbscript|data):/i;

/** The most characters of a URL attribute value that decide whether it may be a script URL. */
const JUDGED_URL_CHARACTERS = 2_000;

/**
 * Whether the URL attribute value that `parts` make, as it is in the html, is surely not a
 * `javascript:`, `vbscript:` or `data:` URL. One whose scheme or first `/`, `?` or `#` comes only
 * after a character reference this reader does not decode exactly as HTML does may be, so it is
 * not; nor is a longer one than is judged with none of them in the part that is.
 */
function opensNoScript(parts: Iterable<string>): boolean {
  let raw = "";
  for (const part of parts) {
    raw += part.slice(0, JUDGED_URL_CHARACTERS + 1 - raw.length);
    if (raw.length > JUDGED_URL_CHARACTERS) break;
  }
  if (/^[a-z0-9+.-]*[:/?#]/i.test(raw)) return !SCRIPT_SCHEME.test(raw);
  const whole = raw.length <= JUDGED_URL_CHARACTERS;
  // A character reference the cut may have split is left out.
  const url = decodeAttributeValue(
    whole ? raw : raw.slice(0, JUDGED_URL_CHARACTERS).replace(/&[^&;]*$/, ""),
  );
  if (url === null) return false;
  // As the URL standard reads it: no leading controls or spaces, and no tabs or line breaks anywhere.
  let start = 0;
  while (start < url.length && url.charCodeAt(start) <= 0x20) start += 1;
  const read = url.slice(start).replace(/[\t\n\r]/g, "");
  return (whole || /[:/?#]/.test(read)) && !SCRIPT_SCHEME.test(read);
}

const STATE_RANK: Record<TemplateVariableState, number> = { filled: 0, default: 1, empty: 2 };

/**
 * The tags of `text` a save refuses, and a part with more than 200 tags, in order: each distinct
 * problem once, the first few, then how many more there are.
 */
export function templateProblems(
  text: string,
  part: TemplatePart,
): Omit<TemplateProblem, "part">[] {
  return fewProblems(checkPart(text, part).pieces);
}

function fewProblems(
  pieces: readonly (string | CheckedTag)[],
  locateIn?: TemplatePart,
): Omit<TemplateProblem, "part">[] {
  const distinct = new Map<string, Omit<TemplateProblem, "part">>();
  let offset = 0;
  for (const piece of pieces) {
    const start = offset;
    if (locateIn !== undefined)
      offset += typeof piece === "string" ? piece.length : piece.source.length;
    if (typeof piece === "string" || piece.expression !== null || piece.problem === null) continue;
    const key = `${piece.tag}\n${piece.problem}`;
    const problem = distinct.get(key) ?? { tag: piece.tag, reason: piece.problem };
    if (locateIn !== undefined && piece.tag !== null) {
      (problem.locations ??= []).push({
        part: locateIn,
        start: start + (piece.range?.from ?? 0),
        end: start + (piece.range?.to ?? piece.source.length),
      });
    }
    distinct.set(key, problem);
  }
  const problems = [...distinct.values()];
  const more = problems.length - MAX_TEMPLATE_PROBLEMS;
  if (more <= 1) return problems;
  return [
    ...problems.slice(0, MAX_TEMPLATE_PROBLEMS),
    { tag: null, reason: `${more} more problems in this field` },
  ];
}

/**
 * Fills in a send step's content for one customer and event (ADR 0072): the same inputs always
 * give the same email. Everything a tag outputs is HTML-escaped in `html`, and only there, and the
 * subject stays one line of at most 998 characters. No tag outputs a lone surrogate or a control
 * character but tab, LF and CR, and in a URL a value's spaces are `%20`. A part that would be longer
 * than `MAX_FILLED_CHARACTERS` is not made, and neither is the email. A tag that cannot be filled
 * in, and every tag after a part's 200th, is left as written and reported in `problems`. The text
 * part is the step's `body`, named `text` as the outgoing email names it. An `html` that is only white space
 * as filled in is null, as a step without one: it would hide the text part behind a blank email.
 */
export function renderEmail(
  content: TemplateContent,
  data: TemplateData,
  { includeLocations = false }: { includeLocations?: boolean } = {},
): RenderedEmail | OversizedEmail {
  const variables = new Map<string, TemplateVariable>();
  const problems: TemplateProblem[] = [];

  /** What a tag outputs, not yet escaped, and how its variable was filled in. */
  const evaluate = (expression: Expression): Output => {
    if (expression.kind === "literal") return { value: expression.value, state: "filled" };
    const value = lookup(data, expression.object, expression.key);
    const absent = value === undefined || value === null || value === false || value === "";
    if (absent && expression.fallback !== null) {
      return { value: expression.fallback, state: "default" };
    }
    const filled = value === undefined || value === null ? "" : String(value);
    return { value: filled, state: filled === "" ? "empty" : "filled" };
  };

  /** The part as filled in; null as soon as it is too long. A value is copied only when it is written. */
  const fill = (part: TemplatePart, text: string): string | null => {
    const { pieces, urls } = checkPart(text, part);
    const outputs = pieces.map((piece) =>
      typeof piece === "string" || piece.expression === null ? null : evaluate(piece.expression),
    );
    const inUrls = new Map<number, (value: string) => string>();
    for (const url of urls) fillUrl(url, outputs, inUrls);
    let out = "";
    let offset = 0;
    for (const [i, piece] of pieces.entries()) {
      const start = offset;
      if (includeLocations)
        offset += typeof piece === "string" ? piece.length : piece.source.length;
      if (typeof piece === "string") out += piece;
      else if (piece.expression === null) out += piece.source;
      else {
        const { value, state } = outputs[i]!;
        if (part === "subject") {
          // Its own rule makes spaces of controls, so it stays one line. What is past its cut is
          // left out.
          if (out.length < MAX_SUBJECT_CHARACTERS) out += value.toWellFormed();
        } else if (part === "body") {
          out += clean(value);
        } else {
          // Quoted strings and defaults are escaped too, so no tag adds markup.
          out += escapeHtml(inUrls.get(i)?.(value) ?? clean(value));
        }
        if (piece.expression.kind === "variable") {
          const variable = report(part, piece.expression, state);
          if (includeLocations) (variable.locations ??= []).push({ part, start, end: offset });
        }
      }
      if (part !== "subject" && out.length > MAX_FILLED_CHARACTERS) return null;
    }
    problems.push(
      ...fewProblems(pieces, includeLocations ? part : undefined).map((problem) => ({
        part,
        ...problem,
      })),
    );
    return out;
  };

  const report = (
    part: TemplatePart,
    { object, key }: Extract<Expression, { kind: "variable" }>,
    state: TemplateVariableState,
  ) => {
    const spelled = spelling(object, key);
    const seen = variables.get(spelled);
    if (seen === undefined) {
      const variable: TemplateVariable = { expression: spelled, parts: [part], state };
      variables.set(spelled, variable);
      return variable;
    } else {
      if (!seen.parts.includes(part)) seen.parts.push(part);
      if (STATE_RANK[state] > STATE_RANK[seen.state]) seen.state = state;
      return seen;
    }
  };

  const subject = fill("subject", content.subject) ?? "";
  const text = fill("body", content.body);
  if (text === null) return { oversized: "body" };
  const html = content.html === undefined ? "" : fill("html", content.html);
  if (html === null) return { oversized: "html" };
  return {
    subject: oneLineSubject(subject),
    text,
    html: html.trim() === "" ? null : html,
    variables: [...variables.values()],
    problems,
  };
}

interface Output {
  value: string;
  state: TemplateVariableState;
}

/** `value` as a tag outputs it. */
const clean = (value: string) => value.toWellFormed().replace(CONTROLS, "");

/**
 * Decides how `url` is filled in: in `inUrls`, how each of its tags writes its value, with `%20`
 * for spaces but the white space around the whole URL, which a URL parser drops. Its outputs are
 * emptied when it may be a script URL: without its tags, it runs nothing. It is judged escaped, as
 * a mail client reads it.
 */
function fillUrl(
  url: UrlValue,
  outputs: (Output | null)[],
  inUrls: Map<number, (value: string) => string>,
): void {
  const isBlank = (piece: string | number) =>
    trimSpace(typeof piece === "string" ? piece : clean(outputs[piece]!.value)) === "";
  // The pieces up to the first that is not blank, and from the last.
  let first = 0;
  while (first < url.length - 1 && isBlank(url[first]!)) first += 1;
  let last = url.length - 1;
  while (last > 0 && isBlank(url[last]!)) last -= 1;
  url.forEach((piece, i) => {
    if (typeof piece === "string") return;
    inUrls.set(piece, (value) => {
      let written = clean(value);
      if (i <= first) written = trimSpace(written, "start");
      if (i >= last) written = trimSpace(written, "end");
      return written.split(" ").join("%20");
    });
  });
  if (opensNoScript(escapedPieces(url, outputs, inUrls))) return;
  for (const piece of url) {
    if (typeof piece === "number") outputs[piece] = { value: "", state: "empty" };
  }
}

/** The pieces of `url` as the html holds them, each made only when it is read. */
function* escapedPieces(
  url: UrlValue,
  outputs: (Output | null)[],
  inUrls: Map<number, (value: string) => string>,
): Generator<string> {
  for (const piece of url) {
    yield typeof piece === "string" ? piece : escapeHtml(inUrls.get(piece)!(outputs[piece]!.value));
  }
}

/**
 * `html` with each tag that would be filled in written as its own source, percent-encoded: the tags
 * and attributes every filled-in copy has, whatever the data. Links are numbered on it, so a
 * version's links have the indexes they have in every email sent from it (ADR 0055, ADR 0072). A
 * URL's origin and path still read as written. Outside a URL a tag has a space on each side, so link
 * text that holds one does not read as a URL, which only some filled-in copies may show.
 */
export function withTagsAsText(html: string): string {
  const { pieces, urls } = checkPart(html, "html");
  const inUrl = new Set(urls.flat());
  return pieces
    .map((piece, i) => {
      if (typeof piece === "string") return piece;
      if (piece.expression === null) return piece.source;
      const text = percentEncode(piece.source);
      return inUrl.has(i) ? text : ` ${text} `;
    })
    .join("");
}

/** `text` with every ASCII character but unreserved ones percent-encoded. */
function percentEncode(text: string): string {
  const hex = (c: string) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");
  return text.replace(/[^A-Za-z0-9._~\u{80}-\u{10ffff}-]/gu, (c) => `%${hex(c)}`);
}
