// SPDX-License-Identifier: AGPL-3.0-only
import { readWebhookUrl, type OutboundHttp } from "@customer-lite/core";

// OutboundHttp on Workers (ADR 0059): the platform's fetch, which the `api` Worker's
// `global_fetch_strictly_public` flag sends out as a public request, through the zone's WAF and
// access rules, even to a host on the installation's own zone.

/** Cloudflare's own answer when it cannot resolve or reach a host (ADR 0059, 2026-11-25). */
const CLOUDFLARE_UNREACHABLE = 530;

/** How long a receiver has to answer one request. */
export const OUTBOUND_HTTP_TIMEOUT_MS = 10_000;

export interface FetchOutboundHttpOptions {
  /** The installation's own hosts (`webhookOwnHosts`), which no request may go to. */
  ownHosts: readonly string[];
  /** The platform's fetch when unset; a stand-in in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createFetchOutboundHttp(options: FetchOutboundHttpOptions): OutboundHttp {
  const network = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? OUTBOUND_HTTP_TIMEOUT_MS;
  return {
    async post({ url, headers, body }) {
      // Every attempt checks the URL again, so nothing goes where `create` would refuse.
      const read = readWebhookUrl(url, options.ownHosts);
      if (!read.ok) return { status: null, errorClass: "url_refused" };
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const response = await network(read.url, {
          method: "POST",
          headers,
          body,
          redirect: "manual",
          signal,
        });
        // Never read: a receiver's answer is its status alone.
        await response.body?.cancel().catch(() => {});
        if (response.status === CLOUDFLARE_UNREACHABLE) {
          return { status: null, errorClass: "network" };
        }
        return { status: response.status, errorClass: null };
      } catch {
        // Only the class: the error's text can hold the URL (ADR 0032).
        return { status: null, errorClass: signal.aborted ? "timeout" : "network" };
      }
    },
  };
}
