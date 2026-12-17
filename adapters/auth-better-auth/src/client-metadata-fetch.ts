// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "@customer-lite/core";
import { normalizedHost } from "./limit-keys";

// The transport `cimd()` fetches client metadata documents and their keys with
// (ADR 0051): the outbound-webhook SSRF rules over `fetch`, and the client
// authentication rules. `cimd()` itself enforces 5 KB, 5 seconds, status 200, a
// JSON content type, and `client_id` equal to the document's URL.

/** Why the transport refused a fetch; never shown to the client, which sees `invalid_client`. */
export class ClientMetadataFetchRefused extends Error {
  override name = "ClientMetadataFetchRefused";
}

/** An IPv4 or bracketed IPv6 literal: refused whatever its range, so no range table can be wrong. */
function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
}

/** The URL a fetch is for, or a refusal under the SSRF rules. */
function checkedUrl(input: RequestInfo | URL, ownHosts: readonly string[]): URL {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.protocol !== "https:") throw new ClientMetadataFetchRefused("not https");
  if (url.username || url.password) throw new ClientMetadataFetchRefused("credentials in URL");
  // A trailing dot names the same host.
  const host = normalizedHost(url.hostname);
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new ClientMetadataFetchRefused("localhost");
  }
  if (isIpLiteral(host)) throw new ClientMetadataFetchRefused("IP literal");
  if (ownHosts.includes(host)) throw new ClientMetadataFetchRefused("own host");
  return url;
}

/**
 * Refuses a body that is an object naming a client authentication we do not
 * accept (ADR 0051): only `none`, the default, and `private_key_jwt` with its
 * keys inline or at a `jwks_uri` on the document's own origin (scheme, host,
 * and port). Any other body passes: `cimd()` validates documents, and a key
 * set has no such fields. `cimd()` takes the method from the singular
 * `token_endpoint_auth_method`.
 */
function refuseUnacceptedClientAuthentication(url: URL, document: unknown): void {
  if (typeof document !== "object" || document === null) return;
  const { token_endpoint_auth_method: method, jwks_uri: jwksUri } = document as Record<
    string,
    unknown
  >;
  if (method === undefined || method === "none") return;
  if (method !== "private_key_jwt") {
    throw new ClientMetadataFetchRefused("unsupported client authentication");
  }
  if (jwksUri === undefined) return;
  if (typeof jwksUri !== "string" || new URL(jwksUri, url).origin !== url.origin) {
    throw new ClientMetadataFetchRefused("jwks_uri off the client's origin");
  }
}

/** cimd()'s limit on a document (and a key set), which the transport enforces too: it reads the body first. */
const MAX_BODY_BYTES = 5 * 1024;

/** The body, read up to the limit; null, its stream cancelled, when it is longer. */
async function boundedText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await response.body?.cancel();
    return null;
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * A `fetch` for `cimd()`: HTTPS only, no IP-literal hosts, none of our own
 * hosts, no redirects at all, and only documents whose client authentication
 * we accept. `network` is the platform's `fetch`, a stub in tests.
 */
export function createClientMetadataFetch(options: {
  ownHosts: readonly string[];
  network: typeof fetch;
}): typeof fetch {
  const ownHosts = options.ownHosts.map(normalizedHost);
  const transport = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = checkedUrl(input, ownHosts);
    // cimd() asks for redirect: "error", which workerd does not support.
    const response = await options.network(url.toString(), { ...init, redirect: "manual" });
    // A 304 answers cimd()'s revalidation of a cached document: no body, nothing to follow.
    if (response.status === 304) return response;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new ClientMetadataFetchRefused("redirect");
    }
    if (!response.ok) return response;
    // Read here, so never more than cimd()'s limit: a client_id is any HTTPS URL.
    const text = await boundedText(response);
    if (text === null) throw new ClientMetadataFetchRefused("too large");
    let document: unknown = null;
    try {
      document = JSON.parse(text);
    } catch {
      // cimd() refuses a body that is not JSON.
    }
    refuseUnacceptedClientAuthentication(url, document);
    // The body is decoded text now: its original length and encoding no longer describe it.
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(text, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      return await transport(input, init);
    } catch (error) {
      // The reason only, never the URL: the client sees invalid_client, the operator why.
      if (error instanceof ClientMetadataFetchRefused) {
        logError(`client metadata fetch refused: ${error.message}`);
      }
      throw error;
    }
  }) as typeof fetch;
}
