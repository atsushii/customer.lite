// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  CLASSIFIER_LIST_DATA,
  classifyEngagement,
  compileClassifierLists,
  deriveNetworkSignals,
  type EngagementSignals,
} from "../src/index";

// Engagement classification (ADR 0046): two pure functions shared by every
// target's tracker. The IP address is read in memory and never returned.

// Documentation and test ranges (RFC 5737, RFC 3849) and private-use ASNs (RFC 6996): no real network.
const lists = compileClassifierLists({
  version: "test.1",
  appleAsns: [64500],
  datacenterAsns: [64501],
  privateRelayRanges: ["192.0.2.0/24", "198.51.100.7/32", "2001:db8:aa::/48"],
  mppUserAgents: ["Mozilla/5.0"],
  proxyUserAgents: [
    { contains: "GoogleImageProxy", reason: "gmail_proxy" },
    { contains: "YahooMailProxy", reason: "yahoo_proxy" },
  ],
  scannerUserAgents: ["FakeScanner"],
  automationUserAgents: ["curl/", "python-requests"],
});

const BROWSER =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const elsewhere = { datacenter: false, appleOwned: false, privateRelay: false };

function signals(over: Partial<EngagementSignals>): EngagementSignals {
  return { kind: "click", userAgent: BROWSER, network: elsewhere, decoy: false, ...over };
}

describe("deriveNetworkSignals", () => {
  it("flags an Apple-owned network, a datacenter network, and neither", () => {
    expect(deriveNetworkSignals("203.0.113.9", 64500, lists)).toEqual({
      datacenter: false,
      appleOwned: true,
      privateRelay: false,
    });
    expect(deriveNetworkSignals("203.0.113.9", 64501, lists)).toEqual({
      datacenter: true,
      appleOwned: false,
      privateRelay: false,
    });
    expect(deriveNetworkSignals("203.0.113.9", 64999, lists)).toEqual(elsewhere);
    expect(deriveNetworkSignals("203.0.113.9", null, lists)).toEqual(elsewhere);
  });

  it.each([
    ["192.0.2.0", true],
    ["192.0.2.255", true],
    ["192.0.3.0", false],
    ["192.0.1.255", false],
    ["198.51.100.7", true],
    ["198.51.100.8", false],
    ["2001:db8:aa::1", true],
    ["2001:db8:aa:ffff:ffff:ffff:ffff:ffff", true],
    ["2001:db8:ab::1", false],
    ["2001:0DB8:00AA:0000:0000:0000:0000:0001", true],
    ["::ffff:192.0.2.5", true],
  ])("finds %s in the Private Relay egress ranges: %s", (ip, expected) => {
    expect(deriveNetworkSignals(ip, 64500, lists).privateRelay).toBe(expected);
  });

  it.each([
    "",
    "not an ip",
    "999.1.1.1",
    "1.2.3",
    "1.2.3.4.5",
    "01.2.3.4",
    ":::",
    "1::2::3",
    "g::1",
  ])("treats the unreadable address %j as outside every range, without throwing", (ip) => {
    expect(deriveNetworkSignals(ip, null, lists)).toEqual(elsewhere);
  });

  it("returns flags only: never the address or the network number", () => {
    const out = deriveNetworkSignals("192.0.2.77", 64500, lists);
    expect(Object.keys(out).sort()).toEqual(["appleOwned", "datacenter", "privateRelay"]);
    expect(JSON.stringify(out)).not.toContain("192.0.2.77");
    expect(JSON.stringify(out)).not.toContain("64500");
  });

  it("refuses a list with a malformed range or network number when it is compiled, not per request", () => {
    const data = {
      version: "t",
      appleAsns: [],
      datacenterAsns: [],
      privateRelayRanges: [],
      mppUserAgents: [],
      proxyUserAgents: [],
      scannerUserAgents: [],
      automationUserAgents: [],
    };
    for (const range of ["192.0.2.0", "192.0.2.0/33", "nope/8", "2001:db8::/129", "192.0.2.0/-1"]) {
      expect(() => compileClassifierLists({ ...data, privateRelayRanges: [range] })).toThrow();
    }
    expect(() => compileClassifierLists({ ...data, appleAsns: [1.5] })).toThrow();
    expect(() => compileClassifierLists({ ...data, version: "" })).toThrow();
    expect(() => compileClassifierLists({ ...data, scannerUserAgents: [""] })).toThrow();
  });

  it("matches overlapping and unsorted ranges", () => {
    const overlapping = compileClassifierLists({
      version: "t",
      appleAsns: [],
      datacenterAsns: [],
      privateRelayRanges: ["198.51.100.0/24", "192.0.2.128/25", "192.0.2.0/24", "192.0.2.0/30"],
      mppUserAgents: [],
      proxyUserAgents: [],
      scannerUserAgents: [],
      automationUserAgents: [],
    });
    for (const ip of ["192.0.2.1", "192.0.2.100", "192.0.2.200", "198.51.100.1"]) {
      expect(deriveNetworkSignals(ip, null, overlapping).privateRelay).toBe(true);
    }
    expect(deriveNetworkSignals("192.0.3.1", null, overlapping).privateRelay).toBe(false);
  });
});

describe("classifyEngagement", () => {
  const apple = { datacenter: false, appleOwned: true, privateRelay: false };
  const datacenter = { datacenter: true, appleOwned: false, privateRelay: false };

  // Apple's mail proxy fetches an open's image through Private Relay's egress, with the bare
  // user agent `Mozilla/5.0` (ADR 0046, amendment of 2026-11-24).
  const relay = { datacenter: false, appleOwned: false, privateRelay: true };
  const mpp = { class: "machine", reason: "apple_mpp" };

  it("takes an open from a Private Relay egress with the bare user agent for Apple's mail proxy", () => {
    expect(
      classifyEngagement(
        signals({ kind: "open", userAgent: "Mozilla/5.0", network: relay }),
        lists,
      ),
    ).toEqual(mpp);
  });

  it("takes an open from an Apple network with the bare user agent for Apple's mail proxy", () => {
    expect(
      classifyEngagement(
        signals({ kind: "open", userAgent: "Mozilla/5.0", network: apple }),
        lists,
      ),
    ).toEqual(mpp);
  });

  it("leaves an open from a Private Relay egress with a browser's user agent to a person", () => {
    expect(classifyEngagement(signals({ kind: "open", network: relay }), lists)).toEqual({
      class: "direct",
      reason: null,
    });
  });

  it("leaves an open with the bare user agent from any other network to a person", () => {
    expect(classifyEngagement(signals({ kind: "open", userAgent: "Mozilla/5.0" }), lists)).toEqual({
      class: "direct",
      reason: null,
    });
  });

  it("never takes a click for Apple's mail proxy, which follows no links", () => {
    for (const network of [relay, apple]) {
      expect(
        classifyEngagement(signals({ kind: "click", userAgent: "Mozilla/5.0", network }), lists),
      ).toEqual({ class: "direct", reason: null });
    }
  });

  it("classifies image proxies that fetch on a real open as proxied, even from a datacenter", () => {
    expect(
      classifyEngagement(
        signals({ userAgent: "Mozilla/5.0 (via ggpht.com GoogleImageProxy)", network: datacenter }),
        lists,
      ),
    ).toEqual({ class: "proxied", reason: "gmail_proxy" });
    expect(classifyEngagement(signals({ userAgent: "YahooMailProxy; x" }), lists)).toEqual({
      class: "proxied",
      reason: "yahoo_proxy",
    });
  });

  it("classifies a listed scanner user agent as a machine on any network", () => {
    expect(classifyEngagement(signals({ userAgent: "FakeScanner/5.4" }), lists)).toEqual({
      class: "machine",
      reason: "scanner",
    });
  });

  it("never classifies by the datacenter network alone: people browse through VPNs and corporate egress", () => {
    expect(classifyEngagement(signals({ network: datacenter }), lists)).toEqual({
      class: "direct",
      reason: null,
    });
  });

  it("classifies a datacenter network with a second scanner signal as a scanner", () => {
    for (const userAgent of ["", "curl/8.5.0", "python-requests/2.32"]) {
      expect(classifyEngagement(signals({ userAgent, network: datacenter }), lists)).toEqual({
        class: "machine",
        reason: "scanner",
      });
    }
  });

  it("does not classify a missing or automation user agent outside a datacenter", () => {
    expect(classifyEngagement(signals({ userAgent: "" }), lists).class).toBe("direct");
    expect(classifyEngagement(signals({ userAgent: "curl/8.5.0" }), lists).class).toBe("direct");
  });

  it("classifies a click on the decoy link as a machine whatever else is true", () => {
    expect(classifyEngagement(signals({ decoy: true }), lists)).toEqual({
      class: "machine",
      reason: "decoy",
    });
  });

  it("returns the class and the reason only: never the user agent", () => {
    const out = classifyEngagement(signals({ userAgent: "FakeScanner/5.4 secret-ua" }), lists);
    expect(Object.keys(out).sort()).toEqual(["class", "reason"]);
    expect(JSON.stringify(out)).not.toContain("secret-ua");
  });
});

// Every version of the classifier, oldest first, with the SHA-256 of its list
// data (the lists without `version`, as JSON). A change to the data fails the
// last check below until `CLASSIFIER_LIST_DATA.version` is raised and a new
// entry is added here (#148): every engagement record keeps the version, so one
// version must always mean one classifier. A change to the rules in classify.ts
// raises the version too, with the same digest. Never edit an entry: add one.
const LIST_VERSIONS: readonly { version: string; sha256: string }[] = [
  {
    version: "2026-11-22.1",
    sha256: "7e6a8d6cb5e1c7eda3ea99cc9dd8ccebeee63ba2580447e95abed5aa53dc155f",
  },
  {
    version: "2026-11-23.1",
    sha256: "fa02776e9612b1f1ff53ac5f28fac2720d2e1d0bda9d02ee2492e0c27f6b8807",
  },
  // The same data: the rule for Apple's mail proxy changed (ADR 0046, amendment of 2026-11-24).
  {
    version: "2026-11-24.1",
    sha256: "fa02776e9612b1f1ff53ac5f28fac2720d2e1d0bda9d02ee2492e0c27f6b8807",
  },
];

async function listDigest(data: typeof CLASSIFIER_LIST_DATA): Promise<string> {
  const { version: _version, ...lists } = data;
  const bytes = new TextEncoder().encode(JSON.stringify(lists));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `2026-11-23.10` as [20261123, 10], so the tenth version of a day sorts after the ninth. */
function versionKey(version: string): [number, number] {
  const [day, n] = version.split(".");
  return [Number(day!.replaceAll("-", "")), Number(n)];
}

describe("the classifier lists in the repository", () => {
  it("compile, and carry the version every engagement record keeps", () => {
    expect(compileClassifierLists(CLASSIFIER_LIST_DATA).version).toMatch(
      /^\d{4}-\d{2}-\d{2}\.\d+$/,
    );
  });

  it("keep one set of lists per version: a change to the data raises the version", async () => {
    for (let i = 1; i < LIST_VERSIONS.length; i += 1) {
      const [day, n] = versionKey(LIST_VERSIONS[i]!.version);
      const [lastDay, lastN] = versionKey(LIST_VERSIONS[i - 1]!.version);
      expect(
        day > lastDay || (day === lastDay && n > lastN),
        "versions are in order, each new",
      ).toBe(true);
    }
    expect(
      { version: CLASSIFIER_LIST_DATA.version, sha256: await listDigest(CLASSIFIER_LIST_DATA) },
      "the list data changed: raise CLASSIFIER_LIST_DATA.version and add its digest to LIST_VERSIONS",
    ).toEqual(LIST_VERSIONS.at(-1));
  });

  it("recognise iCloud Private Relay egress, and only it", () => {
    const ranges = CLASSIFIER_LIST_DATA.privateRelayRanges;
    expect(ranges.length).toBeGreaterThan(0);
    const lists = compileClassifierLists(CLASSIFIER_LIST_DATA);
    // The first address of the first range, whatever Apple's list holds when it is regenerated.
    const first = ranges[0]!.split("/")[0]!;
    expect(deriveNetworkSignals(first, null, lists).privateRelay).toBe(true);
    // A documentation address (RFC 5737) is no egress.
    expect(deriveNetworkSignals("192.0.2.1", null, lists).privateRelay).toBe(false);
  });
});
