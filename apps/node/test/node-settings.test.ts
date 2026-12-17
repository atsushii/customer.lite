// SPDX-License-Identifier: AGPL-3.0-only
import { ConfigurationError } from "@customer-lite/composition";
import { describe, expect, it } from "vitest";
import { run } from "../src/main";
import { nodeSettingsOf, refuseUnsupportedSettings } from "../src/node-settings";

const DATABASE_URL = "postgres://customer_lite_app:app-password-value@127.0.0.1:5432/customer_lite";

/** What `run` throws: a ConfigurationError naming `variable`, with no value of `env` in it. */
function refusal(run: () => unknown, variable: string, env: Record<string, string>): string {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConfigurationError);
  const error = caught as ConfigurationError;
  expect(error.variable).toBe(variable);
  expect(error.message.startsWith(`${variable} `)).toBe(true);
  for (const value of Object.values(env)) {
    if (value.length > 4) expect(error.message).not.toContain(value);
  }
  return error.message;
}

// The start refusals of ADR 0079 (decisions 16, 23, and the Deferred provisioning runner):
// each names its variable, never its value.
describe("what the Node root refuses at start", () => {
  it.each([
    ["CUSTOMER_LITE_CLOUD", { CUSTOMER_LITE_CLOUD: "managed-service" }],
    ["PROVIDER_PROVISIONING", { PROVIDER_PROVISIONING: "ses" }],
    ["PROVIDER_PROVISIONING", { PROVIDER_PROVISIONING: "fake" }],
    // Better Auth relaxes its checks under these (its getIP falls back to a localhost address
    // every such request shares), so the process runs only as production.
    ["NODE_ENV", { NODE_ENV: "development" }],
    ["NODE_ENV", { NODE_ENV: "test" }],
    ["NODE_ENV", { NODE_ENV: "staging" }],
    ["TEST", { TEST: "true" }],
    ["TEST", { TEST: "1" }],
  ])("refuses %s, naming it", (variable, env) => {
    refusal(() => refuseUnsupportedSettings(env), variable, env);
  });

  it("starts with NODE_ENV production or unset, and TEST unset or empty", () => {
    expect(() => refuseUnsupportedSettings({ NODE_ENV: "production" })).not.toThrow();
    expect(() => refuseUnsupportedSettings({ NODE_ENV: "", TEST: "" })).not.toThrow();
  });

  it("starts with MCP OAuth off, no bootstrap token, and manual provisioning", () => {
    expect(() =>
      refuseUnsupportedSettings({ MCP_OAUTH: "false", PROVIDER_PROVISIONING: "manual" }),
    ).not.toThrow();
    expect(() => refuseUnsupportedSettings({})).not.toThrow();
  });

  // Sign-in and MCP OAuth run on Postgres (decision 22, row A1).
  it("starts with MCP OAuth on and a bootstrap token", () => {
    expect(() =>
      refuseUnsupportedSettings({
        MCP_OAUTH: "true",
        BOOTSTRAP_TOKEN: `cl_boot_${"b".repeat(32)}`,
      }),
    ).not.toThrow();
  });
});

describe("the Node root's own settings", () => {
  it("reads the database, the ports, the client address header, and the proxies trusted to write it", () => {
    const settings = nodeSettingsOf({
      DATABASE_URL,
      MIGRATION_DATABASE_URL: "postgres://owner:owner-password@127.0.0.1/customer_lite",
      PORT: "8080",
      TRACKER_PORT: "8081",
      CLIENT_IP_HEADER: "X-Forwarded-For",
      TRUSTED_PROXIES: "172.18.0.1",
    });
    expect(settings).toMatchObject({
      databaseUrl: DATABASE_URL,
      appRole: "customer_lite_app",
      migrationDatabaseUrl: "postgres://owner:owner-password@127.0.0.1/customer_lite",
      port: 8080,
      trackerPort: 8081,
      forwarding: { header: "x-forwarded-for" },
    });
    expect(settings.forwarding?.trustedProxies.includes("172.18.0.1")).toBe(true);
    expect(settings.forwarding?.trustedProxies.includes("172.18.0.2")).toBe(false);
  });

  it("listens on 3000 and 3001, applies no migration, and reads no forwarded header by default", () => {
    expect(nodeSettingsOf({ DATABASE_URL })).toMatchObject({
      migrationDatabaseUrl: null,
      port: 3000,
      trackerPort: 3001,
      forwarding: null,
    });
  });

  // Without the list, the header would be believed from any connection (amendment of 2026-12-13).
  it("refuses CLIENT_IP_HEADER without TRUSTED_PROXIES, naming TRUSTED_PROXIES", () => {
    const env = { DATABASE_URL, CLIENT_IP_HEADER: "X-Forwarded-For" };
    expect(refusal(() => nodeSettingsOf(env), "TRUSTED_PROXIES", env)).toMatch(/CLIENT_IP_HEADER/);
  });

  it("refuses TRUSTED_PROXIES without CLIENT_IP_HEADER, naming CLIENT_IP_HEADER", () => {
    const env = { DATABASE_URL, TRUSTED_PROXIES: "172.18.0.1" };
    expect(refusal(() => nodeSettingsOf(env), "CLIENT_IP_HEADER", env)).toMatch(/TRUSTED_PROXIES/);
  });

  it("refuses a missing DATABASE_URL", () => {
    refusal(() => nodeSettingsOf({}), "DATABASE_URL", {});
  });

  it.each([
    ["DATABASE_URL", { DATABASE_URL: "postgres://app:pw-value-1@db.example.test/cl" }],
    [
      "DATABASE_URL",
      { DATABASE_URL: "postgres://app:pw-value-1@db.example.test/cl?sslmode=require" },
    ],
    [
      "MIGRATION_DATABASE_URL",
      {
        DATABASE_URL,
        MIGRATION_DATABASE_URL: "postgres://owner:pw-value-2@db.example.test/cl?sslmode=prefer",
      },
    ],
  ])("refuses %s without sslmode=verify-full off the local host, naming it", (variable, env) => {
    expect(refusal(() => nodeSettingsOf(env), variable, env)).toMatch(/sslmode=verify-full/);
  });

  it("refuses a DATABASE_URL that names no user when migrations run at start", () => {
    const env = {
      DATABASE_URL: "postgres://127.0.0.1/customer_lite",
      MIGRATION_DATABASE_URL: "postgres://owner:owner-password@127.0.0.1/customer_lite",
    };
    refusal(() => nodeSettingsOf(env), "DATABASE_URL", env);
  });

  it.each([
    ["PORT", { DATABASE_URL, PORT: "http" }],
    ["PORT", { DATABASE_URL, PORT: "70000" }],
    ["TRACKER_PORT", { DATABASE_URL, TRACKER_PORT: "tracker" }],
    ["TRACKER_PORT", { DATABASE_URL, TRACKER_PORT: "70000" }],
    ["TRACKER_PORT", { DATABASE_URL, TRACKER_PORT: "0" }],
    [
      "CLIENT_IP_HEADER",
      { DATABASE_URL, CLIENT_IP_HEADER: "x forwarded for", TRUSTED_PROXIES: "172.18.0.1" },
    ],
    [
      "TRUSTED_PROXIES",
      { DATABASE_URL, CLIENT_IP_HEADER: "X-Forwarded-For", TRUSTED_PROXIES: "proxy.internal" },
    ],
    // The header first, whether or not the list is set.
    ["CLIENT_IP_HEADER", { DATABASE_URL, CLIENT_IP_HEADER: "x forwarded for" }],
  ])("refuses a malformed %s, naming it", (variable, env) => {
    refusal(() => nodeSettingsOf(env), variable, env);
  });
});

describe("the tracker's start", () => {
  it.each(["tracker", "all"])(
    "%s refuses a malformed TRACKER_PORT, naming it, before it opens the database",
    async (command) => {
      const env = { DATABASE_URL, TRACKER_PORT: "31-tracker" };
      const error = await run(command, env).then(
        () => null,
        (error: unknown) => error,
      );
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).variable).toBe("TRACKER_PORT");
      expect((error as ConfigurationError).message).not.toContain("31-tracker");
    },
  );
});

describe("the client address settings at start", () => {
  it.each(["api", "tracker", "all"])(
    "%s refuses CLIENT_IP_HEADER without TRUSTED_PROXIES before it opens the database",
    async (command) => {
      const error = await run(command, { DATABASE_URL, CLIENT_IP_HEADER: "X-Forwarded-For" }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).variable).toBe("TRUSTED_PROXIES");
    },
  );
});
