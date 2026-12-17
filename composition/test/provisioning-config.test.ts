// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { ProvisioningRunners } from "../src/ports";
import { provisioningConfigFromEnv as configFrom } from "../src/provisioning";
import { ConfigurationError, type Settings } from "../src/settings";

// `PROVIDER_PROVISIONING` and the runner's settings (ADR 0039): what each value selects, and every
// value refused as a configuration error naming its variable, never quoting the value.

const regions = { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", "ap-southeast-2"] };

/** The root's runners, which the parse hands back as they are. */
const runners: ProvisioningRunners = { wake: async () => {} };

/** The parse with the root's runners. */
function provisioningConfigFromEnv(env: Settings, withRegions: typeof regions | null) {
  return configFrom(env, withRegions, () => runners);
}

/** These settings alone; nothing provisioning-related set otherwise. */
function envWith(settings: Settings): Settings {
  return { ...settings };
}

function refusal(settings: Settings, withRegions = regions) {
  try {
    provisioningConfigFromEnv(envWith(settings), withRegions);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    const { variable, message } = error as ConfigurationError;
    // The words of the settings' own vocabulary may appear; no other value does.
    for (const value of Object.values(settings)) {
      if (value !== "" && !["1", "stg", "fake", "manual", "ses"].includes(value)) {
        expect(message).not.toContain(value);
      }
    }
    return variable;
  }
  throw new Error("the settings were accepted");
}

describe("provisioning configuration (ADR 0039)", () => {
  it("provisions nothing by default, and with manual", () => {
    expect(provisioningConfigFromEnv(envWith({}), regions)).toEqual({ mode: "manual" });
    expect(provisioningConfigFromEnv(envWith({ PROVIDER_PROVISIONING: "manual" }), null)).toEqual({
      mode: "manual",
    });
  });

  it("runs the fake outside cloud mode, with the default settings", () => {
    expect(provisioningConfigFromEnv(envWith({ PROVIDER_PROVISIONING: "fake" }), regions)).toEqual({
      mode: "fake",
      runners,
      regions,
      settings: {
        intervalMs: 1000,
        tenantPrefix: null,
        environment: "customer-lite",
        callLimits: [],
        probeDomains: new Map(),
        limits: { maxClaimHolding: 10, maxUnverified: 3, maxAddsPerDay: 10 },
      },
      dns: { resolver: "doh", dohUrl: "https://cloudflare-dns.com/dns-query" },
    });
  });

  it("reads the interval, the tenant prefix, which is also the environment tag, the call limits, and the domain limits the claim applies", () => {
    const config = provisioningConfigFromEnv(
      envWith({
        PROVIDER_PROVISIONING: "fake",
        DNS_RESOLVER: "fake",
        PROVISIONING_INTERVAL_MS: "2000",
        TENANT_PREFIX: "stg",
        SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE: "2",
        PROVISIONING_CALL_LIMITS: JSON.stringify([
          { operations: ["createDomain", "deleteDomain"], windowMs: 300_000, max: 25 },
          { operations: ["deleteDomain"], windowMs: 3_600_000, max: 4 },
        ]),
      }),
      regions,
    );
    expect(config).toMatchObject({
      mode: "fake",
      dns: { resolver: "fake" },
      settings: {
        intervalMs: 2000,
        tenantPrefix: "stg",
        environment: "stg",
        callLimits: [
          { operations: ["createDomain", "deleteDomain"], windowMs: 300_000, max: 25 },
          { operations: ["deleteDomain"], windowMs: 3_600_000, max: 4 },
        ],
        limits: { maxClaimHolding: 10, maxUnverified: 2, maxAddsPerDay: 10 },
      },
    });
  });

  // ADR 0039, amendment "An installation-owned probe identity": the probe reads the installation's
  // own identity, in the default Region, never a workspace's.
  it("reads the installation's probe domain for the default Region, in its normal form", () => {
    const probeDomains = (value: string) =>
      (
        provisioningConfigFromEnv(
          envWith({ PROVIDER_PROVISIONING: "fake", PROVISIONING_PROBE_DOMAIN: value }),
          regions,
        ) as { settings: { probeDomains: ReadonlyMap<string, string> } }
      ).settings.probeDomains;
    expect(probeDomains("Mail.Example.TEST.")).toEqual(
      new Map([["eu-west-1", "mail.example.test"]]),
    );
    expect(probeDomains("")).toEqual(new Map());
  });

  it.each(["probe@mail.example.test", "https://mail.example.test", "localhost"])(
    "refuses %s as the probe domain",
    (value) => {
      expect(refusal({ PROVIDER_PROVISIONING: "fake", PROVISIONING_PROBE_DOMAIN: value })).toBe(
        "PROVISIONING_PROBE_DOMAIN",
      );
    },
  );

  // ADR 0039: the managed service never claims a domain it cannot provision.
  it("treats the fake as manual in cloud mode", () => {
    expect(
      provisioningConfigFromEnv(
        envWith({ PROVIDER_PROVISIONING: "fake", CUSTOMER_LITE_CLOUD: "1" }),
        regions,
      ),
    ).toEqual({ mode: "manual" });
  });

  // ADR 0039: no installation that creates real identities skips the ownership proof.
  it("refuses DNS_RESOLVER=fake unless the provisioning fake is in effect", () => {
    expect(refusal({ DNS_RESOLVER: "fake" })).toBe("DNS_RESOLVER");
    expect(refusal({ DNS_RESOLVER: "fake", PROVIDER_PROVISIONING: "manual" })).toBe("DNS_RESOLVER");
    expect(
      refusal({ DNS_RESOLVER: "fake", PROVIDER_PROVISIONING: "fake", CUSTOMER_LITE_CLOUD: "1" }),
    ).toBe("DNS_RESOLVER");
    expect(
      refusal({ DNS_RESOLVER: "fake", PROVIDER_PROVISIONING: "ses", TENANT_PREFIX: "stg" }),
    ).toBe("DNS_RESOLVER");
    expect(refusal({ DNS_RESOLVER: "bind9" })).toBe("DNS_RESOLVER");
    expect(refusal({ DOH_URL: "http://resolver.example.test/dns-query" })).toBe("DOH_URL");
  });

  it("requires TENANT_PREFIX in cloud mode, which the managed service's IAM policies match", () => {
    expect(refusal({ PROVIDER_PROVISIONING: "ses", CUSTOMER_LITE_CLOUD: "1" })).toBe(
      "TENANT_PREFIX",
    );
  });

  /** `EMAIL_PROVIDER=ses` with its settings and the provisioning user's own key. */
  const ses = {
    PROVIDER_PROVISIONING: "ses",
    EMAIL_PROVIDER: "ses",
    SES_REGION: "eu-west-1",
    SES_REGIONS: "eu-west-1,ap-southeast-2",
    SES_ACCESS_KEY_ID: "AKIASENDINGEXAMPLE",
    SES_SECRET_ACCESS_KEY: "sending/secret+key",
    SES_PROVISIONING_ACCESS_KEY_ID: "AKIAPROVISIONINGEXAMPLE",
    SES_PROVISIONING_SECRET_ACCESS_KEY: "provisioning/secret+key",
    SES_ACCOUNT_ID: "123456789012",
    SES_CONFIGURATION_SET_TRANSACTIONAL: "cl-transactional-{region}",
    SES_CONFIGURATION_SET_MARKETING: "cl-marketing-{region}",
  };

  it("provisions through SES with the provisioning credential, in the send path's Regions", () => {
    const config = provisioningConfigFromEnv(
      envWith({
        ...ses,
        CUSTOMER_LITE_CLOUD: "1",
        TENANT_PREFIX: "stg",
        PROVISIONING_PROBE_DOMAIN: "mail.example.test",
      }),
      regions,
    );
    expect(config).toMatchObject({
      mode: "ses",
      regions,
      settings: { tenantPrefix: "stg", environment: "stg" },
      ses: {
        accessKeyId: "AKIAPROVISIONINGEXAMPLE",
        accountId: "123456789012",
        regions,
      },
    });
  });

  it("requires the probe domain with SES in cloud mode, so the tenant read never stands in", () => {
    expect(refusal({ ...ses, CUSTOMER_LITE_CLOUD: "1", TENANT_PREFIX: "stg" })).toBe(
      "PROVISIONING_PROBE_DOMAIN",
    );
  });

  it("refuses ses without EMAIL_PROVIDER=ses or the provisioning user's own credential", () => {
    expect(refusal({ ...ses, EMAIL_PROVIDER: "fake" })).toBe("EMAIL_PROVIDER");
    expect(refusal({ ...ses, SES_PROVISIONING_SECRET_ACCESS_KEY: "" })).toBe(
      "SES_PROVISIONING_SECRET_ACCESS_KEY",
    );
    expect(refusal({ ...ses, SES_PROVISIONING_ACCESS_KEY_ID: "AKIASENDINGEXAMPLE" })).toBe(
      "SES_PROVISIONING_ACCESS_KEY_ID",
    );
    expect(refusal({ ...ses, SES_ACCOUNT_ID: "12345" })).toBe("SES_ACCOUNT_ID");
    // The DNS check is real with SES: the development resolver is refused.
    expect(refusal({ ...ses, DNS_RESOLVER: "fake" })).toBe("DNS_RESOLVER");
  });

  it("refuses a runner without Regions or without the root's runners", () => {
    expect(refusal({ PROVIDER_PROVISIONING: "fake" }, null as never)).toBe("SES_REGION");
    const unbound = () => {
      throw new ConfigurationError("PROVISIONING_RUNNERS", "must be bound");
    };
    expect(() => configFrom({ PROVIDER_PROVISIONING: "fake" }, regions, unbound)).toThrow(
      expect.objectContaining({ variable: "PROVISIONING_RUNNERS" }),
    );
    // Asked for only where a runner provisions.
    expect(configFrom({}, regions, unbound)).toEqual({ mode: "manual" });
  });

  it("refuses malformed settings, naming each variable", () => {
    const fake = { PROVIDER_PROVISIONING: "fake" };
    expect(refusal({ PROVIDER_PROVISIONING: "amazon-ses" })).toBe("PROVIDER_PROVISIONING");
    // Above 30 s, a Durable Object evicted between a tenant read and its ARN-named call could
    // read the tenant again on every wake (ADR 0039, amendment "Tenant calls first, and a
    // refused identity read").
    for (const value of ["0", "-5", "1.5", "1e3", "soon", "30001", "120000"]) {
      expect(refusal({ ...fake, PROVISIONING_INTERVAL_MS: value })).toBe(
        "PROVISIONING_INTERVAL_MS",
      );
    }
    for (const value of ["stg_eu", "a".repeat(21), "stg.eu", "stg eu"]) {
      expect(refusal({ ...fake, TENANT_PREFIX: value })).toBe("TENANT_PREFIX");
    }
    for (const value of [
      "not json",
      "{}",
      JSON.stringify([{ operations: ["sendEmail"], windowMs: 1000, max: 1 }]),
      JSON.stringify([{ operations: [], windowMs: 1000, max: 1 }]),
      JSON.stringify([{ operations: ["createDomain"], windowMs: 0, max: 1 }]),
      JSON.stringify([{ operations: ["createDomain"], windowMs: 1000, max: 1.5 }]),
      JSON.stringify([{ operations: ["createDomain"], windowMs: 1000, max: 1, extra: 1 }]),
      JSON.stringify([null]),
    ]) {
      expect(refusal({ ...fake, PROVISIONING_CALL_LIMITS: value })).toBe(
        "PROVISIONING_CALL_LIMITS",
      );
    }
  });
});
