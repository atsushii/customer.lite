// SPDX-License-Identifier: AGPL-3.0-only
// Finds the `<a>` elements of an HTML document for link rewriting (ADR 0020).
// It follows the HTML tokenizer's rules for tags, attributes, comments, and
// raw-text elements closely enough that markup hidden in an attribute value, a
// comment, or a script is not taken for a link, and it reports where each
// `href` value is, so rewriting replaces that value and nothing else. It builds
// no tree and changes nothing; input it cannot read to the end yields fewer
// anchors, never a wrong one.
// The same reading finds where the open pixel goes (ADR 0046): before the last
// end of the body that is markup, never one in a comment or a script.

/** One `<a>` start tag that has an `href` attribute. */
export interface Anchor {
  /** The raw `href` value, character references not decoded; null for `href` without a value. */
  href: string | null;
  /** Where the value is in the document, its quotes included; equal when the attribute has no value. */
  hrefStart: number;
  hrefEnd: number;
  /** The names of the tag's attributes, in ASCII lower case. */
  attributes: ReadonlySet<string>;
  /** The element's text: the document up to `</a>`, the next `<a>`, or the end, without tags, comments, or raw text. */
  text: string;
}

interface Attribute {
  name: string;
  value: string | null;
  start: number;
  end: number;
}

interface Tag {
  name: string;
  attributes: Attribute[];
  /** The index after the tag's `>`. */
  end: number;
  /** Whether a `/` comes right before the `>`, outside an attribute value. */
  selfClosing: boolean;
}

/** Elements whose content is text up to their own end tag; markup inside is not markup. */
const RAW_TEXT_ELEMENTS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
]);

function isSpace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\f" || char === "\r";
}

function isAsciiLetter(char: string | undefined): boolean {
  return char !== undefined && /^[A-Za-z]$/.test(char);
}

/**
 * `text` without the HTML white space around it, or at one end, in linear time whatever spaces it
 * holds inside.
 */
export function trimSpace(text: string, at: "both" | "start" | "end" = "both"): string {
  let from = 0;
  let to = text.length;
  if (at !== "end") while (from < to && isSpace(text[from])) from += 1;
  if (at !== "start") while (to > from && isSpace(text[to - 1])) to -= 1;
  return text.slice(from, to);
}

/** ASCII lower case only, as HTML compares names: `toLowerCase` would also fold letters such as the Kelvin sign. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 32));
}

/** Reads a start or end tag whose name begins at `nameStart`; null when the document ends inside it. */
function readTag(html: string, nameStart: number): Tag | null {
  const length = html.length;
  let i = nameStart;
  while (i < length && !isSpace(html[i]) && html[i] !== "/" && html[i] !== ">") i += 1;
  const name = asciiLower(html.slice(nameStart, i));
  const attributes: Attribute[] = [];
  for (;;) {
    let slash = false;
    while (i < length && (isSpace(html[i]) || html[i] === "/")) {
      slash = html[i] === "/";
      i += 1;
    }
    if (i >= length) return null;
    if (html[i] === ">") return { name, attributes, end: i + 1, selfClosing: slash };
    // An attribute name: its first character whatever it is (even `=`), then up to a space, `/`, `>`, or `=`.
    const attributeStart = i;
    i += 1;
    while (
      i < length &&
      !isSpace(html[i]) &&
      html[i] !== "/" &&
      html[i] !== ">" &&
      html[i] !== "="
    ) {
      i += 1;
    }
    const attributeName = asciiLower(html.slice(attributeStart, i));
    while (i < length && isSpace(html[i])) i += 1;
    if (html[i] !== "=") {
      attributes.push({ name: attributeName, value: null, start: i, end: i });
      continue;
    }
    i += 1;
    while (i < length && isSpace(html[i])) i += 1;
    if (i >= length) return null;
    const quote = html[i];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      if (close === -1) return null;
      attributes.push({
        name: attributeName,
        value: html.slice(i + 1, close),
        start: i,
        end: close + 1,
      });
      i = close + 1;
    } else if (quote === ">") {
      attributes.push({ name: attributeName, value: null, start: i, end: i });
    } else {
      const valueStart = i;
      while (i < length && !isSpace(html[i]) && html[i] !== ">") i += 1;
      if (i >= length) return null;
      attributes.push({
        name: attributeName,
        value: html.slice(valueStart, i),
        start: valueStart,
        end: i,
      });
    }
  }
}

const COMMENT_CLOSE = /--!?>/g;

/**
 * The index after the comment that opens with `<!--` ending at `from`; -1 when
 * it never closes. One forward search, so a document of many comments is read
 * in linear time.
 */
function commentEnd(html: string, from: number): number {
  if (html[from] === ">") return from + 1;
  if (html.startsWith("->", from)) return from + 2;
  COMMENT_CLOSE.lastIndex = from;
  const close = COMMENT_CLOSE.exec(html);
  return close === null ? -1 : close.index + close[0].length;
}

/**
 * The index of the end tag that closes the raw-text element `name` opened
 * before `from`; the document's end when there is none. A script that holds
 * `<!--` may be in the tokenizer's escaped states, which this reader does not
 * follow, so the rest of the document is not read.
 */
function rawTextEnd(html: string, name: string, from: number): number {
  const closing = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
  closing.lastIndex = from;
  const end = closing.exec(html)?.index ?? html.length;
  if (name === "script" && html.slice(from, end).includes("<!--")) return html.length;
  return end;
}

/** Elements whose content is foreign (SVG, MathML): their links are not the HTML part's links (ADR 0055). */
const FOREIGN_ELEMENTS = new Set(["svg", "math"]);

/**
 * The index after the end tag that closes the foreign element `name` opened
 * before `from`, counting nested elements of the same name and reading tags,
 * comments, and CDATA sections as the tokenizer does; the document's end when
 * there is none.
 */
function foreignContentEnd(html: string, name: string, from: number): number {
  let depth = 1;
  let i = from;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const end = commentEnd(html, lt + 4);
      i = end === -1 ? html.length : end;
    } else if (html.startsWith("<![CDATA[", lt)) {
      const close = html.indexOf("]]>", lt + 9);
      i = close === -1 ? html.length : close + 3;
    } else if (
      html[lt + 1] === "!" ||
      html[lt + 1] === "?" ||
      (html[lt + 1] === "/" && !isAsciiLetter(html[lt + 2]))
    ) {
      // A bogus comment, as in the main loop: it ends at the next `>`.
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? html.length : gt + 1;
    } else if (html[lt + 1] === "/" || isAsciiLetter(html[lt + 1])) {
      const isEndTag = html[lt + 1] === "/";
      const tag = readTag(html, lt + (isEndTag ? 2 : 1));
      if (tag === null) break;
      i = tag.end;
      if (tag.name === name) {
        if (isEndTag) depth -= 1;
        else if (!tag.selfClosing) depth += 1;
        if (depth === 0) return tag.end;
      }
    } else {
      i = lt + 1;
    }
  }
  return html.length;
}

/** A start or end tag as the scan reads it: where its `<` is, its name, and its attributes. */
interface ScannedTag {
  start: number;
  isEndTag: boolean;
  tag: NonNullable<ReturnType<typeof readTag>>;
}

/**
 * Reads `html` as the tokenizer does, calling `onText` for each run of text,
 * `onTag` for each start and end tag, and `onComment` for each comment, and
 * skipping raw-text and foreign content. Returns where markup stops being read: the document's end, or the `<`
 * of what runs to the end unclosed (a tag, a comment, a raw-text or foreign
 * element, or `<plaintext>`). A raw-text or foreign element this reader does not
 * follow to its end (a script that holds `<!--`, an `<svg>` closed at the very
 * end) counts as unclosed, which only moves the answer earlier. One forward
 * pass, so the time is linear.
 */
function scan(
  html: string,
  onTag: (tag: ScannedTag) => void,
  onText: (from: number, to: number) => void = () => {},
  onComment: (from: number, to: number) => void = () => {},
): number {
  const length = html.length;
  let i = 0;
  while (i < length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      onText(i, length);
      break;
    }
    onText(i, lt);
    const next = html[lt + 1];
    if (next === "!" || next === "?" || (next === "/" && !isAsciiLetter(html[lt + 2]))) {
      // `</` at the end is text, but anything added after it would open a bogus comment.
      if (next === "/" && lt + 2 >= length) return lt;
      // A comment ends at `-->`; a bogus one (`<!x`, `<?`, `</` before anything but a
      // letter, which makes `</>` nothing) at the next `>`. One that never closes runs
      // to the end.
      const close = html.startsWith("<!--", lt)
        ? commentEnd(html, lt + 4)
        : html.indexOf(">", lt + 2) + 1;
      if (close <= 0) return lt;
      onComment(lt, close);
      i = close;
    } else if (next === "/" || isAsciiLetter(next)) {
      const isEndTag = next === "/";
      const tag = readTag(html, lt + (isEndTag ? 2 : 1));
      // The document ends inside a tag: nothing after `<` is text or markup.
      if (tag === null) return lt;
      i = tag.end;
      onTag({ start: lt, isEndTag, tag });
      if (!isEndTag && tag.name === "plaintext") {
        return lt;
      } else if (!isEndTag && RAW_TEXT_ELEMENTS.has(tag.name)) {
        i = rawTextEnd(html, tag.name, tag.end);
        if (i === length) return lt;
      } else if (!isEndTag && FOREIGN_ELEMENTS.has(tag.name) && !tag.selfClosing) {
        i = foreignContentEnd(html, tag.name, tag.end);
        if (i === length) return lt;
      }
    } else {
      // A `<` that opens nothing is text.
      onText(lt, lt + 1);
      i = lt + 1;
    }
  }
  return length;
}

/** The `<a>` elements of `html` that have an `href`, in document order. */
export function findAnchors(html: string): Anchor[] {
  const anchors: Anchor[] = [];
  let open: { anchor: Omit<Anchor, "text">; text: string[] } | null = null;
  const closeAnchor = (): void => {
    if (open !== null) anchors.push({ ...open.anchor, text: open.text.join("") });
    open = null;
  };
  scan(
    html,
    ({ isEndTag, tag }) => {
      if (tag.name !== "a") return;
      // A new `<a>` closes the one before it, as HTML parsers do.
      closeAnchor();
      const href = isEndTag ? undefined : tag.attributes.find((a) => a.name === "href");
      if (href !== undefined) {
        open = {
          anchor: {
            href: href.value,
            hrefStart: href.start,
            hrefEnd: href.end,
            attributes: new Set(tag.attributes.map((a) => a.name)),
          },
          text: [],
        };
      }
    },
    (from, to) => {
      if (open !== null && to > from) open.text.push(html.slice(from, to));
    },
  );
  closeAnchor();
  return anchors;
}

/** A stretch of a document that can hold text without changing the markup around it. */
export interface TextPlace {
  from: number;
  to: number;
  /** The attribute whose value it is, names in ASCII lower case; null for text between tags. */
  attribute: { element: string; name: string } | null;
}

/**
 * Elements beside which this reader, which builds no tree, does not prove where markup is: whether
 * a raw-text element in or after one switches the tokenizer depends on the tree (foreign content,
 * a `<select>`, a `<frameset>`, a `<template>`), on whether scripts run (`<noscript>`), or on the
 * mail client (raw text no email needs).
 */
const UNPROVABLE_ELEMENTS = new Set([
  ...FOREIGN_ELEMENTS,
  "select",
  "frameset",
  "template",
  "noscript",
  "plaintext",
  "textarea",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
]);

/** What `textPlaces` finds. */
export interface TextPlaces {
  /**
   * The places that hold text, in order: between tags, and in the quoted attribute values of start
   * tags. Names, unquoted values, comments, raw text, foreign content, and whatever the reader
   * does not read to its end are not among them.
   */
  places: TextPlace[];
  /**
   * The first thing that keeps the reader from proving the places: one of `UNPROVABLE_ELEMENTS`, or
   * an Outlook conditional comment whose markup may go on after it. Null when every place is proven.
   */
  unproven: { element: string } | { condition: string } | null;
}

/** A comment Outlook reads a condition in: at its start, or after a `<!--` in it. */
const CONDITION = /^<!(?:--)?\s*\[\s*if\b|<!--\s*\[\s*if\b/i;
/** A comment whose content Outlook alone reads. */
const DOWNLEVEL_HIDDEN = /^<!--\s*\[if[^\]]*\]>([\s\S]*)<!\[endif\]\s*-->$/i;
/** One that starts content Outlook may skip, and holds none itself. */
const DOWNLEVEL_REVEALED = /^<!(?:--\s*\[if[^\]]*\]>\s*(?:<!(?:--)?\s*)?--|\[if[^\]]*\])>$/i;

/**
 * Whether `comment` is no Outlook conditional comment, or one whose markup is sure to end in it, so
 * Outlook reads what follows as every other client does. It must hold no other condition, leave
 * nothing open, and have no element the reader cannot follow but a closed `<noscript>`, in which
 * mail templates put Outlook's settings.
 */
function conditionStaysInComment(comment: string): boolean {
  if (!CONDITION.test(comment) || DOWNLEVEL_REVEALED.test(comment)) return true;
  const content = DOWNLEVEL_HIDDEN.exec(comment)?.[1];
  // A `<` at its end would open a tag in what follows.
  if (content === undefined || content.endsWith("<") || /\[(?:end)?if\b/i.test(content)) {
    return false;
  }
  let followed = true;
  let noscripts = 0;
  const stopped = scan(content, ({ tag, isEndTag }) => {
    if (tag.name === "noscript") noscripts += isEndTag ? -1 : 1;
    else if (!isEndTag && UNPROVABLE_ELEMENTS.has(tag.name)) followed = false;
    if (noscripts < 0) followed = false;
  });
  return followed && noscripts === 0 && stopped === content.length;
}

export function textPlaces(html: string): TextPlaces {
  const places: TextPlace[] = [];
  let unproven: TextPlaces["unproven"] = null;
  scan(
    html,
    ({ tag, isEndTag }) => {
      if (isEndTag) return;
      if (UNPROVABLE_ELEMENTS.has(tag.name)) unproven ??= { element: tag.name };
      for (const { name, value, start, end } of tag.attributes) {
        if (value === null || (html[start] !== '"' && html[start] !== "'")) continue;
        places.push({
          from: start + 1,
          to: end - 1,
          attribute: { element: tag.name, name },
        });
      }
    },
    (from, to) => places.push({ from, to, attribute: null }),
    (from, to) => {
      if (!conditionStaysInComment(html.slice(from, to))) {
        unproven ??= { condition: html.slice(from, to) };
      }
    },
  );
  return { places, unproven };
}

/**
 * Where to put markup that must stay in the document's content: before the last
 * end tag `name` that is markup (never one inside a comment, a script, or an
 * attribute), or else before whatever runs unclosed to the end, or else at the end.
 */
export function beforeLastEndTag(html: string, name: string): number {
  let last = -1;
  const stopped = scan(html, ({ start, isEndTag, tag }) => {
    if (isEndTag && tag.name === name) last = start;
  });
  return last !== -1 ? last : stopped;
}

const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * The names HTML decodes even without their semicolon (the legacy names of the
 * HTML standard's table). Any other name without a semicolon stays as
 * written, so `&utm_medium=` is read as written.
 */
const LEGACY_NAMES = new Set(
  (
    "AElig AMP Aacute Acirc Agrave Aring Atilde Auml COPY Ccedil ETH Eacute Ecirc Egrave Euml GT " +
    "Iacute Icirc Igrave Iuml LT Ntilde Oacute Ocirc Ograve Oslash Otilde Ouml QUOT REG THORN " +
    "Uacute Ucirc Ugrave Uuml Yacute aacute acirc acute aelig agrave amp aring atilde auml brvbar " +
    "ccedil cedil cent copy curren deg divide eacute ecirc egrave eth euml frac12 frac14 frac34 gt " +
    "iacute icirc iexcl igrave iquest iuml laquo lt macr micro middot nbsp not ntilde oacute ocirc " +
    "ograve ordf ordm oslash otilde ouml para plusmn pound quot raquo reg sect shy sup1 sup2 sup3 " +
    "szlig thorn times uacute ucirc ugrave uml uuml yacute yen yuml"
  ).split(" "),
);

function namedReference(name: string): string | null {
  return Object.hasOwn(NAMED_REFERENCES, name) ? NAMED_REFERENCES[name]! : null;
}

function numericReference(digits: string): string | null {
  const code =
    digits[0] === "x" || digits[0] === "X" ? parseInt(digits.slice(1), 16) : parseInt(digits, 10);
  // Controls, the C1 range (which HTML remaps), surrogates, and anything past Unicode: not read.
  if (!(code >= 0x20 && code <= 0x10ffff)) return null;
  if ((code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)) return null;
  return String.fromCodePoint(code);
}

const REFERENCE = /&(?:#([xX][0-9A-Fa-f]+|[0-9]+);|([A-Za-z][A-Za-z0-9]*)(;|(?![A-Za-z0-9=]))|#)/g;

/**
 * An attribute value with its character references decoded, or null when it
 * holds a reference this reader does not decode exactly as HTML does: a named
 * reference other than `&amp;`, `&lt;`, `&gt;`, `&quot;`, and `&apos;`, a name
 * without its semicolon where HTML might still decode it, or a numeric
 * reference that is malformed or names a control or invalid character.
 * `&name=` and `&name` before a letter or digit stay as written, as HTML leaves
 * them in attributes (so `?a=1&copy=2` is read as written).
 */
export function decodeAttributeValue(value: string): string | null {
  let exact = true;
  const decoded = value.replace(
    REFERENCE,
    (match, digits?: string, name?: string, end?: string) => {
      // A name without its semicolon is HTML's reference only when it is a legacy name.
      if (digits === undefined && name !== undefined && end !== ";" && !LEGACY_NAMES.has(name)) {
        return match;
      }
      const char =
        digits !== undefined
          ? numericReference(digits)
          : name !== undefined && end === ";"
            ? namedReference(name)
            : null;
      if (char === null) exact = false;
      return char ?? match;
    },
  );
  return exact ? decoded : null;
}

/** Text content with the common character references decoded; any other reference stays as written. */
export function decodeText(text: string): string {
  return text.replace(REFERENCE, (match, digits?: string, name?: string, end?: string) => {
    if (digits !== undefined) return numericReference(digits) ?? match;
    if (name !== undefined && end === ";") {
      if (name === "nbsp") return " ";
      return namedReference(name) ?? match;
    }
    return match;
  });
}
