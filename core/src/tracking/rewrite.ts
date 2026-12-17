// SPDX-License-Identifier: AGPL-3.0-only
import { withTagsAsText } from "../templates/render";
import { isUnsubscribePath } from "../unsubscribe/one-click";
import { TrackingSettingError } from "./setting-error";
import {
  decodeAttributeValue,
  decodeText,
  findAnchors,
  trimSpace,
  type Anchor,
} from "./html-links";
import { clickUrl } from "./routes";
import { assertTokenIds, MAX_LINK_INDEX, signClickToken, type TrackingKeyRing } from "./token";
import { MAX_TRACKED_URL_LENGTH, readHttpUrl, readOrigin, type HttpUrl } from "./url";

// Link rewriting for click tracking (ADR 0020, ADR 0055): each `<a href>` of
// the HTML part that points to an http(s) URL becomes a `/c/<token>` link on
// the tracking origin, unless a rule below says to leave it. A link is
// rewritten only when its URL is read without doubt; everything else stays
// exactly as written. Only the HTML part is rewritten: the text part shows
// every URL to its reader, and the headers (`List-Unsubscribe` among them)
// pass through untouched.

/** At most this many links of one message are rewritten; later ones are left as they are. */
export const MAX_TRACKED_LINKS = 100;

/** Why a link is left as the author wrote it. */
export type LinkSkipReason =
  /** Not an absolute http(s) URL: `mailto:`, `tel:`, a fragment, a relative URL, a template tag. */
  | "not_http"
  /** A URL, or a character reference in it, that different parsers could read differently. */
  | "ambiguous_href"
  | "url_too_long"
  /** The author marked the link `data-cl-no-track`. */
  | "opted_out"
  | "unsubscribe_link"
  | "already_tracked"
  | "url_holds_address"
  | "link_text_is_url"
  /** After the first `MAX_TRACKED_LINKS` rewritten, or numbered above `MAX_LINK_INDEX`. */
  | "too_many_links";

/**
 * A link that is rewritten. `index` is its position among all `<a>` elements
 * of the document that have an `href`, whatever the href holds and whatever
 * the rules decide, so neither a rule nor a template tag renumbers the other
 * links: no tag adds or removes an anchor (ADR 0055, ADR 0072).
 */
export interface TrackableLink {
  index: number;
  url: string;
}

export interface SkippedLink {
  reason: LinkSkipReason;
  index: number;
  /** The link's URL when its href reads as an http(s) URL; null otherwise. */
  url: string | null;
}

declare const linkOriginsBrand: unique symbol;

/** The origins the link rules compare a link against, read once from configuration by `linkOrigins`. */
export interface LinkOrigins {
  readonly [linkOriginsBrand]: true;
  /** The host of the one-click unsubscribe links (`APP_ORIGIN`, ADR 0036), without a trailing dot. */
  readonly appHost: string;
  /** The origin of `/c/<token>` links (`TRACKING_ORIGIN`); null while tracking is off. */
  readonly trackingOrigin: string | null;
  /** The tracking origin's host, without a trailing dot; null while tracking is off. */
  readonly trackingHost: string | null;
}

/** A host name as servers route it: `app.example.` and `app.example` are one host. */
function routedHost(hostname: string): string {
  return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
}

/**
 * Reads the origins the link rules need. Throws when either is not exactly an
 * http(s) origin, or when the tracking origin is on the app's host, which
 * must never serve tracked links (ADR 0020, ADR 0055). `linkTracking` also
 * refuses the API's and MCP's hosts, which it is given.
 */
export function linkOrigins<T extends string | null>(origins: {
  appOrigin: string;
  trackingOrigin: T;
}): LinkOrigins & { readonly trackingOrigin: T } {
  const appHost = routedHost(readOrigin("the app origin", origins.appOrigin).hostname);
  const trackingHost =
    origins.trackingOrigin === null
      ? null
      : routedHost(readOrigin("the tracking origin", origins.trackingOrigin).hostname);
  if (trackingHost === appHost) {
    throw new TrackingSettingError(
      "TRACKING_ORIGIN",
      "must be on a host of its own, not the app, API, or MCP host",
    );
  }
  return { appHost, trackingOrigin: origins.trackingOrigin, trackingHost } as LinkOrigins & {
    readonly trackingOrigin: T;
  };
}

interface CandidateLink {
  url: HttpUrl;
  anchor: Anchor;
}

/** Characters after a URL or domain in text that are not part of it. */
const TRAILING_PUNCTUATION = new Set([...")>]}\"'\u201d\u2019.,;:!?"]);

/**
 * Rule: a link whose visible text is itself a URL or a domain name is not
 * rewritten (the maintainer's decision of 2026-11-22). Text that shows one
 * address over a link to another is what phishing mail looks like, and the
 * tracking link would make every such link look that way. `text` is the
 * link's text content.
 */
export function linkTextIsUrl(text: string): boolean {
  const shown = text
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .trim();
  // Brackets around it and punctuation after it are not part of what it shows.
  const visible = shown.replace(/^[(<[{"'\u201c\u2018]+/u, "");
  let end = visible.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(visible[end - 1]!)) end -= 1;
  return /^(?:https?:\/\/\S+|www\.\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[/?#:]\S*)?)$/iu.test(
    visible.slice(0, end),
  );
}

/** The most characters of a link's text, as the HTML writes it, that decide whether it is a URL. */
const JUDGED_TEXT_CHARACTERS = 4_000;

/**
 * `linkTextIsUrl` for the link's text as the HTML writes it, judged on its start, so a long one
 * costs no more: a text that starts as a URL is one, and so, to be safe, is one whose start shows
 * nothing but brackets and quotes.
 */
function rawTextIsUrl(raw: string): boolean {
  const text = trimSpace(raw);
  if (text.length <= JUDGED_TEXT_CHARACTERS) return linkTextIsUrl(decodeText(text));
  const start = decodeText(text.slice(0, JUDGED_TEXT_CHARACTERS).replace(/&[^&;]*$/, ""));
  return (
    linkTextIsUrl(start) || /^[\s\u00ad\u200b-\u200d\u2060\ufeff(<[{"'\u201c\u2018]*$/.test(start)
  );
}

/**
 * Whether `url` holds something shaped like an email address, percent-encoded
 * (even more than once) or not, with any domain, an internationalized one
 * included.
 */
function holdsEmailAddress(url: string): boolean {
  let decoded = url;
  for (let pass = 0; pass < 3; pass += 1) {
    decoded = decoded.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  }
  return /[^/?#&=@\s]@[^\s/?#&=@.]+(?:\.[^\s/?#&=@.]+)+/.test(decoded);
}

/**
 * The rules that leave a link with a readable http(s) URL as it is, in the
 * order they are checked. Removing an entry turns that rule off.
 */
const LINK_RULES: readonly {
  reason: LinkSkipReason;
  applies: (link: CandidateLink, origins: LinkOrigins) => boolean;
}[] = [
  { reason: "opted_out", applies: ({ anchor }) => anchor.attributes.has("data-cl-no-track") },
  // Any scheme or port: a server on the app's host may route all of them to `/u/`.
  {
    reason: "unsubscribe_link",
    applies: ({ url }, o) =>
      routedHost(url.hostname) === o.appHost && isUnsubscribePath(url.pathname),
  },
  {
    reason: "already_tracked",
    applies: ({ url }, o) => routedHost(url.hostname) === o.trackingHost,
  },
  // No address may enter a token, and so the tracker's request URL (ADR 0032).
  { reason: "url_holds_address", applies: ({ url }) => holdsEmailAddress(url.url) },
  { reason: "link_text_is_url", applies: ({ anchor }) => rawTextIsUrl(anchor.text) },
];

/**
 * The longest `href`, as the HTML writes it, that is read, so a long one costs no more. A URL a
 * token may hold is this long only when its character references are padded (`&#x00002F;`).
 */
const MAX_READ_HREF_CHARACTERS = 10 * MAX_TRACKED_URL_LENGTH;

/** The URL an anchor's `href` names, as a mail client would read it, or why it is not a link URL. */
function readHref(
  href: string | null,
): { ok: true; url: HttpUrl } | { ok: false; reason: LinkSkipReason } {
  if (href === null) return { ok: false, reason: "not_http" };
  const written = trimSpace(href);
  if (written.length > MAX_READ_HREF_CHARACTERS) {
    return { ok: false, reason: /^https?:/i.test(written) ? "url_too_long" : "not_http" };
  }
  const decoded = decodeAttributeValue(href);
  if (decoded === null) {
    return { ok: false, reason: /^\s*https?:/i.test(href) ? "ambiguous_href" : "not_http" };
  }
  const reading = readHttpUrl(trimSpace(decoded));
  return reading.ok ? { ok: true, url: reading } : reading;
}

interface Placement {
  link: TrackableLink;
  hrefStart: number;
  hrefEnd: number;
}

function placeLinks(
  html: string,
  origins: LinkOrigins,
): { placements: Placement[]; skipped: SkippedLink[] } {
  const placements: Placement[] = [];
  const skipped: SkippedLink[] = [];
  findAnchors(html).forEach((anchor, index) => {
    const href = readHref(anchor.href);
    if (!href.ok) {
      skipped.push({ reason: href.reason, index, url: null });
      return;
    }
    const url = href.url.url;
    const rule = LINK_RULES.find((r) => r.applies({ url: href.url, anchor }, origins));
    if (rule !== undefined) {
      skipped.push({ reason: rule.reason, index, url });
    } else if (placements.length >= MAX_TRACKED_LINKS || index > MAX_LINK_INDEX) {
      skipped.push({ reason: "too_many_links", index, url });
    } else {
      placements.push({
        link: { index, url },
        hrefStart: anchor.hrefStart,
        hrefEnd: anchor.hrefEnd,
      });
    }
  });
  return { placements, skipped };
}

/**
 * The links of `html` that tracking rewrites, and the links it leaves with the
 * rule that leaves each. Reports list a step's links with it, so a click's
 * `link_index` finds its URL in the version's HTML and nothing is stored per
 * link (ADR 0055); `html` is the send step's HTML as the version holds it.
 * Its tags are read as text (`withTagsAsText`), and `rewriteTrackedLinks` is given it with its
 * variables filled in (ADR 0072): no tag adds markup, so both number the links the same. The tags
 * read percent-encoded here, so a rule may decide otherwise for a filled-in copy. With no tracking origin,
 * the `already_tracked` rule matches nothing and the numbering is the same.
 */
export function findTrackableLinks(
  html: string,
  origins: LinkOrigins,
): { links: TrackableLink[]; skipped: SkippedLink[] } {
  const { placements, skipped } = placeLinks(withTagsAsText(html), origins);
  return { links: placements.map((p) => p.link), skipped };
}

/** The parts of an outgoing email rewriting needs: only `html` is read and changed; any other field passes through. */
export interface TrackableEmail {
  text: string;
  html?: string;
}

declare const linkTrackingBrand: unique symbol;

/** The installation's configuration for rewriting links, read once by `linkTracking`. */
export interface LinkTracking {
  readonly [linkTrackingBrand]: true;
  readonly keys: TrackingKeyRing;
  readonly origins: LinkOrigins & { readonly trackingOrigin: string };
}

/**
 * Reads the configuration for rewriting links; throws as `linkOrigins` does, and a
 * `TrackingSettingError` when the tracking origin is on the host of the app or of any of
 * `otherServedOrigins` (the API's and MCP's), with any port or a trailing dot: tracked links are
 * served on a host of their own (ADR 0020, ADR 0055). Every target's composition root calls this,
 * so none can forget the rule. `otherServedOrigins` must be origins the root has already read and
 * accepted; a malformed one throws a plain `Error`, a bug of the caller rather than a setting.
 */
export function linkTracking(config: {
  keys: TrackingKeyRing;
  trackingOrigin: string;
  appOrigin: string;
  otherServedOrigins: readonly string[];
}): LinkTracking {
  const origins = linkOrigins(config);
  const servedHosts = config.otherServedOrigins.map((origin) =>
    routedHost(readOrigin("a served origin", origin).hostname),
  );
  if (servedHosts.includes(origins.trackingHost!)) {
    throw new TrackingSettingError(
      "TRACKING_ORIGIN",
      "must be on a host of its own, not the app, API, or MCP host",
    );
  }
  return { keys: config.keys, origins } as LinkTracking;
}

/** Which message the links belong to: the IDs its tokens carry. */
export interface TrackedMessage {
  projectId: string;
  messageId: string;
}

/**
 * Rewrites the links of one message's HTML part into signed `/c/<token>` links
 * and returns the email with only `html` changed, and within it only the
 * `href` values of the rewritten links. The text part and the headers
 * (`List-Unsubscribe` among them) are never changed. An email without an HTML
 * part comes back as it is.
 *
 * `email.html` must be the send step's HTML as the version holds it, with its variables filled
 * in (ADR 0072) and before anything else is added to it (the open pixel, the decoy link), so links are
 * numbered as reports number them. Throws, before any work, when a message ID
 * is not a generated ID; the caller then sends the message untracked
 * (ADR 0055: rewriting never fails a send).
 */
export function rewriteTrackedLinks<E extends TrackableEmail>(
  email: E,
  tracking: LinkTracking,
  message: TrackedMessage,
): { email: E; links: TrackableLink[]; skipped: SkippedLink[] } {
  assertTokenIds(message);
  if (email.html === undefined) return { email, links: [], skipped: [] };
  const { placements, skipped } = placeLinks(email.html, tracking.origins);
  let html = "";
  let from = 0;
  for (const { link, hrefStart, hrefEnd } of placements) {
    const token = signClickToken(tracking.keys, {
      projectId: message.projectId,
      messageId: message.messageId,
      linkIndex: link.index,
      url: link.url,
    });
    // An origin and a token hold nothing that needs escaping in a double-quoted attribute.
    html += `${email.html.slice(from, hrefStart)}"${clickUrl(tracking.origins.trackingOrigin, token)}"`;
    from = hrefEnd;
  }
  html += email.html.slice(from);
  return { email: { ...email, html }, links: placements.map((p) => p.link), skipped };
}
