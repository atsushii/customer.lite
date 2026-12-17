// SPDX-License-Identifier: AGPL-3.0-only
import { APPROVAL_SECURITY_HEADERS } from "@customer-lite/surface-http";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SENDING_DOMAIN_LIMITS, type DeliveryJob } from "@customer-lite/core";
import {
  ConfigurationError,
  linkTrackingFromEnv,
  mailFromLabelFromEnv,
  sendingDomainLimitsFromEnv,
  webhookCipherFromEnv,
  webhookOwnHosts,
} from "../src/config";
import { createWorker } from "../src/worker";
import { sesTestEnv, unusedSystemMail } from "./fixture";
import { clock } from "./worker";

// A setting the Worker cannot run with fails every request with an internal
// error and a log line naming the variable, before any action runs.

afterEach(() => vi.restoreAllMocks());

const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

async function serve(overrides: Partial<Cloudflare.Env>, path: string, init?: RequestInit) {
  const worker = createWorker({ clock });
  return worker.fetch!(
    new Request(`https://api.test${path}`, init) as Parameters<NonNullable<typeof worker.fetch>>[0],
    { ...env, ...overrides },
    ctx,
  );
}

const systemMail = unusedSystemMail;
const emailDelivery = {
  SEND_APPROVAL_DELIVERY: "email",
  SYSTEM_MAIL: systemMail,
  SYSTEM_MAIL_FROM: "approvals@system.test",
};

const ses = sesTestEnv;
// An obviously fake test key, never a real secret.
const trackingKeys = JSON.stringify([
  { kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" },
]);
const sesVariables = [
  "SES_REGION",
  "SES_ACCESS_KEY_ID",
  "SES_SECRET_ACCESS_KEY",
  "SES_CONFIGURATION_SET_TRANSACTIONAL",
  "SES_CONFIGURATION_SET_MARKETING",
  "SES_EVENTS_SECRET",
] as const;

const requests: Array<[string, RequestInit?]> = [
  ["/api/metrics"],
  ["/api/openapi.json"],
  ["/mcp", { method: "POST", body: "{}" }],
  ["/approvals/prj_x/apl_x/decision", { method: "POST", body: "{}" }],
  ["/approvals/prj_x/apl_x"],
  ["/provider-events/ses", { method: "POST", body: "{}" }],
];

describe("worker configuration", () => {
  it.each<[string, Partial<Cloudflare.Env>, string]>([
    [
      "response delivery in cloud mode set to 1",
      { CUSTOMER_LITE_CLOUD: "1" },
      "SEND_APPROVAL_DELIVERY cannot be response in cloud mode (CUSTOMER_LITE_CLOUD is set)",
    ],
    [
      "response delivery in cloud mode",
      { CUSTOMER_LITE_CLOUD: "true" },
      "SEND_APPROVAL_DELIVERY cannot be response in cloud mode (CUSTOMER_LITE_CLOUD is set)",
    ],
    [
      "email delivery, the default, without the system mail binding",
      { SEND_APPROVAL_DELIVERY: undefined },
      "SYSTEM_MAIL is not bound to a send_email binding",
    ],
    [
      "email delivery without the system mail sender",
      { SEND_APPROVAL_DELIVERY: "email", SYSTEM_MAIL: systemMail },
      "SYSTEM_MAIL_FROM is not set",
    ],
    [
      "an unknown approval delivery",
      { SEND_APPROVAL_DELIVERY: "sms" },
      "SEND_APPROVAL_DELIVERY must be email or response",
    ],
    [
      "ADMIN_EMAILS in cloud mode",
      { CUSTOMER_LITE_CLOUD: "1", ...emailDelivery, ADMIN_EMAILS: "ada@approvers.test" },
      "ADMIN_EMAILS cannot be set in cloud mode (CUSTOMER_LITE_CLOUD is set)",
    ],
    [
      "ADMIN_EMAILS with an entry that is not an address",
      { ...emailDelivery, ADMIN_EMAILS: "ada@approvers.test, not an address" },
      "ADMIN_EMAILS must be a comma-separated list of email addresses",
    ],
    [
      "ADMIN_EMAILS that lists no addresses",
      { ...emailDelivery, ADMIN_EMAILS: "," },
      "ADMIN_EMAILS lists no addresses",
    ],
    [
      "ADMIN_EMAILS with response delivery",
      { ADMIN_EMAILS: "ada@approvers.test" },
      "ADMIN_EMAILS cannot be set with SEND_APPROVAL_DELIVERY=response, which gives the link to the caller",
    ],
    ["no app origin", { APP_ORIGIN: undefined }, "APP_ORIGIN is not set"],
    ...["15", "2.5", "-1", "a week"].map(
      (days) =>
        [
          `a purge grace period of ${days} days`,
          { WORKSPACE_PURGE_GRACE_DAYS: days },
          "WORKSPACE_PURGE_GRACE_DAYS must be a whole number of days from 0 to 14",
        ] as [string, Partial<Cloudflare.Env>, string],
    ),
    [
      "an SES_REGIONS entry that is not a Region",
      { SES_REGIONS: "eu-west-1,eu-west-1.attacker.example" },
      "SES_REGIONS is not an AWS Region name",
    ],
    [
      "SES_REGIONS without SES_REGION",
      { SES_REGIONS: "ap-southeast-2" },
      "SES_REGIONS does not include SES_REGION",
    ],
    [
      "an app origin with a path",
      { APP_ORIGIN: "https://app.test/x" },
      "APP_ORIGIN must be an http(s) origin without a path",
    ],
    [
      "an unknown email provider",
      { EMAIL_PROVIDER: "sendgrid" },
      "EMAIL_PROVIDER must be fake or ses",
    ],
    [
      "ses with an http app origin",
      { ...ses, APP_ORIGIN: "http://localhost:8787" },
      "APP_ORIGIN must be an https: origin with any email provider but fake (RFC 8058)",
    ],
    ...sesVariables.map(
      (variable) =>
        [
          `ses without ${variable}`,
          { ...ses, [variable]: undefined },
          `${variable} is not set`,
        ] as [string, Partial<Cloudflare.Env>, string],
    ),
    [
      "ses with a malformed account ID",
      { ...ses, SES_ACCOUNT_ID: "not-an-account" },
      "SES_ACCOUNT_ID is not a 12-digit AWS account ID",
    ],
    [
      "a malformed daily link cap",
      { SEND_APPROVAL_DAILY_LINK_CAP: "-1" },
      "SEND_APPROVAL_DAILY_LINK_CAP must be a positive integer",
    ],
    [
      "a malformed workspace cap",
      { MAX_WORKSPACES_PER_USER: "0" },
      "MAX_WORKSPACES_PER_USER must be a positive integer",
    ],
    [
      "a workspace cap in exponent form",
      { MAX_WORKSPACES_PER_USER: "1e1" },
      "MAX_WORKSPACES_PER_USER must be a positive integer",
    ],
    [
      "a workspace cap with spaces",
      { MAX_WORKSPACES_PER_USER: " 3" },
      "MAX_WORKSPACES_PER_USER must be a positive integer",
    ],
    [
      "no sending domains per workspace",
      { SENDING_DOMAINS_PER_WORKSPACE: "0" },
      "SENDING_DOMAINS_PER_WORKSPACE must be a positive integer",
    ],
    [
      "a fraction of unverified sending domains",
      { SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE: "1.5" },
      "SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE must be a positive integer",
    ],
    [
      "sending domain adds per day in words",
      { SENDING_DOMAINS_ADDED_PER_DAY: "ten" },
      "SENDING_DOMAINS_ADDED_PER_DAY must be a positive integer",
    ],
    [
      "a malformed confirmation lifetime",
      { SEND_CONFIRMATION_TTL: "15m" },
      "SEND_CONFIRMATION_TTL must be a positive integer",
    ],
    [
      "a prefetch window in minutes",
      { ENGAGEMENT_PREFETCH_WINDOW: "1m" },
      "ENGAGEMENT_PREFETCH_WINDOW must be a positive integer",
    ],
    [
      "a burst window of zero",
      { ENGAGEMENT_BURST_WINDOW: "0" },
      "ENGAGEMENT_BURST_WINDOW must be a positive integer",
    ],
    [
      "no recorded clicks per message",
      { ENGAGEMENT_MAX_COUNT_PER_MESSAGE: "0" },
      "ENGAGEMENT_MAX_COUNT_PER_MESSAGE must be a positive integer",
    ],
    [
      "a tracking origin on the app's host",
      { TRACKING_ORIGIN: "https://api.test", TRACKING_SIGNING_KEYS: trackingKeys },
      "TRACKING_ORIGIN must be on a host of its own, not the app, API, or MCP host",
    ],
    [
      "a tracking origin on the app's host with another port",
      { TRACKING_ORIGIN: "https://api.test:8443", TRACKING_SIGNING_KEYS: trackingKeys },
      "TRACKING_ORIGIN must be on a host of its own, not the app, API, or MCP host",
    ],
    [
      "a tracking origin with a path",
      { TRACKING_ORIGIN: "https://track.test/c", TRACKING_SIGNING_KEYS: trackingKeys },
      "TRACKING_ORIGIN must be an http(s) origin without a path",
    ],
    [
      "a tracking origin with user information",
      { TRACKING_ORIGIN: "https://user@track.test", TRACKING_SIGNING_KEYS: trackingKeys },
      "TRACKING_ORIGIN must be an http(s) origin without a path",
    ],
    [
      "ses with an http tracking origin",
      { ...ses, TRACKING_ORIGIN: "http://track.test", TRACKING_SIGNING_KEYS: trackingKeys },
      "TRACKING_ORIGIN must be an https: origin with any email provider but fake",
    ],
    [
      "tracking signing keys that are not JSON",
      { TRACKING_ORIGIN: "https://track.test", TRACKING_SIGNING_KEYS: "k1:test-only-fake" },
      "TRACKING_SIGNING_KEYS is not JSON",
    ],
    [
      "a tracking signing key that is too short",
      {
        TRACKING_ORIGIN: "https://track.test",
        TRACKING_SIGNING_KEYS: JSON.stringify([{ kid: "k1", secret: "test-only-short" }]),
      },
      "TRACKING_SIGNING_KEYS is refused: tracking key 1: the secret must be at least 32 printable ASCII characters without spaces",
    ],
    [
      "an app origin with user information, read as core reads origins (#146)",
      { APP_ORIGIN: "https://user@api.test" },
      "APP_ORIGIN must be an http(s) origin without a path",
    ],
    [
      "a zero confirmation rate limit",
      { SEND_CONFIRMATION_RATE_LIMIT: "0" },
      "SEND_CONFIRMATION_RATE_LIMIT must be a positive integer",
    ],
  ])("refuses every request with %s", async (_label, overrides, problem) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [path, init] of requests) {
      const response = await serve(overrides, path, init);
      expect({ path, status: response.status }).toEqual({ path, status: 500 });
      expect(await response.json()).toEqual({
        error: { code: "internal_error", message: "internal error" },
      });
      if (path.startsWith("/approvals/")) {
        for (const [name, value] of Object.entries(APPROVAL_SECURITY_HEADERS)) {
          expect({ path, [name]: response.headers.get(name) }).toEqual({ path, [name]: value });
        }
      }
    }
    expect(log.mock.calls).toEqual(requests.map(() => [`refusing to serve: ${problem}`]));
    // The line names the variable, never a configured value.
    const { EMAIL_PROVIDER: _provider, ...sesValues } = ses;
    for (const value of [...Object.values(sesValues), "test-only-fake", "test-only-short"]) {
      expect(JSON.stringify(log.mock.calls)).not.toContain(value);
    }
  });

  it("sends nothing while a setting is refused: every delivery job is retried", async () => {
    const sesFetch = vi.fn<typeof fetch>(() => {
      throw new Error("SES was called");
    });
    const worker = createWorker({ clock, sesFetch });
    const retry = vi.fn();
    const ack = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const job = {
      v: 1,
      kind: "deliver",
      workspaceId: "wsp_x",
      projectId: "prj_x",
      messageId: "msg_x",
    };
    const batch = {
      messages: [{ body: job, ack, retry }],
      retryAll: vi.fn(),
    } as unknown as MessageBatch<DeliveryJob>;
    await worker.queue!(batch, { ...env, ...ses, SES_EVENTS_SECRET: undefined }, ctx);
    // Each message is retried on its own, as webhook batches beside them are acknowledged apart.
    expect(retry.mock.calls).toEqual([[{ delaySeconds: 60 }]]);
    expect(ack).not.toHaveBeenCalled();
    expect(sesFetch).not.toHaveBeenCalled();
  });

  it("serves with the fake provider by default, by name, and with a complete SES configuration", async () => {
    expect((await serve({ EMAIL_PROVIDER: undefined }, "/api/openapi.json")).status).toBe(200);
    expect((await serve({ EMAIL_PROVIDER: "fake" }, "/api/openapi.json")).status).toBe(200);
    // RFC 8058 needs HTTPS only for a real provider: the fake one serves local development over http.
    expect(
      (
        await serve(
          { EMAIL_PROVIDER: "fake", APP_ORIGIN: "http://localhost:8787" },
          "/api/openapi.json",
        )
      ).status,
    ).toBe(200);
    expect((await serve(ses, "/api/openapi.json")).status).toBe(200);
  });

  it("serves with response delivery outside cloud mode", async () => {
    expect((await serve({}, "/api/openapi.json")).status).toBe(200);
    expect((await serve({ CUSTOMER_LITE_CLOUD: "" }, "/api/openapi.json")).status).toBe(200);
  });

  it("serves with email delivery, in cloud mode too, and with ADMIN_EMAILS outside it", async () => {
    expect((await serve(emailDelivery, "/api/openapi.json")).status).toBe(200);
    expect(
      (await serve({ ...emailDelivery, CUSTOMER_LITE_CLOUD: "1" }, "/api/openapi.json")).status,
    ).toBe(200);
    expect(
      (
        await serve(
          { ...emailDelivery, ADMIN_EMAILS: "ada@approvers.test, Bob@Approvers.test" },
          "/api/openapi.json",
        )
      ).status,
    ).toBe(200);
  });
});

describe("the MAIL FROM label (ADR 0039)", () => {
  it("take one lower-case DNS label as the MAIL FROM label, bounce when unset", () => {
    expect(mailFromLabelFromEnv({ ...env, MAIL_FROM_LABEL: "" })).toBe("bounce");
    expect(mailFromLabelFromEnv({ ...env, MAIL_FROM_LABEL: "mail-from1" })).toBe("mail-from1");
    expect(mailFromLabelFromEnv({ ...env, MAIL_FROM_LABEL: "a".repeat(63) })).toBe("a".repeat(63));
    for (const bad of [
      "Bounce",
      "-bounce",
      "bounce-",
      "mail.from",
      "a".repeat(64),
      "bou nce",
      "bøunce",
    ]) {
      expect(() => mailFromLabelFromEnv({ ...env, MAIL_FROM_LABEL: bad }), bad).toThrow(
        ConfigurationError,
      );
    }
  });
});

describe("sending domain limits (ADR 0039)", () => {
  it("are ADR 0039's while unset or empty", () => {
    const defaults = DEFAULT_SENDING_DOMAIN_LIMITS;
    expect(sendingDomainLimitsFromEnv(env)).toEqual(defaults);
    expect(
      sendingDomainLimitsFromEnv({
        ...env,
        SENDING_DOMAINS_PER_WORKSPACE: "",
        SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE: "",
        SENDING_DOMAINS_ADDED_PER_DAY: "",
      }),
    ).toEqual(defaults);
  });

  it("take each value from its setting", () => {
    expect(
      sendingDomainLimitsFromEnv({
        ...env,
        SENDING_DOMAINS_PER_WORKSPACE: "25",
        SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE: "5",
        SENDING_DOMAINS_ADDED_PER_DAY: "40",
      }),
    ).toEqual({ maxClaimHolding: 25, maxUnverified: 5, maxAddsPerDay: 40 });
  });

  it("default the unverified limit to the claim-holding one when only that is set below it", () => {
    expect(sendingDomainLimitsFromEnv({ ...env, SENDING_DOMAINS_PER_WORKSPACE: "2" })).toEqual({
      ...DEFAULT_SENDING_DOMAIN_LIMITS,
      maxClaimHolding: 2,
      maxUnverified: 2,
    });
    expect(
      sendingDomainLimitsFromEnv({
        ...env,
        SENDING_DOMAINS_PER_WORKSPACE: "2",
        SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE: "2",
      }),
    ).toMatchObject({ maxClaimHolding: 2, maxUnverified: 2 });
  });

  it("refuse more unverified domains than claim-holding ones, which would leave that limit no effect", () => {
    expect(() =>
      sendingDomainLimitsFromEnv({
        ...env,
        SENDING_DOMAINS_PER_WORKSPACE: "2",
        SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE: "3",
      }),
    ).toThrow(
      new ConfigurationError(
        "SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE",
        "must not exceed SENDING_DOMAINS_PER_WORKSPACE",
      ),
    );
  });
});

describe("the tracking origin (ADR 0055)", () => {
  it.each([
    ["the API's host (#145)", { API_ORIGIN: "https://rest.api.test" }, "https://rest.api.test."],
    ["MCP's host (#145)", { MCP_ORIGIN: "https://mcp.api.test" }, "https://mcp.api.test:8443"],
  ])("is refused on %s, with a trailing dot or another port too", (_case, hosts, origin) => {
    expect(() =>
      linkTrackingFromEnv({
        ...env,
        ...hosts,
        TRACKING_ORIGIN: origin,
        TRACKING_SIGNING_KEYS: trackingKeys,
      }),
    ).toThrow(
      new ConfigurationError(
        "TRACKING_ORIGIN",
        "must be on a host of its own, not the app, API, or MCP host",
      ),
    );
  });

  it("turns tracking off while either setting is unset or empty", () => {
    expect(linkTrackingFromEnv({ ...env, TRACKING_ORIGIN: "https://track.test" })).toBeNull();
    expect(linkTrackingFromEnv({ ...env, TRACKING_SIGNING_KEYS: trackingKeys })).toBeNull();
    expect(
      linkTrackingFromEnv({ ...env, TRACKING_ORIGIN: "", TRACKING_SIGNING_KEYS: trackingKeys }),
    ).toBeNull();
  });

  it("is on with both, on a host of its own", () => {
    const tracking = linkTrackingFromEnv({
      ...env,
      TRACKING_ORIGIN: "https://track.test",
      TRACKING_SIGNING_KEYS: trackingKeys,
    });
    expect(tracking?.origins.trackingOrigin).toBe("https://track.test");
    expect(tracking?.keys.signing.kid).toBe("k1");
  });
});

describe("webhook endpoints' settings (ADR 0059)", () => {
  it("refuses endpoints on the app, API, MCP, and tracking hosts", () => {
    const hosts = webhookOwnHosts({
      ...env,
      APP_ORIGIN: "https://app.hosts.test",
      API_ORIGIN: "https://api.hosts.test",
      MCP_ORIGIN: "https://mcp.hosts.test:8443",
      TRACKING_ORIGIN: "https://track.hosts.test",
    });
    expect(hosts.sort()).toEqual([
      "api.hosts.test",
      "app.hosts.test",
      "mcp.hosts.test",
      "track.hosts.test",
    ]);
  });

  it("skips a TRACKING_ORIGIN that is not a URL, which only tracking checks", async () => {
    const stale = { TRACKING_ORIGIN: "track.example.test" };
    expect(webhookOwnHosts({ ...env, ...stale })).not.toContain("track.example.test");
    expect((await serve(stale, "/api/openapi.json")).status).toBe(200);
  });

  it("has no cipher while SECRET_KEK_ID is unset or empty", () => {
    expect(webhookCipherFromEnv({ ...env, SECRET_KEK_ID: "" })).toBeNull();
    expect(webhookCipherFromEnv({ ...env, SECRET_KEK_ID: undefined })).toBeNull();
    expect(webhookCipherFromEnv(env)).not.toBeNull();
  });

  it.each<[string, Partial<Cloudflare.Env>, string]>([
    [
      "a key that is not 32 bytes",
      { SECRET_KEK_ID: "short", SECRET_KEK_short: "c2hvcnQ=" } as Partial<Cloudflare.Env>,
      "refusing webhook endpoints: SECRET_KEK_short must be the base64 of 32 bytes",
    ],
    [
      "SECRET_KEK_ID naming a key that is not set",
      { SECRET_KEK_ID: "missing" },
      "refusing webhook endpoints: SECRET_KEK_ID names SECRET_KEK_missing, which is not set",
    ],
  ])(
    "turns only webhook endpoints off with %s, logging the variable",
    async (_, overrides, line) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await serve(overrides, "/api/openapi.json")).status).toBe(200);
      const created = await serve(overrides, "/api/webhook-endpoints", {
        method: "POST",
        headers: { authorization: "Bearer cl_sk_unknown", "content-type": "application/json" },
        body: "{}",
      });
      // The API still answers: here, an unknown key is unauthorized before any webhook setting.
      expect(created.status).toBe(401);
      expect(log.mock.calls.flat().join("\n")).toContain(line);
      // A key's value is never logged; SECRET_KEK_ID holds a kid, a name.
      for (const [name, value] of Object.entries(overrides)) {
        if (name !== "SECRET_KEK_ID" && typeof value === "string") {
          expect(log.mock.calls.flat().join("\n")).not.toContain(value);
        }
      }
    },
  );
});
