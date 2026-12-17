// SPDX-License-Identifier: AGPL-3.0-only
/** What the list says after a domain's page removed it: the page navigates there with it. */
export interface RemovedNotice {
  removed: string;
}

/** The Sending domains page, under Settings (ADR 0039). */
export const SENDING_DOMAINS_PATH = "/settings/sending-domains";

/** A sending domain's page, which the navigation marks as Sending domains. */
export function sendingDomainPath(domainId: string): string {
  return `${SENDING_DOMAINS_PATH}/${encodeURIComponent(domainId)}`;
}
