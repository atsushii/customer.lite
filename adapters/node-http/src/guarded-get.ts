// SPDX-License-Identifier: AGPL-3.0-only
import { createPinnedFetch } from "./pinned-fetch";

// The GET Better Auth's CIMD fetch runs on, on Node (ADR 0079 decision 20, ADR 0051): the
// `network` of the auth adapter's client metadata transport. It goes over the resolver-pinned
// network, follows no redirect, and reads at most cimd()'s limit of a body before handing it on.

/**
 * cimd()'s limit on a client metadata document, as the auth adapter's transport enforces it
 * (adapters/auth-better-auth/src/client-metadata-fetch.ts): 5 KB.
 */
export const CLIENT_METADATA_MAX_BYTES = 5 * 1024;

/** How long the whole GET may take, body included, when the caller sets no shorter limit. */
const GUARDED_GET_TIMEOUT_MS = 10_000;

/** Statuses whose response has no body. */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

export interface GuardedGetOptions {
  /** The resolver-pinned network (`createPinnedFetch`) when unset; a stand-in in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Refused: a body over the limit. No URL in it: it can reach a log (ADR 0032). */
export class ResponseTooLarge extends Error {
  override name = "ResponseTooLarge";
}

/** The body's bytes, read up to the limit; throws, the stream cancelled, past it. */
async function boundedBytes(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > CLIENT_METADATA_MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new ResponseTooLarge("response too large");
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const bytes = new Uint8Array(CLIENT_METADATA_MAX_BYTES);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes.slice(0, length);
    if (length + value.byteLength > CLIENT_METADATA_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new ResponseTooLarge("response too large");
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
}

/**
 * A `fetch` that only GETs: over the pinned network, a redirect answered with its own 3xx, and the
 * body read in full, up to `CLIENT_METADATA_MAX_BYTES`, before the response is handed back.
 */
export function createGuardedGet(options: GuardedGetOptions = {}): typeof fetch {
  const network = options.fetch ?? createPinnedFetch();
  const timeoutMs = options.timeoutMs ?? GUARDED_GET_TIMEOUT_MS;
  return (async (input: unknown, init: RequestInit = {}) => {
    if (typeof input !== "string" && !(input instanceof URL)) {
      throw new TypeError("the guarded GET takes a URL");
    }
    if ((init.method ?? "GET").toUpperCase() !== "GET" || init.body != null) {
      throw new TypeError("the guarded GET only GETs");
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const response = await network(input, { ...init, method: "GET", redirect: "manual", signal });
    const bytes = await boundedBytes(response);
    // The body is decoded bytes now: its original length and encoding no longer describe it.
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(NULL_BODY_STATUSES.has(response.status) ? null : bytes, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }) as typeof fetch;
}
