// SPDX-License-Identifier: AGPL-3.0-only
// The URLs click tracking signs and redirects to (ADR 0020). One reader, used
// when a link is rewritten, when a token is signed, and when a token is verified,
// so the three cannot disagree about what a destination is.

// Core has no platform types (ADR 0018); URL is in every runtime we target (the
// WinterTC minimum common API).
declare const URL: new (input: string) => {
  readonly href: string;
  readonly origin: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly pathname: string;
  readonly hostname: string;
};

/** The longest URL a tracked link may point to; a longer one is left untracked. */
export const MAX_TRACKED_URL_LENGTH = 2000;

/** An http(s) URL as `readHttpUrl` read it, with the parts the link rules compare. */
export interface HttpUrl {
  /** The whole URL in the form the parser writes: what a token holds. */
  url: string;
  origin: string;
  hostname: string;
  pathname: string;
}

export type HttpUrlReading =
  ({ ok: true } & HttpUrl) | { ok: false; reason: "not_http" | "ambiguous_href" | "url_too_long" };

/** Characters no destination may hold: controls, spaces, and the backslash, which URL parsers read as a slash. */
// eslint-disable-next-line no-control-regex
const UNSAFE_IN_URL = /[\u0000- \u007f\\]/;

/**
 * Reads `value` as an absolute `http:` or `https:` URL and returns it in the
 * form the URL parser writes (lower-case scheme and host, percent-encoded,
 * ASCII). Refused: any other scheme or a relative URL (`not_http`); a URL the
 * parser refuses, one with a user name or password (even empty ones), one whose
 * host is not a plain domain name or IP address, or one with a control
 * character, a space, or a backslash, which parsers read differently
 * (`ambiguous_href`); and one longer than `MAX_TRACKED_URL_LENGTH`
 * (`url_too_long`).
 */
export function readHttpUrl(value: string): HttpUrlReading {
  if (!/^https?:\/\//i.test(value)) return { ok: false, reason: "not_http" };
  if (UNSAFE_IN_URL.test(value)) return { ok: false, reason: "ambiguous_href" };
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: "ambiguous_href" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "not_http" };
  }
  if (parsed.username !== "" || parsed.password !== "" || hasUserinfoMarker(value)) {
    return { ok: false, reason: "ambiguous_href" };
  }
  if (!PLAIN_HOST.test(parsed.hostname)) return { ok: false, reason: "ambiguous_href" };
  if (parsed.href.length > MAX_TRACKED_URL_LENGTH) return { ok: false, reason: "url_too_long" };
  return {
    ok: true,
    url: parsed.href,
    origin: parsed.origin,
    hostname: parsed.hostname,
    pathname: parsed.pathname,
  };
}

/** A domain name, an IPv4 address, or a bracketed IPv6 address: the parser also lets through hosts with quotes and other marks. */
const PLAIN_HOST = /^(?:[a-z0-9_.-]+|\[[0-9a-f:.]+\])$/;

/** Whether the authority of `value` has an `@`, which the parser drops when the user name is empty. */
function hasUserinfoMarker(value: string): boolean {
  const authority = /^[a-z]+:\/\/([^/?#]*)/i.exec(value)?.[1] ?? "";
  return authority.includes("@");
}

/** Whether `url` is an http(s) URL already in the form `readHttpUrl` writes: the only form a token may hold. */
export function isTrackableUrl(url: string): boolean {
  const reading = readHttpUrl(url);
  return reading.ok && reading.url === url;
}

/** `origin` read as exactly an http(s) origin (scheme, host, optional port; no path, query, or fragment); otherwise throws. */
export function readOrigin(name: string, origin: string): HttpUrl {
  const reading = readHttpUrl(origin);
  if (!reading.ok || reading.origin !== origin) {
    throw new Error(`${name} must be an http(s) origin without a path`);
  }
  return reading;
}
