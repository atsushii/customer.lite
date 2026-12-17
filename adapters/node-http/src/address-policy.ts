// SPDX-License-Identifier: AGPL-3.0-only
import {
  IPV4_MULTICAST,
  IPV4_SPECIAL_PURPOSE,
  IPV6_GLOBAL_UNICAST,
  IPV6_SPECIAL_PURPOSE,
  type SpecialPurposeEntry,
} from "./special-purpose-registries";

// Which addresses outbound HTTP may connect to (ADR 0079 decision 20): only those the IANA IPv4
// and IPv6 special-purpose address registries leave globally reachable. An address inside any
// registry entry not marked globally reachable is refused, even where a smaller entry inside it
// is (192.0.0.9 in 192.0.0.0/24, 2001:1::1 in 2001::/23). The rule reads parsed numbers, so a
// form this file does not read is refused, not passed.

const DECIMAL_OCTET = /^(0|[1-9]\d{0,2})$/;

/** A dotted-quad IPv4 address in plain decimal, or null: no octal, hex, or short forms. */
function parseIpv4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!DECIMAL_OCTET.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

const HEX_GROUP = /^[0-9a-fA-F]{1,4}$/;

/** An IPv6 address as its eight 16-bit groups, or null: no zone ID, no brackets. */
function parseIpv6(text: string): number[] | null {
  if (!text.includes(":")) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (half: string, last: boolean): number[] | null => {
    if (half === "") return [];
    const groups: number[] = [];
    const parts = half.split(":");
    for (const [index, part] of parts.entries()) {
      if (last && index === parts.length - 1 && part.includes(".")) {
        const embedded = parseIpv4(part);
        if (embedded === null) return null;
        groups.push(embedded >>> 16, embedded & 0xffff);
      } else if (HEX_GROUP.test(part)) {
        groups.push(parseInt(part, 16));
      } else {
        return null;
      }
    }
    return groups;
  };
  if (halves.length === 1) {
    const groups = groupsOf(text, true);
    return groups?.length === 8 ? groups : null;
  }
  const head = groupsOf(halves[0]!, false);
  const tail = groupsOf(halves[1]!, true);
  if (head === null || tail === null || head.length + tail.length > 7) return null;
  return [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}

/** An address block as its first address, prefix length, and width in bits. */
interface Block {
  first: bigint;
  prefix: number;
  bits: 32 | 128;
}

function inBlock(address: bigint, { first, prefix, bits }: Block): boolean {
  const shift = BigInt(bits - prefix);
  return address >> shift === first >> shift;
}

function toBigInt(groups: readonly number[]): bigint {
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}

/** A block as the registries write it, `192.0.0.0/24` or `2001::/23`; throws on anything else. */
function block(text: string): Block {
  const [address = "", prefixText = ""] = text.split("/");
  const prefix = Number(prefixText);
  const v4 = parseIpv4(address);
  if (v4 !== null && prefix >= 0 && prefix <= 32) return { first: BigInt(v4), prefix, bits: 32 };
  const v6 = parseIpv6(address);
  if (v6 !== null && prefix >= 0 && prefix <= 128)
    return { first: toBigInt(v6), prefix, bits: 128 };
  throw new Error(`not an address block: ${text}`);
}

/** The blocks of the entries the registry does not mark globally reachable. */
function refusedBlocks(entries: readonly SpecialPurposeEntry[]): Block[] {
  return entries
    .filter((entry) => entry.globallyReachable !== true)
    .map((entry) => block(entry.block));
}

const REFUSED_V4 = [...refusedBlocks(IPV4_SPECIAL_PURPOSE), block(IPV4_MULTICAST)];
const REFUSED_V6 = refusedBlocks(IPV6_SPECIAL_PURPOSE);
const GLOBAL_UNICAST = block(IPV6_GLOBAL_UNICAST);
const IPV4_MAPPED = block("::ffff:0:0/96");
const NAT64_WELL_KNOWN = block("64:ff9b::/96");
const SIX_TO_FOUR = block("2002::/16");

function isReachable4(address: bigint): boolean {
  return !REFUSED_V4.some((refused) => inBlock(address, refused));
}

function isReachable6(address: bigint): boolean {
  // IPv4-mapped and NAT64's well-known prefix hold the IPv4 address in the last 32 bits.
  if (inBlock(address, IPV4_MAPPED) || inBlock(address, NAT64_WELL_KNOWN)) {
    return isReachable4(address & 0xffffffffn);
  }
  // 6to4 holds it in bits 16 to 47.
  if (inBlock(address, SIX_TO_FOUR)) return isReachable4((address >> 80n) & 0xffffffffn);
  // Outside global unicast: IPv4-compatible (::/96), NAT64's local-use prefix (64:ff9b:1::/48),
  // site-local, multicast, and unallocated space. Teredo (2001::/32), whose embedded address is
  // obscured, falls in 2001::/23, which the registry does not mark globally reachable.
  if (!inBlock(address, GLOBAL_UNICAST)) return false;
  return !REFUSED_V6.some((refused) => inBlock(address, refused));
}

/**
 * Whether outbound HTTP may connect to `address`, one IPv4 or IPv6 address as a resolver or a URL
 * host writes it (IPv6 without brackets). Anything else, a zone ID included, is refused.
 */
export function isGloballyReachable(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4 !== null) return isReachable4(BigInt(v4));
  const v6 = parseIpv6(address);
  return v6 !== null && isReachable6(toBigInt(v6));
}
