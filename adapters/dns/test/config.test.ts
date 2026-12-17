// SPDX-License-Identifier: AGPL-3.0-only
import { dkimRecords, dmarcRecord, ownershipRecord } from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOH_URL,
  dnsConfigFromEnv,
  DnsConfigurationError,
  fakeDnsRecordCheck,
} from "../src/index";

// `DNS_RESOLVER` and `DOH_URL` (ADR 0039, "DNS checks in development and tests").

const provisioningFake = { provisioningFake: true };
const realProvisioning = { provisioningFake: false };

describe("dnsConfigFromEnv", () => {
  it("is DoH at the public default when nothing is set, in either mode", () => {
    for (const mode of [provisioningFake, realProvisioning]) {
      expect(dnsConfigFromEnv({}, mode)).toEqual({ resolver: "doh", dohUrl: DEFAULT_DOH_URL });
      expect(dnsConfigFromEnv({ DNS_RESOLVER: "doh", DOH_URL: "" }, mode)).toEqual({
        resolver: "doh",
        dohUrl: DEFAULT_DOH_URL,
      });
    }
  });

  it("takes DOH_URL", () => {
    expect(
      dnsConfigFromEnv({ DOH_URL: "https://dns.example.test/resolve" }, realProvisioning),
    ).toEqual({
      resolver: "doh",
      dohUrl: "https://dns.example.test/resolve",
    });
  });

  it("selects the fake only while the provisioning fake is in effect", () => {
    expect(dnsConfigFromEnv({ DNS_RESOLVER: "fake" }, provisioningFake)).toEqual({
      resolver: "fake",
    });
    expect(() => dnsConfigFromEnv({ DNS_RESOLVER: "fake" }, realProvisioning)).toThrow(
      new DnsConfigurationError(
        "DNS_RESOLVER",
        "can be fake only with PROVIDER_PROVISIONING=fake in effect",
      ),
    );
  });

  it.each([
    [{ DNS_RESOLVER: "system" }, "DNS_RESOLVER must be doh or fake"],
    [{ DOH_URL: "not a url" }, "DOH_URL is not a URL"],
    [{ DOH_URL: "http://dns.example.test/resolve" }, "DOH_URL must be https"],
    [{ DOH_URL: "https://user:s3cret@dns.example.test/" }, "DOH_URL must not carry credentials"],
  ])("refuses %j, naming the variable but not its value", (env, message) => {
    let error: unknown;
    try {
      dnsConfigFromEnv(env, provisioningFake);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DnsConfigurationError);
    expect((error as Error).message).toBe(message);
  });
});

const expected = [
  ownershipRecord("example.test", "tok_mine"),
  ...dkimRecords("example.test", ["t1"], "dkim.provider.test"),
  dmarcRecord("example.test"),
];

describe("the fake DNS check", () => {
  it("answers every expected record as present", async () => {
    expect(await fakeDnsRecordCheck(expected)).toEqual(
      expected.map((record) => ({ ...record, state: "present" })),
    );
  });
});
