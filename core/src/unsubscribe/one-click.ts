// SPDX-License-Identifier: AGPL-3.0-only
import { CREDENTIAL_PREFIXES } from "../auth";
import { sha256Hex } from "../hash";
import type { IdGenerator, SendStream } from "../ports";

// RFC 8058 one-click unsubscribe for marketing mail (ADR 0024, ADR 0036). The
// link is `/u/:projectId/:messageId/:token`: IDs and a random token only, never
// an address or other personal data.

/** The route of the unsubscribe link: GET shows a page, POST unsubscribes. */
export const UNSUBSCRIBE_LINK_PATH = "/u/:projectId/:messageId/:token";

/** The route's fixed prefix, `/u`, from which the link and the rule that never rewrites it are built (#149). */
const UNSUBSCRIBE_PREFIX = UNSUBSCRIBE_LINK_PATH.slice(0, UNSUBSCRIBE_LINK_PATH.indexOf("/:"));

/**
 * A new unsubscribe token for one send attempt: 256 random bits behind a
 * credential prefix, so log redaction masks it (ADR 0032). Only marketing mail
 * carries one-click unsubscribe; transactional mail gets null.
 */
export function mintUnsubscribeToken(stream: SendStream, ids: IdGenerator): string | null {
  if (stream !== "marketing") return null;
  return `${CREDENTIAL_PREFIXES.unsubscribeToken}${ids.secret()}`;
}

/** The only form of an unsubscribe token that is stored. */
export function hashUnsubscribeToken(token: string): string {
  return sha256Hex(token);
}

/**
 * Whether a URL path on the app's host routes to the unsubscribe link, in any
 * spelling a server might route there: percent-encoded, repeated slashes, any
 * case. Mail must never rewrite such a link (ADR 0055).
 */
export function isUnsubscribePath(pathname: string): boolean {
  const path = pathname
    .replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\/+/g, "/")
    .toLowerCase();
  return path === UNSUBSCRIBE_PREFIX || path.startsWith(`${UNSUBSCRIBE_PREFIX}/`);
}

/** The HTTPS link a mail's `List-Unsubscribe` header points to. */
export function oneClickUnsubscribeUrl(
  origin: string,
  projectId: string,
  messageId: string,
  token: string,
): string {
  return `${origin}${UNSUBSCRIBE_PREFIX}/${encodeURIComponent(projectId)}/${encodeURIComponent(messageId)}/${token}`;
}

/** The two headers of RFC 8058 for `url`. */
export function listUnsubscribeHeaders(url: string): Readonly<Record<string, string>> {
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
