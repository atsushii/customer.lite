// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { hostKeyOf, ipKeyOf } from "../src/limit-keys";

// The keys of every per-IP and per-host limit (ADR 0051): one helper each, so
// no limit keys a client differently.

describe("ipKeyOf", () => {
  it("keys IPv4 by the whole address", () => {
    expect(ipKeyOf("198.51.100.7")).toBe("198.51.100.7");
    expect(ipKeyOf(" 198.51.100.7 ")).toBe("198.51.100.7");
    expect(ipKeyOf("198.51.100.8")).not.toBe(ipKeyOf("198.51.100.7"));
    expect(ipKeyOf("::ffff:198.51.100.7")).toBe("198.51.100.7");
  });

  it("keys IPv6 by its /64, so one host cannot rotate through its own prefix", () => {
    const one = ipKeyOf("2001:db8:1:2::1");
    expect(one).not.toBeNull();
    expect(ipKeyOf("2001:DB8:1:2:ffff:eeee:dddd:cccc")).toBe(one);
    expect(ipKeyOf("2001:db8:1:3::1")).not.toBe(one);
  });

  it("is null for anything that is not one IP address", () => {
    for (const value of [
      null,
      undefined,
      "",
      "unknown",
      "198.51.100.7, 203.0.113.9",
      "999.1.1.1",
    ]) {
      expect([value, ipKeyOf(value)]).toEqual([value, null]);
    }
  });
});

describe("hostKeyOf", () => {
  it("keys an https URL by its host, lowercased and without trailing dots", () => {
    expect(hostKeyOf("https://Client.Example./c.json")).toBe("client.example");
    expect(hostKeyOf("https://client.example/other.json")).toBe("client.example");
    expect(hostKeyOf("https://client.example:8443/c.json")).toBe("client.example");
  });

  it("is null for a URL that is not https, or not a URL", () => {
    for (const value of ["http://client.example/c.json", "client.example", "", "https://"]) {
      expect([value, hostKeyOf(value)]).toEqual([value, null]);
    }
  });
});
