// SPDX-License-Identifier: AGPL-3.0-only
// The tracker's routes (ADR 0020, ADR 0046). Each accepts only its own type of
// token, and the URLs built here are the only ones that point to them.

export const CLICK_PATH = "/c/:token";
export const OPEN_PATH = "/o/:token";

/** The route's fixed prefix, `/c/`, from which tracked links are built and the tracker reads them (#149). */
export const CLICK_PATH_PREFIX = CLICK_PATH.slice(0, CLICK_PATH.indexOf(":"));

/** The tracked link that replaces a link's href. The origin and the token hold nothing that needs escaping. */
export function clickUrl(trackingOrigin: string, token: string): string {
  return `${trackingOrigin}${CLICK_PATH_PREFIX}${token}`;
}

/** The pixel route's fixed prefix, `/o/`. */
export const OPEN_PATH_PREFIX = OPEN_PATH.slice(0, OPEN_PATH.indexOf(":"));

/** The open pixel's URL. The origin and the token hold nothing that needs escaping. */
export function openUrl(trackingOrigin: string, token: string): string {
  return `${trackingOrigin}${OPEN_PATH_PREFIX}${token}`;
}
