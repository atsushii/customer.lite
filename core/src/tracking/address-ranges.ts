// SPDX-License-Identifier: AGPL-3.0-only
// IP addresses and CIDR ranges for the classifier (ADR 0046): reading them,
// merging ranges, finding an address in them, and writing a set of ranges as
// the fewest CIDR ranges.
//
// This module imports nothing, so scripts/update-private-relay-ranges.mjs can
// run it directly under Node, which strips the types. Keep it that way: no
// imports and no TypeScript-only runtime syntax (enums, namespaces, parameter
// properties).

export interface AddressRange {
  start: bigint;
  end: bigint;
}

export interface Address {
  family: 4 | 6;
  value: bigint;
}

const IPV4_MAPPED_PREFIX = 0xffffn << 32n;

function ipv4Number(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** An IPv6 address's eight groups as four hex digits each, or null. */
function ipv6Groups(text: string): string[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (half: string): string[] | null => {
    if (half === "") return [];
    const groups: string[] = [];
    const parts = half.split(":");
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (i === parts.length - 1 && part.includes(".")) {
        const v4 = ipv4Number(part);
        if (v4 === null) return null;
        const hex = v4.toString(16).padStart(8, "0");
        groups.push(hex.slice(0, 4), hex.slice(4));
      } else if (/^[0-9A-Fa-f]{1,4}$/.test(part)) {
        groups.push(part.padStart(4, "0"));
      } else {
        return null;
      }
    }
    return groups;
  };
  const head = groupsOf(halves[0]!);
  const tail = halves.length === 2 ? groupsOf(halves[1]!) : [];
  if (head === null || tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  return [...head, ...Array<string>(missing).fill("0000"), ...tail];
}

/**
 * Reads an IP address; an IPv4-mapped IPv6 address is the IPv4 address it
 * carries. Null for anything else. One bigint per address, not one per group:
 * the tracker reads about 14,000 ranges when it starts.
 */
export function parseAddress(text: string): Address | null {
  if (text.length > 45) return null;
  if (!text.includes(":")) {
    const value = ipv4Number(text);
    return value === null ? null : { family: 4, value: BigInt(value) };
  }
  const groups = ipv6Groups(text);
  if (groups === null) return null;
  const value = BigInt(`0x${groups.join("")}`);
  if (value >> 32n === IPV4_MAPPED_PREFIX >> 32n) return { family: 4, value: value & 0xffffffffn };
  return { family: 6, value };
}

/**
 * Reads a CIDR range, clearing its host bits. Null for anything else, an
 * IPv4-mapped IPv6 address included: its prefix would be read in the wrong family.
 */
export function parseRange(cidr: string): { family: 4 | 6; range: AddressRange } | null {
  const [addressText = "", prefixText, ...rest] = cidr.split("/");
  const address = parseAddress(addressText);
  if (address === null || rest.length > 0 || !/^(?:0|[1-9][0-9]{0,2})$/.test(prefixText ?? "")) {
    return null;
  }
  if (address.family === 4 && addressText.includes(":")) return null;
  const bits = address.family === 4 ? 32n : 128n;
  const prefix = BigInt(prefixText!);
  if (prefix > bits) return null;
  const hostBits = bits - prefix;
  const start = (address.value >> hostBits) << hostBits;
  return { family: address.family, range: { start, end: start + (1n << hostBits) - 1n } };
}

/** Sorts ranges and merges those that overlap or touch. */
export function mergeRanges(ranges: readonly AddressRange[]): AddressRange[] {
  const sorted = [...ranges].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const merged: AddressRange[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.end + 1n) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/** Whether `value` lies in one of `ranges`, which are sorted and merged. */
export function inRanges(ranges: readonly AddressRange[], value: bigint): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (value < range.start) high = middle - 1;
    else if (value > range.end) low = middle + 1;
    else return true;
  }
  return false;
}

function formatIpv4(value: bigint): string {
  return [24n, 16n, 8n, 0n].map((shift) => String((value >> shift) & 0xffn)).join(".");
}

/** The shortest form (RFC 5952): lower case, the longest run of two or more zero groups as `::`, the first if two tie. */
function formatIpv6(value: bigint): string {
  const groups = Array.from({ length: 8 }, (_, i) => (value >> BigInt(112 - 16 * i)) & 0xffffn);
  let bestStart = -1;
  let bestLength = 1;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0n) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0n) j += 1;
    if (j - i > bestLength) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  const text = (part: bigint[]): string => part.map((g) => g.toString(16)).join(":");
  if (bestStart === -1) return text(groups);
  return `${text(groups.slice(0, bestStart))}::${text(groups.slice(bestStart + bestLength))}`;
}

/** The fewest CIDR ranges that cover exactly `range`. */
function cidrsOf(range: AddressRange, family: 4 | 6): string[] {
  const bits = family === 4 ? 32n : 128n;
  const cidrs: string[] = [];
  let start = range.start;
  while (start <= range.end) {
    let hostBits = 0n;
    while (hostBits < bits) {
      const next = hostBits + 1n;
      if ((start & ((1n << next) - 1n)) !== 0n || start + (1n << next) - 1n > range.end) break;
      hostBits = next;
    }
    const address = family === 4 ? formatIpv4(start) : formatIpv6(start);
    cidrs.push(`${address}/${String(bits - hostBits)}`);
    start += 1n << hostBits;
  }
  return cidrs;
}

/**
 * The fewest CIDR ranges that cover the same addresses as `cidrs`: IPv4 first,
 * each family in address order, IPv6 in its shortest form. Running it on its
 * own output changes nothing. Throws on an entry that is not a CIDR range.
 */
export function fewestCidrs(cidrs: readonly string[]): string[] {
  const byFamily: { 4: AddressRange[]; 6: AddressRange[] } = { 4: [], 6: [] };
  for (const cidr of cidrs) {
    const parsed = parseRange(cidr);
    if (parsed === null) throw new Error(`"${cidr}" is not a CIDR range`);
    byFamily[parsed.family].push(parsed.range);
  }
  return ([4, 6] as const).flatMap((family) =>
    mergeRanges(byFamily[family]).flatMap((range) => cidrsOf(range, family)),
  );
}
