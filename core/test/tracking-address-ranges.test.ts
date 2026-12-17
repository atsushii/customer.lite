// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { compileClassifierLists, deriveNetworkSignals } from "../src/index";
import { fewestCidrs, parseAddress, parseRange } from "../src/tracking/address-ranges";

// Address ranges for the classifier (ADR 0046). `fewestCidrs` writes the
// committed Private Relay ranges (scripts/update-private-relay-ranges.mjs).
// Documentation ranges only (RFC 5737, RFC 3849).

describe("parseAddress", () => {
  it.each([
    ["192.0.2.1", { family: 4, value: 0xc0000201n }],
    ["2001:db8::1", { family: 6, value: 0x20010db8000000000000000000000001n }],
    ["2001:DB8:0:0:0:0:0:1", { family: 6, value: 0x20010db8000000000000000000000001n }],
    [
      "2001:db8::192.0.2.1",
      {
        family: 6,
        value: 0x20010db80000000000000000c0000201n,
      },
    ],
    ["::ffff:192.0.2.1", { family: 4, value: 0xc0000201n }],
    ["::", { family: 6, value: 0n }],
  ])("reads %s", (text, address) => {
    expect(parseAddress(text)).toEqual(address);
  });

  it.each([
    "",
    "192.0.2",
    "192.0.2.256",
    "192.0.2.01",
    "2001:db8:::1",
    "2001:db8::1::2",
    "1:2:3:4:5:6:7:8:9",
    "2001:db8::12345",
    "2001:db8::192.0.2.999",
  ])("refuses %j", (text) => {
    expect(parseAddress(text)).toBeNull();
  });
});

describe("parseRange", () => {
  it("reads a range and clears its host bits", () => {
    expect(parseRange("192.0.2.1/24")).toEqual({
      family: 4,
      range: { start: 0xc0000200n, end: 0xc00002ffn },
    });
  });

  // An IPv4-mapped IPv6 address is read as IPv4, so its prefix would be read in
  // the wrong family: /24 would be an IPv4 /24, /120 nothing at all. Refused.
  it.each(["::ffff:192.0.2.0/24", "::ffff:192.0.2.0/120"])("refuses %j", (cidr) => {
    expect(parseRange(cidr)).toBeNull();
  });
});

describe("fewestCidrs", () => {
  it("merges duplicate, overlapping and adjacent ranges into the fewest CIDR ranges", () => {
    expect(fewestCidrs(["192.0.2.128/25", "192.0.2.0/25", "192.0.2.0/26", "192.0.2.0/25"])).toEqual(
      ["192.0.2.0/24"],
    );
  });

  it("splits a merged run that is not one CIDR range at its boundaries", () => {
    expect(fewestCidrs(["198.51.100.1/32", "198.51.100.2/31"])).toEqual([
      "198.51.100.1/32",
      "198.51.100.2/31",
    ]);
  });

  it("puts every IPv4 range before IPv6, and clears host bits", () => {
    expect(fewestCidrs(["2001:db8::/48", "203.0.113.77/24", "2001:db8:1::5/48"])).toEqual([
      "203.0.113.0/24",
      "2001:db8::/47",
    ]);
  });

  it.each([
    ["2001:0DB8:0000:0001:0000:0000:0000:0000/64", "2001:db8:0:1::/64"],
    ["2001:db8:0:1:1:1:1:1/128", "2001:db8:0:1:1:1:1:1/128"],
    ["2001:0:0:1:0:0:1:1/128", "2001::1:0:0:1:1/128"],
    ["2001:db8:0:0:1:0:0:0/128", "2001:db8:0:0:1::/128"],
    ["0:0:0:0:0:0:0:1/128", "::1/128"],
    ["1:0:0:0:0:0:0:0/16", "1::/16"],
    ["::/0", "::/0"],
    ["0.0.0.0/0", "0.0.0.0/0"],
    ["2001:db8::192.0.2.1/128", "2001:db8::c000:201/128"],
  ])("writes %s in its shortest form, %s", (input, output) => {
    expect(fewestCidrs([input])).toEqual([output]);
  });

  it("changes nothing when run on its own output", () => {
    const once = fewestCidrs(["198.51.100.1/32", "198.51.100.2/31", "2001:db8:aa::/48", "::1/128"]);
    expect(fewestCidrs(once)).toEqual(once);
  });

  it("refuses an entry that is not a CIDR range", () => {
    expect(() => fewestCidrs(["192.0.2.0/24", "192.0.2.0/33"])).toThrow(/192\.0\.2\.0\/33/);
  });

  it("covers exactly the addresses of the ranges it reads", () => {
    const lists = compileClassifierLists({
      version: "test.1",
      appleAsns: [],
      datacenterAsns: [],
      privateRelayRanges: fewestCidrs(["198.51.100.1/32", "198.51.100.2/31", "2001:db8:aa::/48"]),
      mppUserAgents: [],
      proxyUserAgents: [],
      scannerUserAgents: [],
      automationUserAgents: [],
    });
    const relay = (ip: string): boolean => deriveNetworkSignals(ip, null, lists).privateRelay;
    expect(
      ["198.51.100.1", "198.51.100.2", "198.51.100.3", "2001:db8:aa:ffff::1"].map(relay),
    ).toEqual([true, true, true, true]);
    expect(["198.51.100.0", "198.51.100.4", "2001:db8:ab::1"].map(relay)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
