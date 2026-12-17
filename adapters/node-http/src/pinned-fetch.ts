// SPDX-License-Identifier: AGPL-3.0-only
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";
import { isGloballyReachable } from "./address-policy";

// The resolver-pinned network under outbound HTTP on Node (ADR 0079 decision 20). Each new
// connection resolves its host once, refuses it unless every address is globally reachable, and
// connects to the address it checked, so a rebinding answer cannot move it. The URL's host stays
// the Host header and the TLS server name. Its own dispatcher, so no proxy variable or global
// dispatcher applies, and no redirect is ever followed.

/** Every address `hostname` resolves to. */
export type Resolve = (hostname: string) => Promise<readonly string[]>;

/** Opens the socket to an address already checked: undici's connector, a stand-in in tests. */
export type OpenSocket = buildConnector.connector;

/** How long a connection, a response's headers, and a pause in its body may each take. */
const SOCKET_TIMEOUT_MS = 10_000;

export interface PinnedFetchOptions {
  /** `createSystemResolve()` when unset. */
  resolve?: Resolve;
  /** undici's own connector when unset. */
  openSocket?: OpenSocket;
}

/** Refused before any socket opened: an address outbound HTTP may not reach. */
export class AddressRefused extends Error {
  override name = "AddressRefused";
}

/** How long one DNS query may take, and how many times it is sent. */
const DNS_TIMEOUT_MS = 2_000;
const DNS_TRIES = 2;

/**
 * The system's DNS servers through c-ares, with a timeout: A and AAAA records, never `/etc/hosts`.
 * Not `dns.lookup`, whose `getaddrinfo` has no timeout and holds a thread of libuv's small pool,
 * which hashing and file access share, for as long as a slow name chosen by a caller takes.
 */
export function createSystemResolve(
  options: { servers?: readonly string[]; timeoutMs?: number } = {},
): Resolve {
  const resolver = new Resolver({ timeout: options.timeoutMs ?? DNS_TIMEOUT_MS, tries: DNS_TRIES });
  if (options.servers) resolver.setServers([...options.servers]);
  return async (hostname) => {
    const [v4, v6] = await Promise.allSettled([
      resolver.resolve4(hostname),
      resolver.resolve6(hostname),
    ]);
    if (v4.status === "rejected" && v6.status === "rejected") throw v4.reason;
    return [
      ...(v4.status === "fulfilled" ? v4.value : []),
      ...(v6.status === "fulfilled" ? v6.value : []),
    ];
  };
}

function pinnedConnector(resolve: Resolve, openSocket: OpenSocket): buildConnector.connector {
  return (options, callback) => {
    const { hostname } = options;
    const literal = isIP(hostname) !== 0;
    (literal ? Promise.resolve([hostname]) : resolve(hostname)).then(
      (addresses) => {
        if (addresses.length === 0 || !addresses.every(isGloballyReachable)) {
          // No host or address in the error: it can reach a log (ADR 0032).
          callback(new AddressRefused("address refused"), null);
          return;
        }
        // An address literal sends no server name; a host name keeps its own.
        const servername = literal ? undefined : (options.servername ?? hostname);
        // Each checked address in turn, until one connects.
        const attempt = (index: number) => {
          openSocket({ ...options, hostname: addresses[index]!, servername }, (...result) => {
            if (result[0] !== null && index + 1 < addresses.length) attempt(index + 1);
            else callback(...result);
          });
        };
        attempt(0);
      },
      () => callback(new AddressRefused("host not resolved"), null),
    );
  };
}

/**
 * A `fetch` over the resolver-pinned dispatcher. It takes the URL as a string or `URL`, and
 * answers a redirect with its own 3xx status, whatever `redirect` asks for.
 */
export function createPinnedFetch(options: PinnedFetchOptions = {}): typeof fetch {
  const openSocket =
    options.openSocket ?? buildConnector({ timeout: SOCKET_TIMEOUT_MS, allowH2: false });
  const dispatcher = new Agent({
    connect: pinnedConnector(options.resolve ?? createSystemResolve(), openSocket),
    headersTimeout: SOCKET_TIMEOUT_MS,
    bodyTimeout: SOCKET_TIMEOUT_MS,
  });
  // It answers undici's own Response: the platform's fields, under undici's type names.
  return (async (input: unknown, init?: RequestInit) => {
    if (typeof input !== "string" && !(input instanceof URL)) {
      throw new TypeError("the pinned fetch takes a URL");
    }
    return undiciFetch(input, {
      ...(init as Parameters<typeof undiciFetch>[1]),
      redirect: "manual",
      dispatcher,
    });
  }) as unknown as typeof fetch;
}
