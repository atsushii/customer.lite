// SPDX-License-Identifier: AGPL-3.0-only
import { findTrackableLinks, type LinkOrigins } from "../tracking/rewrite";
import { readHttpUrl } from "../tracking/url";

// The `link.url` of a `message.clicked` event (ADR 0059): the clicked link's origin and path, as
// the message's version holds the link, found by the click's index with the link rules of the
// code that runs now. Never its query or fragment, where authors put tokens, personal values,
// and campaign parameters.

/** The longest `link.url` an event carries; a longer one is null, so every event stays small. */
export const MAX_WEBHOOK_LINK_URL_LENGTH = 2_048;

/**
 * The `link.url` of each link tracking rewrites in `html` (the send step's HTML as its version
 * holds it), by its index: its origin and path, or null when they are longer than
 * `MAX_WEBHOOK_LINK_URL_LENGTH`. Found once per version and step, for all its clicks.
 */
export function clickedLinkUrls(html: string, origins: LinkOrigins): Map<number, string | null> {
  const urls = new Map<number, string | null>();
  for (const link of findTrackableLinks(html, origins).links) {
    const read = readHttpUrl(link.url);
    const url = read.ok ? `${read.origin}${read.pathname}` : null;
    urls.set(link.index, url !== null && url.length <= MAX_WEBHOOK_LINK_URL_LENGTH ? url : null);
  }
  return urls;
}
