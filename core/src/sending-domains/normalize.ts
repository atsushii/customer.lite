// SPDX-License-Identifier: AGPL-3.0-only
// Sending domains are normalized where they enter the control plane (ADR 0034,
// ADR 0035): the WHATWG URL host parser applies the UTS 46 mapping (case,
// compatibility forms, full-width dots) and writes IDN labels as A-labels; a
// trailing dot is dropped. Every replica and every check compares that spelling.

// Core has no platform types (ADR 0018); URL is in every runtime we target (the
// WinterTC minimum common API). Only the host parser is used.
declare const URL: new (input: string) => { readonly hostname: string };

/** Characters that would make the URL parser read something other than a host (userinfo, port, path, escapes). */
const NOT_A_HOST = /[\s@:/\\?#%[\]]/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const MAX_DOMAIN_LENGTH = 253;

/**
 * The normal form of a sending domain, or null when `input` is not a domain
 * name of at least two labels: the URL parser refuses it, it is an IP address,
 * a label is not letters, digits, and inner hyphens of at most 63 characters,
 * an A-label is not one the parser would write, or it is longer than 253.
 */
export function normalizeSendingDomain(input: string): string | null {
  if (input === "" || NOT_A_HOST.test(input)) return null;
  let host: string;
  try {
    host = new URL(`http://${input}`).hostname;
  } catch {
    return null;
  }
  const domain = host.endsWith(".") ? host.slice(0, -1) : host;
  const labels = domain.split(".");
  if (labels.length < 2 || domain.length > MAX_DOMAIN_LENGTH) return null;
  // An all-numeric last label is an IPv4 address to the parser.
  if (/^[0-9]+$/.test(labels.at(-1)!)) return null;
  return labels.every((l) => LABEL.test(l) && isWellFormedALabel(l)) ? domain : null;
}

/** A URL's scheme and `//`, such as `https://`. */
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * The sending domain a person or an assistant typed, as `sendingDomains.add` reads it (ADR 0039's
 * amendment of 2026-11-29 on the actions), in the normal form of `normalizeSendingDomain`, or null when no domain
 * is left: surrounding spaces, a URL's scheme, path, query, fragment, and port, and everything up
 * to the last `@` of an address are dropped, so `jane@example.com`, `https://Example.com/pricing`,
 * and `example.com.` are all `example.com`. The host is kept whole: a subdomain is a sending domain
 * of its own, never reduced to its parent.
 */
export function sendingDomainOfInput(input: string): string | null {
  let host = input.trim().replace(URL_SCHEME, "");
  host = host.slice(0, host.search(/[/?#]|$/));
  host = host.slice(host.lastIndexOf("@") + 1).replace(/:\d*$/, "");
  return normalizeSendingDomain(host);
}

/**
 * `address` with its domain in the normal form of `normalizeSendingDomain`, or
 * null when its domain is not a sending domain. The local part is kept as written.
 */
export function normalizeSenderAddress(address: string): string | null {
  const at = address.lastIndexOf("@");
  const domain = senderDomain(address);
  return at < 1 || domain === null ? null : `${address.slice(0, at)}@${domain}`;
}

/** The normal form of `address`'s domain, or null when it is not a sending domain. */
export function senderDomain(address: string): string | null {
  return normalizeSendingDomain(address.slice(address.lastIndexOf("@") + 1));
}

/**
 * The URL parser passes `xn--` labels through unchecked, so an A-label must
 * decode, and the parser must write its decoded form back as the same label.
 */
function isWellFormedALabel(label: string): boolean {
  if (!label.startsWith("xn--")) return true;
  const unicode = punycodeDecode(label.slice(4));
  if (unicode === null || Array.from(unicode).every((c) => c.charCodeAt(0) < 128)) return false;
  try {
    return new URL(`http://${unicode}.invalid`).hostname === `${label}.invalid`;
  } catch {
    return false;
  }
}

// RFC 3492, section 6.2, with the parameters of section 5. Used only to check A-labels.
const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;

function adapt(delta: number, numPoints: number, firstTime: boolean): number {
  let d = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digitValue(c: number): number {
  if (c >= 48 && c <= 57) return c - 22; // 0-9 → 26-35
  if (c >= 97 && c <= 122) return c - 97; // a-z → 0-25
  return BASE;
}

function punycodeDecode(input: string): string | null {
  const split = input.lastIndexOf("-");
  const output = split > 0 ? Array.from(input.slice(0, split), (c) => c.codePointAt(0)!) : [];
  let n = 128;
  let i = 0;
  let bias = 72;
  for (let pos = split > 0 ? split + 1 : 0; pos < input.length;) {
    const oldI = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (pos >= input.length) return null;
      const digit = digitValue(input.charCodeAt(pos++));
      if (digit >= BASE) return null;
      i += digit * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
      if (i > 0x10ffff * 64) return null;
    }
    bias = adapt(i - oldI, output.length + 1, oldI === 0);
    n += Math.floor(i / (output.length + 1));
    i %= output.length + 1;
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}
