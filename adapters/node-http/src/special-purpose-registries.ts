// SPDX-License-Identifier: AGPL-3.0-only
// The IANA special-purpose address registries, as data (ADR 0079 decision 20): each entry's
// address block, name, and "Globally Reachable" column as the registry gives it. An entry without
// one (deprecated, or "N/A") reads as not true. Update an entry by copying the registry's row.

/** One registry row: `true` only where the registry says True. */
export interface SpecialPurposeEntry {
  block: string;
  name: string;
  globallyReachable: boolean | "N/A" | null;
}

/**
 * IANA IPv4 Special-Purpose Address Registry, last updated 2026-12-08, read 2026-12-09:
 * https://www.iana.org/assignments/iana-ipv4-special-registry/
 */
export const IPV4_SPECIAL_PURPOSE: readonly SpecialPurposeEntry[] = [
  { block: "0.0.0.0/8", name: '"This network"', globallyReachable: false },
  { block: "0.0.0.0/32", name: '"This host on this network"', globallyReachable: false },
  { block: "10.0.0.0/8", name: "Private-Use", globallyReachable: false },
  { block: "100.64.0.0/10", name: "Shared Address Space", globallyReachable: false },
  { block: "127.0.0.0/8", name: "Loopback", globallyReachable: false },
  { block: "169.254.0.0/16", name: "Link Local", globallyReachable: false },
  { block: "172.16.0.0/12", name: "Private-Use", globallyReachable: false },
  { block: "192.0.0.0/24", name: "IETF Protocol Assignments", globallyReachable: false },
  { block: "192.0.0.0/29", name: "IPv4 Service Continuity Prefix", globallyReachable: false },
  { block: "192.0.0.8/32", name: "IPv4 dummy address", globallyReachable: false },
  { block: "192.0.0.9/32", name: "Port Control Protocol Anycast", globallyReachable: true },
  {
    block: "192.0.0.10/32",
    name: "Traversal Using Relays around NAT Anycast",
    globallyReachable: true,
  },
  { block: "192.0.0.170/32", name: "NAT64/DNS64 Discovery", globallyReachable: false },
  { block: "192.0.0.171/32", name: "NAT64/DNS64 Discovery", globallyReachable: false },
  { block: "192.0.2.0/24", name: "Documentation (TEST-NET-1)", globallyReachable: false },
  { block: "192.31.196.0/24", name: "AS112-v4", globallyReachable: true },
  { block: "192.52.193.0/24", name: "AMT", globallyReachable: true },
  { block: "192.88.99.0/24", name: "Deprecated (6to4 Relay Anycast)", globallyReachable: null },
  { block: "192.88.99.2/32", name: "6a44-relay anycast address", globallyReachable: false },
  { block: "192.168.0.0/16", name: "Private-Use", globallyReachable: false },
  { block: "192.175.48.0/24", name: "Direct Delegation AS112 Service", globallyReachable: true },
  { block: "198.18.0.0/15", name: "Benchmarking", globallyReachable: false },
  { block: "198.51.100.0/24", name: "Documentation (TEST-NET-2)", globallyReachable: false },
  { block: "203.0.113.0/24", name: "Documentation (TEST-NET-3)", globallyReachable: false },
  { block: "240.0.0.0/4", name: "Reserved", globallyReachable: false },
  { block: "255.255.255.255/32", name: "Limited Broadcast", globallyReachable: false },
];

/**
 * IANA IPv6 Special-Purpose Address Registry, last updated 2025-10-09, read 2026-12-09:
 * https://www.iana.org/assignments/iana-ipv6-special-registry/
 */
export const IPV6_SPECIAL_PURPOSE: readonly SpecialPurposeEntry[] = [
  { block: "::1/128", name: "Loopback Address", globallyReachable: false },
  { block: "::/128", name: "Unspecified Address", globallyReachable: false },
  { block: "::ffff:0:0/96", name: "IPv4-mapped Address", globallyReachable: false },
  { block: "64:ff9b::/96", name: "IPv4-IPv6 Translat.", globallyReachable: true },
  { block: "64:ff9b:1::/48", name: "IPv4-IPv6 Translat.", globallyReachable: false },
  { block: "100::/64", name: "Discard-Only Address Block", globallyReachable: false },
  { block: "100:0:0:1::/64", name: "Dummy IPv6 Prefix", globallyReachable: false },
  { block: "2001::/23", name: "IETF Protocol Assignments", globallyReachable: false },
  { block: "2001::/32", name: "TEREDO", globallyReachable: "N/A" },
  { block: "2001:1::1/128", name: "Port Control Protocol Anycast", globallyReachable: true },
  {
    block: "2001:1::2/128",
    name: "Traversal Using Relays around NAT Anycast",
    globallyReachable: true,
  },
  {
    block: "2001:1::3/128",
    name: "DNS-SD Service Registration Protocol Anycast",
    globallyReachable: true,
  },
  { block: "2001:2::/48", name: "Benchmarking", globallyReachable: false },
  { block: "2001:3::/32", name: "AMT", globallyReachable: true },
  { block: "2001:4:112::/48", name: "AS112-v6", globallyReachable: true },
  { block: "2001:10::/28", name: "Deprecated (previously ORCHID)", globallyReachable: null },
  { block: "2001:20::/28", name: "ORCHIDv2", globallyReachable: true },
  {
    block: "2001:30::/28",
    name: "Drone Remote ID Protocol Entity Tags (DETs) Prefix",
    globallyReachable: true,
  },
  { block: "2001:db8::/32", name: "Documentation", globallyReachable: false },
  { block: "2002::/16", name: "6to4", globallyReachable: "N/A" },
  { block: "2620:4f:8000::/48", name: "Direct Delegation AS112 Service", globallyReachable: true },
  { block: "3fff::/20", name: "Documentation", globallyReachable: false },
  { block: "5f00::/16", name: "Segment Routing (SRv6) SIDs", globallyReachable: false },
  { block: "fc00::/7", name: "Unique-Local", globallyReachable: false },
  { block: "fe80::/10", name: "Link-Local Unicast", globallyReachable: false },
];

/**
 * IANA IPv4 Address Space Registry: 224.0.0.0/4 is multicast, which the special-purpose registry
 * leaves out. https://www.iana.org/assignments/ipv4-address-space/, read 2026-12-09.
 */
export const IPV4_MULTICAST = "224.0.0.0/4";

/**
 * IANA IPv6 Address Space Registry: 2000::/3 is the only space allocated as global unicast;
 * the rest (multicast, site-local, unallocated) is never globally reachable.
 * https://www.iana.org/assignments/ipv6-address-space/, read 2026-12-09.
 */
export const IPV6_GLOBAL_UNICAST = "2000::/3";
