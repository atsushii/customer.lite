// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { isGloballyReachable } from "../src/index";
import { IPV4_SPECIAL_PURPOSE, IPV6_SPECIAL_PURPOSE } from "../src/special-purpose-registries";

// ADR 0079 decision 20: only addresses the IANA IPv4 and IPv6 special-purpose address registries
// leave globally reachable; every IPv6 form that embeds an IPv4 address is judged by that address
// or refused; anything that does not read as one plain address is refused.

describe("isGloballyReachable", () => {
  it.each([
    "93.184.215.14",
    "8.8.8.8",
    "1.1.1.1",
    "100.63.255.255", // just below carrier-grade NAT
    "100.128.0.0", // just above it
    "172.15.255.255",
    "172.32.0.0",
    "192.0.1.0", // just above 192.0.0.0/24
    "198.17.255.255",
    "198.20.0.0",
    "223.255.255.255",
    "2606:4700:4700::1111",
    "2a00:1450:4001:80b::200e",
    "2620:4f:8000::1",
    "::ffff:8.8.8.8", // IPv4-mapped, judged by 8.8.8.8
    "::ffff:808:808",
    "64:ff9b::808:808", // NAT64 well-known prefix, judged by 8.8.8.8
    "2002:808:808::1", // 6to4, judged by 8.8.8.8
  ])("allows %s", (address) => {
    expect(isGloballyReachable(address)).toBe(true);
  });

  describe("refuses every IPv4 range the registries do not leave globally reachable", () => {
    it.each([
      ["0.0.0.0/8", ["0.0.0.0", "0.1.2.3", "0.255.255.255"]],
      ["10.0.0.0/8", ["10.0.0.1", "10.255.255.255"]],
      ["100.64.0.0/10 (carrier-grade NAT)", ["100.64.0.0", "100.127.255.255"]],
      ["127.0.0.0/8", ["127.0.0.1", "127.1.2.3"]],
      ["169.254.0.0/16 (link-local, cloud metadata)", ["169.254.169.254", "169.254.0.1"]],
      ["172.16.0.0/12", ["172.16.0.1", "172.31.255.255"]],
      ["192.0.0.0/24 (holds a cloud metadata address)", ["192.0.0.0", "192.0.0.9", "192.0.0.192"]],
      ["192.0.2.0/24", ["192.0.2.1"]],
      ["192.88.99.0/24 (6to4 relay anycast)", ["192.88.99.1"]],
      ["192.168.0.0/16", ["192.168.0.1", "192.168.255.255"]],
      ["198.18.0.0/15", ["198.18.0.1", "198.19.255.255"]],
      ["198.51.100.0/24", ["198.51.100.7"]],
      ["203.0.113.0/24", ["203.0.113.7"]],
      ["224.0.0.0/4 (multicast)", ["224.0.0.1", "239.255.255.250"]],
      ["240.0.0.0/4", ["240.0.0.1", "254.255.255.255"]],
      ["255.255.255.255", ["255.255.255.255"]],
    ] as const)("%s", (_range, addresses) => {
      for (const address of addresses)
        expect({ address, ok: isGloballyReachable(address) }).toEqual({ address, ok: false });
    });
  });

  describe("refuses every IPv6 range the registries do not leave globally reachable", () => {
    it.each([
      ["::/128", ["::"]],
      ["::1/128", ["::1"]],
      ["100::/64 (discard)", ["100::1"]],
      [
        "2001::/23 (IETF protocol assignments)",
        ["2001:2::1", "2001:10::1", "2001:1::1", "2001:1ff::1"],
      ],
      ["2001:db8::/32 (documentation)", ["2001:db8::1"]],
      ["3fff::/20 (documentation)", ["3fff::1"]],
      ["5f00::/16 (SRv6 SIDs)", ["5f00::1"]],
      ["fc00::/7 (unique-local)", ["fc00::1", "fd12:3456::1"]],
      ["fe80::/10 (link-local)", ["fe80::1", "febf::1"]],
      ["fec0::/10 (site-local)", ["fec0::1"]],
      ["ff00::/8 (multicast)", ["ff02::1", "ff0e::1"]],
      ["outside 2000::/3 (unallocated)", ["4000::1", "e000::1"]],
    ] as const)("%s", (_range, addresses) => {
      for (const address of addresses)
        expect({ address, ok: isGloballyReachable(address) }).toEqual({ address, ok: false });
    });
  });

  describe("judges an IPv6 form that embeds an IPv4 address by that address, or refuses it", () => {
    it.each([
      ["IPv4-mapped, dotted", "::ffff:127.0.0.1"],
      ["IPv4-mapped, hex", "::ffff:7f00:1"],
      ["IPv4-mapped, metadata", "::ffff:169.254.169.254"],
      ["IPv4-mapped, expanded", "0:0:0:0:0:ffff:a00:1"],
      ["IPv4-compatible (::/96), even of a public address", "::8.8.8.8"],
      ["IPv4-compatible loopback", "::127.0.0.1"],
      ["6to4 of 127.0.0.1", "2002:7f00:1::"],
      ["6to4 of 10.0.0.1", "2002:a00:1::1"],
      ["6to4 of 192.0.0.192", "2002:c000:c0::"],
      ["Teredo (2001::/32), whatever it embeds", "2001:0:4136:e378:8000:63bf:f7f7:f7f7"],
      ["NAT64 of 127.0.0.1", "64:ff9b::7f00:1"],
      ["NAT64 of 169.254.169.254, dotted", "64:ff9b::169.254.169.254"],
      ["NAT64 local-use (64:ff9b:1::/48), whatever it embeds", "64:ff9b:1::808:808"],
    ])("%s: %s", (_form, address) => {
      expect(isGloballyReachable(address)).toBe(false);
    });
  });

  describe("refuses anything that is not one plain address", () => {
    it.each([
      ["an IPv6 zone ID", "fe80::1%eth0"],
      ["a zone ID on a public address", "2606:4700:4700::1111%1"],
      ["octal IPv4", "0177.0.0.1"],
      ["a leading zero", "08.8.8.8"],
      ["hex IPv4", "0x7f.0.0.1"],
      ["decimal IPv4", "2130706433"],
      ["short IPv4", "127.1"],
      ["an IPv4 octet over 255", "256.1.1.1"],
      ["a bracketed IPv6 address", "[2606:4700:4700::1111]"],
      ["two ::", "2606::4700::1"],
      ["nine groups", "1:2:3:4:5:6:7:8:9"],
      ["a group over four digits", "2606:47000::1"],
      ["a dotted tail not at the end", "::1.2.3.4:1"],
      ["a host name", "example.com"],
      ["whitespace", " 8.8.8.8"],
      ["empty", ""],
    ])("%s: %s", (_form, address) => {
      expect(isGloballyReachable(address)).toBe(false);
    });
  });

  describe("follows the embedded registries", () => {
    // The first address of each block: 6to4's is judged by the IPv4 address it embeds (0.0.0.0).
    it.each(
      [...IPV4_SPECIAL_PURPOSE, ...IPV6_SPECIAL_PURPOSE].filter(
        (entry) => entry.globallyReachable !== true,
      ),
    )("refuses $block ($name), not marked globally reachable", ({ block }) => {
      expect(isGloballyReachable(block.split("/")[0]!)).toBe(false);
    });

    it.each([
      ["192.31.196.0/24 (AS112-v4)", "192.31.196.1"],
      ["192.52.193.0/24 (AMT)", "192.52.193.1"],
      ["192.175.48.0/24 (AS112)", "192.175.48.1"],
      ["2620:4f:8000::/48 (AS112)", "2620:4f:8000::1"],
    ])("allows %s, marked globally reachable and inside no refused block", (_entry, address) => {
      expect(isGloballyReachable(address)).toBe(true);
    });

    it.each([
      ["192.0.0.9 (in 192.0.0.0/24)", "192.0.0.9"],
      ["192.0.0.10 (in 192.0.0.0/24)", "192.0.0.10"],
      ["2001:1::1 (in 2001::/23)", "2001:1::1"],
      ["2001:3::1 (in 2001::/23)", "2001:3::1"],
    ])("refuses %s, marked globally reachable inside a block that is not", (_entry, address) => {
      expect(isGloballyReachable(address)).toBe(false);
    });
  });
});
