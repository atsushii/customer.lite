// SPDX-License-Identifier: AGPL-3.0-only
import { MAX_TRACKED_URL_LENGTH, readHttpUrl } from "../tracking/url";

// The URL rule of a webhook endpoint (ADR 0059): one function, which `create` and `update` call
// and every delivery attempt calls again, so nothing can send to a URL `create` would refuse.
// It reads the URL with the same parser as tracked links, which refuses ambiguous URLs.

/** The longest URL an endpoint may have. */
export const MAX_WEBHOOK_URL_LENGTH = MAX_TRACKED_URL_LENGTH;

export type WebhookUrlRefusal =
  "not_https" | "not_plain" | "too_long" | "port" | "localhost" | "ip_literal" | "own_host";

const MESSAGES: Record<WebhookUrlRefusal, string> = {
  not_https: "must be an absolute https: URL",
  not_plain:
    "must be a plain URL: no user name or password, and no space, control character, or backslash",
  too_long: `must be at most ${MAX_WEBHOOK_URL_LENGTH} characters`,
  port: "must use the default https port",
  localhost: "must not point to localhost",
  ip_literal: "must name a host by its domain name, not an IP address",
  own_host: "must not point to this installation's own app, API, MCP, or tracking host",
};

/** A host as compared: lower case, without one trailing dot, which names the same host. */
const normalizedHost = (host: string) => host.toLowerCase().replace(/\.$/, "");

const isUnder = (host: string, parent: string) => host === parent || host.endsWith(`.${parent}`);

/** An IPv4 address as the parser writes one (it also reads `2130706433` and `0x7f.1` so), or a bracketed IPv6 address. */
const isIpLiteral = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");

export type WebhookUrlReading =
  { ok: true; url: string } | { ok: false; reason: WebhookUrlRefusal; message: string };

/**
 * Reads `value` as an endpoint URL: `https:` on the default port, with no user information, whose
 * host is not `localhost` or under it, not an IP literal, and not one of `ownHosts` (the hosts of
 * APP_ORIGIN, API_ORIGIN, MCP_ORIGIN, and TRACKING_ORIGIN), compared after normalisation. Taken, it
 * gives the URL in the form the parser writes, which is what is stored and sent to.
 */
export function readWebhookUrl(value: string, ownHosts: readonly string[]): WebhookUrlReading {
  const refuse = (reason: WebhookUrlRefusal): WebhookUrlReading => ({
    ok: false,
    reason,
    message: MESSAGES[reason],
  });
  const read = readHttpUrl(value);
  if (!read.ok) {
    if (read.reason === "not_http") return refuse("not_https");
    return refuse(read.reason === "url_too_long" ? "too_long" : "not_plain");
  }
  if (!read.url.startsWith("https:")) return refuse("not_https");
  if (read.origin !== `https://${read.hostname}`) return refuse("port");
  const host = normalizedHost(read.hostname);
  // An empty label (`a..b`, or a second trailing dot) names no host, and would dodge the checks below.
  if (host.split(".").includes("")) return refuse("not_plain");
  if (isUnder(host, "localhost")) return refuse("localhost");
  if (isIpLiteral(host)) return refuse("ip_literal");
  // Only the exact hosts: a developer's own receiver on another subdomain of the same apex, or on
  // workers.dev, is allowed, and global_fetch_strictly_public sends to it as to any public host.
  if (ownHosts.some((own) => normalizedHost(own) === host)) return refuse("own_host");
  return { ok: true, url: read.url };
}
