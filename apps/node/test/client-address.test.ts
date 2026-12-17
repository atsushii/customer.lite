// SPDX-License-Identifier: AGPL-3.0-only
import { ConfigurationError } from "@customer-lite/composition";
import { describe, expect, it } from "vitest";
import {
  CLIENT_ADDRESS_HEADER,
  trustedProxiesOf,
  withClientAddress,
  type Forwarding,
} from "../src/client-address";

const request = (headers: Record<string, string> = {}) =>
  new Request("https://app.example.test/api/auth/email-otp/send", { method: "POST", headers });

const addressOf = (r: Request) => r.headers.get(CLIENT_ADDRESS_HEADER);

/** `X-Forwarded-For` written by the proxies `trusted` lists. */
const behind = (trusted: string): Forwarding => ({
  header: "x-forwarded-for",
  trustedProxies: trustedProxiesOf(trusted),
});

const BEHIND_PROXY = behind("10.0.0.2");

// The client's address on Node (ADR 0079, decision 19, and its amendment of 2026-12-13).
describe("the client's address", () => {
  it("is the socket's without CLIENT_IP_HEADER", () => {
    expect(addressOf(withClientAddress(request(), "203.0.113.7", null))).toBe("203.0.113.7");
  });

  it("ignores a forged forwarded header without CLIENT_IP_HEADER", () => {
    const forged = request({
      "x-forwarded-for": "198.51.100.1",
      "x-real-ip": "198.51.100.2",
      "cf-connecting-ip": "198.51.100.3",
      [CLIENT_ADDRESS_HEADER]: "198.51.100.4",
    });
    expect(addressOf(withClientAddress(forged, "203.0.113.7", null))).toBe("203.0.113.7");
  });

  it("is the right-most entry of CLIENT_IP_HEADER from a trusted proxy", () => {
    // The client wrote the first entry; the proxy appended the last.
    const proxied = request({ "x-forwarded-for": "198.51.100.1, 203.0.113.9" });
    expect(addressOf(withClientAddress(proxied, "10.0.0.2", BEHIND_PROXY))).toBe("203.0.113.9");
  });

  it("ignores CLIENT_IP_HEADER on a connection from anyone but a trusted proxy", () => {
    // A process on the host, or a container on compose's network, reaching the port directly.
    const forged = request({ "x-forwarded-for": "198.51.100.1" });
    expect(addressOf(withClientAddress(forged, "10.0.0.3", BEHIND_PROXY))).toBe("10.0.0.3");
    expect(addressOf(withClientAddress(forged, "2001:db8::7", BEHIND_PROXY))).toBe("2001:db8::7");
  });

  it("matches a peer against a trusted range", () => {
    const proxied = request({ "x-forwarded-for": "203.0.113.9" });
    const range = behind("172.16.0.0/12");
    expect(addressOf(withClientAddress(proxied, "172.18.0.1", range))).toBe("203.0.113.9");
    expect(addressOf(withClientAddress(proxied, "172.32.0.1", range))).toBe("172.32.0.1");
  });

  it("matches an IPv6 peer, and an IPv4 peer mapped into IPv6, as the address it is", () => {
    const proxied = request({ "x-forwarded-for": "2001:db8::9" });
    const trusted = behind("fd00::/8, 10.0.0.0/8");
    expect(addressOf(withClientAddress(proxied, "fd12::1", trusted))).toBe("2001:db8::9");
    expect(addressOf(withClientAddress(proxied, "::ffff:10.1.2.3", trusted))).toBe("2001:db8::9");
    expect(addressOf(withClientAddress(proxied, "::ffff:11.1.2.3", trusted))).toBe("11.1.2.3");
    expect(addressOf(withClientAddress(proxied, "fe80::1", trusted))).toBe("fe80::1");
  });

  it("walks the header right to left past trusted proxies, to the first entry none of them is", () => {
    // A CDN's edge (10.1.0.0/16) in front of the proxy (10.0.0.2).
    const trusted = behind("10.0.0.2, 10.1.0.0/16");
    const chain = request({ "x-forwarded-for": "198.51.100.1, 203.0.113.9, 10.1.4.4" });
    expect(addressOf(withClientAddress(chain, "10.0.0.2", trusted))).toBe("203.0.113.9");
    const mapped = request({ "x-forwarded-for": "203.0.113.9, ::ffff:10.1.4.4" });
    expect(addressOf(withClientAddress(mapped, "10.0.0.2", trusted))).toBe("203.0.113.9");
  });

  it("is the left-most entry when every entry is a trusted proxy", () => {
    const trusted = behind("10.0.0.0/8");
    const chain = request({ "x-forwarded-for": "10.9.9.9, 10.1.4.4" });
    expect(addressOf(withClientAddress(chain, "10.0.0.2", trusted))).toBe("10.9.9.9");
  });

  it("is none from a trusted proxy whose header names none", () => {
    expect(addressOf(withClientAddress(request(), "10.0.0.2", BEHIND_PROXY))).toBeNull();
    const empty = request({ "x-forwarded-for": "" });
    expect(addressOf(withClientAddress(empty, "10.0.0.2", BEHIND_PROXY))).toBeNull();
  });

  it("stops at an entry that is not an address, and leaves it out", () => {
    const trusted = behind("10.0.0.0/8");
    const last = request({ "x-forwarded-for": "198.51.100.1, unknown" });
    expect(addressOf(withClientAddress(last, "10.0.0.2", trusted))).toBeNull();
    // Not stepped over to the client's own claim further left.
    const middle = request({ "x-forwarded-for": "198.51.100.1, unknown, 10.1.4.4" });
    expect(addressOf(withClientAddress(middle, "10.0.0.2", trusted))).toBeNull();
  });

  it("is never the root's own header as the client sent it", () => {
    const forged = request({ [CLIENT_ADDRESS_HEADER]: "198.51.100.4" });
    expect(addressOf(withClientAddress(forged, "not an address", null))).toBeNull();
    expect(addressOf(withClientAddress(forged, "10.0.0.2", BEHIND_PROXY))).toBeNull();
  });

  it("reads an IPv4 address mapped into IPv6 as the IPv4 address", () => {
    expect(addressOf(withClientAddress(request(), "::ffff:203.0.113.7", null))).toBe("203.0.113.7");
    expect(addressOf(withClientAddress(request(), "2001:db8::1", null))).toBe("2001:db8::1");
  });
});

describe("TRUSTED_PROXIES", () => {
  it("lists addresses and ranges, IPv4 and IPv6, separated by commas", () => {
    const trusted = trustedProxiesOf(
      " 172.18.0.1 ,10.0.0.0/8, fd00::/8,2001:db8::1,::ffff:192.0.2.1, 198.51.100.7/24, ::/96",
    );
    for (const address of ["172.18.0.1", "10.200.0.1", "fd00::1", "2001:db8::1", "192.0.2.1"]) {
      expect(trusted.includes(address)).toBe(true);
    }
    for (const address of ["172.18.0.2", "11.0.0.1", "fe00::1", "2001:db8::2", "192.0.2.2"]) {
      expect(trusted.includes(address)).toBe(false);
    }
    // A range written with host bits set is its network's.
    expect(trusted.includes("198.51.100.200")).toBe(true);
    expect(trusted.includes("198.51.101.1")).toBe(false);
  });

  it.each([
    // Private, shared, loopback, and link-local ranges, which no peer on the internet connects
    // from, count for nothing however wide.
    "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,127.0.0.0/8,169.254.0.0/16",
    "::1,fc00::/7,fe80::/10",
    // Public ranges up to a /8 of IPv4 or a /24 of IPv6 together, as a CDN's list is.
    "8.0.0.0/8",
    "104.16.0.0/13,172.64.0.0/13,162.158.0.0/15,8.0.0.0/9",
    "2400:cb00::/24",
    "2606:4700::/32,2a06:98c0::/29,2400:cb00::/32",
    "8.0.0.0/8,2400:cb00::/24",
    // An address translated into IPv6 counts as the IPv4 address it stands for.
    "64:ff9b::808:808,64:ff9b::900:0/105",
    // Likewise in a prefix an operator takes from NAT64's local-use block (RFC 8215), up to the
    // limit: a /9's and a /105's 2^23 addresses each make a /8's 2^24.
    "64:ff9b:1:abcd::808:808",
    "8.0.0.0/9,64:ff9b:1:abcd::/105",
  ])("accepts %j", (value) => {
    expect(() => trustedProxiesOf(value)).not.toThrow();
  });

  it("counts a network-specific NAT64 prefix as IPv6, which it cannot be told from", () => {
    // ADR 0079, amendment of 2026-12-16: a /96 of it holds 2^32 addresses, far under a /24.
    expect(() => trustedProxiesOf("2001:db8:64::/96")).not.toThrow();
  });

  it.each([
    "0.0.0.0/0",
    // Together almost every address, though no range alone is every one.
    "0.0.0.0/1,128.0.0.0/1",
    "2000::/3",
    // More public addresses than a /8 of IPv4 or a /24 of IPv6, in one range or several.
    "8.0.0.0/7",
    "8.0.0.0/8,9.0.0.1",
    "2400::/23",
    "2400:cb00::/24,2606:4700::/128",
    // A range holding a private one counts whole: it holds public addresses too.
    "0.0.0.0/4",
    "10.0.0.0/7",
    "10.0.0.0/1,172.16.0.0/1",
    "fd00::/3",
    // Translated addresses (NAT64, Teredo) stand for IPv4 peers: as many as a /0 here.
    "64:ff9b::/96",
    "64:ff9b::/64",
    "64:ff9b:1::/48",
    "2001::/32",
    // An address or range in NAT64's well-known or local-use prefix counts toward IPv4's limit.
    "8.0.0.0/8,64:ff9b::808:808",
    "8.0.0.0/8,64:ff9b:1:abcd::808:808",
    "8.0.0.0/9,64:ff9b:1:abcd::/104",
    "64:ff9b:1:abcd::/96",
    // A range holding the local-use block counts its translated addresses too.
    "64:ff9b::/32",
  ])("refuses %j, which trusts too much of the internet, naming the variable", (value) => {
    let caught: unknown;
    try {
      trustedProxiesOf(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigurationError);
    expect((caught as ConfigurationError).variable).toBe("TRUSTED_PROXIES");
    expect((caught as ConfigurationError).message).toMatch(/public addresses/);
    expect((caught as ConfigurationError).message).not.toContain(value);
  });

  it.each([
    "proxy.example.test",
    "10.0.0.0/33",
    "fd00::/129",
    "10.0.0.0/",
    "10.0.0.0/08",
    "10.0.0.0/-1",
    "10.0.0.0/8/8",
    "10.0.0.1,",
    "10.0.0.1,,10.0.0.2",
    "fe80::1%eth0",
    "::ffff:10.0.0.0/104",
    "::ffff:10.0.0.0/8",
    "::/0",
    // IPv6 ranges that reach into the IPv4-mapped space, which every IPv4 peer would match.
    "::ffff:0:0/96",
    "::ffff:ac12:0/112",
    "::/1",
    "::/64",
    "010.0.0.1",
    // Malformed, whatever else the list holds: an entry that is not one is refused as such.
    "0.0.0.0/0,proxy.example.test",
  ])("refuses %j, naming the variable and never its value", (value) => {
    let caught: unknown;
    try {
      trustedProxiesOf(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigurationError);
    expect((caught as ConfigurationError).variable).toBe("TRUSTED_PROXIES");
    expect((caught as ConfigurationError).message).toMatch(/must list IP addresses/);
    expect((caught as ConfigurationError).message).not.toContain(value);
  });
});
