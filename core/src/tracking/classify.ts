// SPDX-License-Identifier: AGPL-3.0-only
// Engagement classification (ADR 0046): two pure functions every target's
// tracker shares. `deriveNetworkSignals` turns the request's IP address and
// network number into three flags; `classifyEngagement` turns those flags and
// the user agent into a class and a reason. Neither logs, stores, or returns the
// address or the user agent (ADR 0032): only the class and the reason leave the
// request.

import {
  type AddressRange,
  inRanges,
  mergeRanges,
  parseAddress,
  parseRange,
} from "./address-ranges";

/** The classifier's lists as data: what a reviewed pull request changes (ADR 0046). */
export interface ClassifierListData {
  /** Kept on every engagement record as `classifier_version`. */
  version: string;
  /** Autonomous system numbers of networks Apple owns; an open with the proxy's user agent from one is its mail proxy. */
  appleAsns: readonly number[];
  /** Autonomous system numbers of hosting networks. Never a scanner signal alone. */
  datacenterAsns: readonly number[];
  /** iCloud Private Relay egress ranges, in CIDR form: people browsing, and Apple's mail proxy fetching opens. */
  privateRelayRanges: readonly string[];
  /** The exact user agents of Apple's Mail Privacy Protection proxy. */
  mppUserAgents: readonly string[];
  /** Image proxies that fetch when a person opens the message, matched by a substring. */
  proxyUserAgents: readonly { contains: string; reason: string }[];
  /** Substrings of the user agents of security scanners. */
  scannerUserAgents: readonly string[];
  /** Substrings of the user agents of HTTP libraries and tools, a scanner signal only on a datacenter network. */
  automationUserAgents: readonly string[];
}

/** The lists in the form the two functions read; built once, by `compileClassifierLists`. */
export interface ClassifierLists {
  readonly version: string;
  readonly appleAsns: ReadonlySet<number>;
  readonly datacenterAsns: ReadonlySet<number>;
  /** Sorted, merged, non-overlapping ranges per address family. */
  readonly privateRelayRanges: {
    readonly 4: readonly AddressRange[];
    readonly 6: readonly AddressRange[];
  };
  readonly mppUserAgents: ReadonlySet<string>;
  readonly proxyUserAgents: readonly { contains: string; reason: string }[];
  readonly scannerUserAgents: readonly string[];
  readonly automationUserAgents: readonly string[];
}

function assertAsns(name: string, asns: readonly number[]): ReadonlySet<number> {
  for (const asn of asns) {
    if (!Number.isInteger(asn) || asn < 1 || asn > 0xffffffff) {
      throw new Error(
        `classifier lists: ${name} holds ${String(asn)}, which is not a network number`,
      );
    }
  }
  return new Set(asns);
}

function assertPatterns(name: string, patterns: readonly string[]): readonly string[] {
  if (patterns.some((p) => p === "")) {
    throw new Error(`classifier lists: ${name} holds an empty entry, which would match everything`);
  }
  return patterns.map((p) => p.toLowerCase());
}

/** Checks the lists and builds what the two functions read. Throws on a malformed entry, so a bad list fails at start, not per request. */
export function compileClassifierLists(data: ClassifierListData): ClassifierLists {
  if (data.version === "") throw new Error("classifier lists: the version is empty");
  const byFamily: { 4: AddressRange[]; 6: AddressRange[] } = { 4: [], 6: [] };
  for (const cidr of data.privateRelayRanges) {
    const parsed = parseRange(cidr);
    if (parsed === null) throw new Error(`classifier lists: "${cidr}" is not a CIDR range`);
    byFamily[parsed.family].push(parsed.range);
  }
  // Checked only: the proxy's user agents are matched exactly, case included.
  assertPatterns("mppUserAgents", data.mppUserAgents);
  const proxyPatterns = assertPatterns(
    "proxyUserAgents",
    data.proxyUserAgents.map((p) => p.contains),
  );
  return {
    version: data.version,
    appleAsns: assertAsns("appleAsns", data.appleAsns),
    datacenterAsns: assertAsns("datacenterAsns", data.datacenterAsns),
    privateRelayRanges: { 4: mergeRanges(byFamily[4]), 6: mergeRanges(byFamily[6]) },
    mppUserAgents: new Set(data.mppUserAgents),
    proxyUserAgents: data.proxyUserAgents.map((p, i) => ({
      contains: proxyPatterns[i]!,
      reason: p.reason,
    })),
    scannerUserAgents: assertPatterns("scannerUserAgents", data.scannerUserAgents),
    automationUserAgents: assertPatterns("automationUserAgents", data.automationUserAgents),
  };
}

/** What the network of a request says. Flags only: the address and the network number stay with the caller. */
export interface NetworkSignals {
  datacenter: boolean;
  appleOwned: boolean;
  privateRelay: boolean;
}

/**
 * The network flags of one request, from its IP address and autonomous system
 * number (null when the target does not know it). The address is read in
 * memory for this call only. An address it cannot read is in no range.
 */
export function deriveNetworkSignals(
  ip: string,
  asn: number | null,
  lists: ClassifierLists,
): NetworkSignals {
  const address = parseAddress(ip);
  return {
    datacenter: asn !== null && lists.datacenterAsns.has(asn),
    appleOwned: asn !== null && lists.appleAsns.has(asn),
    privateRelay:
      address !== null && inRanges(lists.privateRelayRanges[address.family], address.value),
  };
}

/** What a tracker knows about one open or click when it classifies it. */
export interface EngagementSignals {
  /** Whether the request is an open (the pixel) or a click (a tracked link). */
  kind: "open" | "click";
  /** The request's `User-Agent`; empty when it sent none. */
  userAgent: string;
  network: NetworkSignals;
  /** Whether the clicked link is the message's hidden decoy link. */
  decoy: boolean;
}

/** Why this function takes a request for a machine; the store adds its own reasons beside these. */
export type MachineReason = "decoy" | "scanner" | "apple_mpp";

/**
 * `machine`: not a person (Apple's mail proxy, a scanner, the decoy link);
 * `proxied`: an image proxy that fetches when a person opens the message;
 * `direct`: anything else. The store adds the timing reasons (`prefetch`,
 * `burst`) from what it knows (ADR 0046).
 */
export type EngagementClassification =
  | { class: "machine"; reason: MachineReason }
  /** `reason` names the proxy, from the lists. */
  | { class: "proxied"; reason: string }
  | { class: "direct"; reason: null };

/** Classifies one open or click; it never sees the IP address and returns no user agent. */
export function classifyEngagement(
  signals: EngagementSignals,
  lists: ClassifierLists,
): EngagementClassification {
  const { network } = signals;
  const userAgent = signals.userAgent.toLowerCase();
  const matches = (patterns: readonly string[]): boolean =>
    patterns.some((pattern) => userAgent.includes(pattern));

  if (signals.decoy) return { class: "machine", reason: "decoy" };
  if (matches(lists.scannerUserAgents)) return { class: "machine", reason: "scanner" };
  // Apple's mail proxy fetches an open's image through Private Relay's egress (or, if ever, an
  // Apple network) with an exact bare user agent; Safari there sends a full one. It follows no
  // links, so a click is never the proxy (ADR 0046, amendment of 2026-11-24).
  if (
    signals.kind === "open" &&
    (network.privateRelay || network.appleOwned) &&
    lists.mppUserAgents.has(signals.userAgent)
  ) {
    return { class: "machine", reason: "apple_mpp" };
  }
  const proxy = lists.proxyUserAgents.find((p) => userAgent.includes(p.contains));
  if (proxy !== undefined) return { class: "proxied", reason: proxy.reason };
  // A datacenter network alone says nothing: people browse through VPNs and corporate egress.
  if (network.datacenter && (userAgent === "" || matches(lists.automationUserAgents))) {
    return { class: "machine", reason: "scanner" };
  }
  return { class: "direct", reason: null };
}
