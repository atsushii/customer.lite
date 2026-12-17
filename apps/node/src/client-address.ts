// SPDX-License-Identifier: AGPL-3.0-only
import { BlockList, isIP } from "node:net";
import { ConfigurationError } from "@customer-lite/composition";

// The client's address on Node (ADR 0079, decision 19, and its amendment of 2026-12-13): the
// socket's, or, on a connection from a proxy `TRUSTED_PROXIES` lists, what that proxy wrote in
// `CLIENT_IP_HEADER`. Either way it reaches `composition` in a header only this root writes, so a
// header the client sent never stands in for it, whatever its name.

/** The header the root writes the client's address in, which sign-in's limits read. */
export const CLIENT_ADDRESS_HEADER = "x-customer-lite-client-address";

/** The proxies `TRUSTED_PROXIES` lists. */
export interface TrustedProxies {
  includes(address: string): boolean;
}

/** How requests reach the root through proxies: `CLIENT_IP_HEADER`, and who may write it. */
export interface Forwarding {
  /** `CLIENT_IP_HEADER`, lower-cased. */
  header: string;
  trustedProxies: TrustedProxies;
}

/** An address as one form: an IPv4 address mapped into IPv6 is its IPv4 address. */
function plainAddress(address: string): string | null {
  const trimmed = address.trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed)?.[1];
  const plain = mapped ?? trimmed;
  return isIP(plain) === 0 ? null : plain;
}

/** A prefix length in digits, with no leading zero. */
const PREFIX = /^(0|[1-9]\d{0,2})$/;

type Family = "ipv4" | "ipv6";

/** `BlockList`'s name for the family of `address`, an address as `plainAddress` gives one. */
const familyOf = (address: string): Family => (isIP(address) === 4 ? "ipv4" : "ipv6");

/** The bits in an address of each family. */
const BITS: Readonly<Record<Family, number>> = { ipv4: 32, ipv6: 128 };

/** A subnet `TRUSTED_PROXIES` lists: `address/prefix`, an address alone being the subnet of it. */
interface Subnet {
  readonly address: string;
  readonly prefix: number;
  readonly family: Family;
}

/**
 * The ranges no peer on the internet connects from, only the installation's own networks:
 * private-use, shared (carrier-grade NAT and overlay networks), loopback, and link-local. Not
 * `adapters/node-http`'s special-purpose registries: they say where the server may connect to,
 * and mark ranges, such as NAT64's local-use prefix, that internet peers do connect from.
 */
const PRIVATE_RANGES = (
  [
    ["10.0.0.0", 8, "ipv4"],
    ["172.16.0.0", 12, "ipv4"],
    ["192.168.0.0", 16, "ipv4"],
    ["100.64.0.0", 10, "ipv4"],
    ["127.0.0.0", 8, "ipv4"],
    ["169.254.0.0", 16, "ipv4"],
    ["fc00::", 7, "ipv6"],
    ["fe80::", 10, "ipv6"],
    ["::1", 128, "ipv6"],
  ] as const
).map(([address, prefix, family]) => {
  const range = new BlockList();
  range.addSubnet(address, prefix, family);
  return { range, prefix, family };
});

/** Whether `subnet` lies wholly in one of `PRIVATE_RANGES`. */
function isPrivate({ address, prefix, family }: Subnet): boolean {
  return PRIVATE_RANGES.some(
    (r) => r.family === family && prefix >= r.prefix && r.range.check(address, family),
  );
}

/**
 * The IPv6 prefixes an IPv4 peer arrives from through a translator: NAT64's well-known and
 * local-use prefixes, and Teredo. Each address in them stands for an IPv4 address, so a range
 * reaching into one counts toward IPv4's limit, as many addresses as it holds there, up to all of
 * IPv4. A network-specific prefix from the operator's own space is not recognised (ADR 0079,
 * amendment of 2026-12-16).
 */
const TRANSLATION_PREFIXES = (
  [
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["2001::", 32],
  ] as const
).map(([address, prefix]) => {
  const range = new BlockList();
  range.addSubnet(address, prefix, "ipv6");
  return { address, range, prefix };
});

/** The IPv4 peers the IPv6 `subnet` can stand for through `TRANSLATION_PREFIXES`. */
function translatedPeers({ address, prefix }: Subnet): bigint {
  const range = new BlockList();
  range.addSubnet(address, prefix, "ipv6");
  let peers = 0n;
  for (const t of TRANSLATION_PREFIXES) {
    const inside = prefix >= t.prefix && t.range.check(address, "ipv6");
    const holds = prefix < t.prefix && range.check(t.address, "ipv6");
    if (inside || holds) peers += 2n ** BigInt(BITS.ipv6 - Math.max(prefix, t.prefix));
  }
  return peers < 2n ** 32n ? peers : 2n ** 32n;
}

/**
 * The most public addresses a list may trust, its ranges' together, per family: a /8 of IPv4, and
 * a /24 of IPv6, which holds as many /48 sites as a /8 holds IPv4 addresses. A proxy fleet's
 * ranges, a CDN's included, hold far fewer; a list that holds more trusts peers no proxy
 * operator answers for, such as `0.0.0.0/1,128.0.0.0/1`, and they could name the client again.
 */
const PUBLIC_ADDRESS_LIMIT: Readonly<Record<Family, bigint>> = {
  ipv4: 2n ** 24n,
  ipv6: 2n ** 104n,
};

/**
 * Whether `subnets` together hold more public addresses than `PUBLIC_ADDRESS_LIMIT`. A subnet
 * counts whole unless it lies in `PRIVATE_RANGES`, and overlapping subnets count twice. An IPv6
 * subnet also counts toward IPv4 the peers `translatedPeers` says it stands for.
 */
function trustsTooMuch(subnets: readonly Subnet[]): boolean {
  const publicAddresses: Record<Family, bigint> = { ipv4: 0n, ipv6: 0n };
  for (const subnet of subnets) {
    const { prefix, family } = subnet;
    if (!isPrivate(subnet)) publicAddresses[family] += 2n ** BigInt(BITS[family] - prefix);
    if (family === "ipv6") publicAddresses.ipv4 += translatedPeers(subnet);
  }
  return (
    publicAddresses.ipv4 > PUBLIC_ADDRESS_LIMIT.ipv4 ||
    publicAddresses.ipv6 > PUBLIC_ADDRESS_LIMIT.ipv6
  );
}

/** The IPv4 addresses mapped into IPv6, `::ffff:0:0/96`, which every IPv4 peer matches. */
const IPV4_MAPPED = new BlockList();
IPV4_MAPPED.addSubnet("::ffff:0:0", 96, "ipv6");

/** Whether the IPv6 range `address/prefix` holds or lies in the IPv4-mapped addresses. */
function reachesIpv4(address: string, prefix: number): boolean {
  const range = new BlockList();
  range.addSubnet(address, prefix, "ipv6");
  return range.check("::ffff:0:0", "ipv6") || IPV4_MAPPED.check(address, "ipv6");
}

/**
 * One entry of `TRUSTED_PROXIES` as a subnet, or null when it is none: not an address, a zone, a
 * prefix that is not a length of the address's family, an IPv4 address mapped into IPv6 with a
 * prefix, whose length would be ambiguous, or an IPv6 range, written with a prefix, reaching into
 * the mapped addresses, which IPv4 peers match.
 */
function subnetOf(entry: string): Subnet | null {
  const [written = "", digits, ...rest] = entry.trim().split("/");
  const address = written.includes("%") ? null : plainAddress(written);
  if (address === null || rest.length > 0) return null;
  const family = familyOf(address);
  if (digits === undefined) return { address, prefix: BITS[family], family };
  const prefix = Number(digits);
  if (!PREFIX.test(digits) || prefix > BITS[family] || address !== written) return null;
  if (family === "ipv6" && reachesIpv4(address, prefix)) return null;
  return { address, prefix, family };
}

/**
 * `TRUSTED_PROXIES`: IP addresses and CIDR ranges, IPv4 or IPv6, separated by commas. Anything
 * else throws a `ConfigurationError` naming the variable, never the value: an empty entry, a
 * zone, an IPv4 address mapped into IPv6 with a prefix, whose length would be ambiguous, an IPv6
 * range reaching into the mapped addresses, which IPv4 peers match, or, once every entry is one,
 * a list whose ranges hold more public addresses than `PUBLIC_ADDRESS_LIMIT`. A range counts
 * whole unless it lies in `PRIVATE_RANGES`; overlapping ranges count twice.
 */
export function trustedProxiesOf(value: string): TrustedProxies {
  const subnets: Subnet[] = [];
  for (const entry of value.split(",")) {
    const subnet = subnetOf(entry);
    if (subnet === null) {
      throw new ConfigurationError(
        "TRUSTED_PROXIES",
        "must list IP addresses or CIDR ranges, separated by commas, such as 172.31.250.1 or " +
          '172.31.250.0/24 (docs/self-hosting-docker.md, "Trusting the client\'s address")',
      );
    }
    subnets.push(subnet);
  }
  if (trustsTooMuch(subnets)) {
    throw new ConfigurationError(
      "TRUSTED_PROXIES",
      "trusts more public addresses than a /8 holds in IPv4, or a /24 in IPv6, its ranges counted together: list your " +
        "proxies' own addresses and ranges (docs/self-hosting-docker.md, \"Trusting the client's address\")",
    );
  }
  const list = new BlockList();
  for (const { address, prefix, family } of subnets) list.addSubnet(address, prefix, family);
  return {
    includes: (address) => {
      const plain = plainAddress(address);
      return plain !== null && list.check(plain, familyOf(plain));
    },
  };
}

/**
 * The client's address in `forwarding`'s header: walking it right to left, the first entry that
 * is not a trusted proxy, since each proxy appends the address it accepted the connection from;
 * the left-most entry when all are. An entry that is not an address ends the walk with none: the
 * entries left of it are no proxy's word.
 */
function forwardedAddress(request: Request, forwarding: Forwarding): string | null {
  const entries = request.headers.get(forwarding.header)?.split(",") ?? [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const address = plainAddress(entries[index]!);
    if (address === null) return null;
    if (index === 0 || !forwarding.trustedProxies.includes(address)) return address;
  }
  return null;
}

/**
 * The request with the client's address in `CLIENT_ADDRESS_HEADER`, and nothing else in it: on a
 * connection from a trusted proxy, the address its header names; else the socket's. An address
 * that is not one is left out, and sign-in then refuses the request as it refuses one without an
 * address.
 */
export function withClientAddress(
  request: Request,
  socketAddress: string | undefined,
  forwarding: Forwarding | null,
): Request {
  const peer = plainAddress(socketAddress ?? "");
  const address =
    forwarding !== null && peer !== null && forwarding.trustedProxies.includes(peer)
      ? forwardedAddress(request, forwarding)
      : peer;
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_ADDRESS_HEADER);
  if (address !== null) headers.set(CLIENT_ADDRESS_HEADER, address);
  return new Request(request, { headers });
}
