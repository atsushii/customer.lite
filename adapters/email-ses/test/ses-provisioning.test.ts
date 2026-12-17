// SPDX-License-Identifier: AGPL-3.0-only
import type { ProviderProvisioning } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSesProviderProvisioning,
  SES_PROVISIONING_TIMEOUT_MS,
  SesConfigurationError,
  sesProvisioningConfigFromEnv,
} from "../src/index";
import createEmailIdentity from "./fixtures/provisioning/create-email-identity.json" with { type: "json" };
import getEmailIdentity from "./fixtures/provisioning/get-email-identity.json" with { type: "json" };
import getTenant from "./fixtures/provisioning/get-tenant.json" with { type: "json" };
import listResourceTenants from "./fixtures/provisioning/list-resource-tenants.json" with { type: "json" };
import { PROVISIONING_CONFIG, sesProvisioningUnderTest } from "./provisioning-harness";
import { sesAcceptedThenReset, sesError } from "./ses-fetch-stub";

// The SES provisioning adapter's own behaviour: the SESv2 requests it makes, the
// credential and ARNs it uses, and how each SES answer maps to an outcome
// (ADR 0039). The shared contract runs in provisioning.contract.test.ts.

const REGION = "eu-west-1";
const DOMAIN = "mail.example.test";
const MAIL_FROM = "bounce.mail.example.test";
const TAGS = { "customer-lite:environment": "contract", "customer-lite:workspace": "wsp_1" };
const json = { "content-type": "application/json" };
const ok = (body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status: 200, headers: json });

interface Seen {
  method: string;
  url: string;
  authorization: string;
  body: Record<string, unknown> | null;
}

/** An adapter whose every request gets `respond`'s answer. */
function answering(respond: (request: Request) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const provisioning = createSesProviderProvisioning({
    config: PROVISIONING_CONFIG,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const text = await request.clone().text();
      seen.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.get("authorization") ?? "",
        body: text === "" ? null : (JSON.parse(text) as Record<string, unknown>),
      });
      return respond(request);
    }) as typeof fetch,
  });
  return { provisioning, seen };
}

/** One call of every operation, on the same Region and names. */
const everyCall: Record<string, (p: ProviderProvisioning) => Promise<unknown>> = {
  createTenant: (p) => p.createTenant(REGION, "contract-wsp_1", TAGS),
  getTenant: (p) => p.getTenant(REGION, "contract-wsp_1"),
  associate: (p) => p.associate(REGION, "contract-wsp_1", { kind: "domain", domain: DOMAIN }),
  disassociate: (p) => p.disassociate(REGION, "contract-wsp_1", { kind: "domain", domain: DOMAIN }),
  listTenantsOf: (p) => p.listTenantsOf(REGION, DOMAIN),
  createDomain: (p) => p.createDomain(REGION, DOMAIN, TAGS),
  getDomain: (p) => p.getDomain(REGION, DOMAIN),
  setMailFrom: (p) => p.setMailFrom(REGION, DOMAIN, MAIL_FROM),
  deleteDomain: (p) => p.deleteDomain(REGION, DOMAIN),
};

describe("SES provisioning requests", () => {
  it("makes the SESv2 request of each operation, signed with the provisioning credential", async () => {
    const { provisioning, seen } = answering(() => ok());
    for (const call of Object.values(everyCall)) await call(provisioning);
    const base = "https://email.eu-west-1.amazonaws.com/v2/email";
    const identityArn = "arn:aws:ses:eu-west-1:123456789012:identity/mail.example.test";
    const sesTags = [
      { Key: "customer-lite:environment", Value: "contract" },
      { Key: "customer-lite:workspace", Value: "wsp_1" },
    ];
    expect(seen.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      {
        method: "POST",
        url: `${base}/tenants`,
        body: {
          TenantName: "contract-wsp_1",
          Tags: sesTags,
          SuppressionAttributes: {
            SuppressionScope: "TENANT",
            SuppressedReasons: ["BOUNCE", "COMPLAINT"],
          },
        },
      },
      { method: "POST", url: `${base}/tenants/get`, body: { TenantName: "contract-wsp_1" } },
      {
        method: "POST",
        url: `${base}/tenants/resources`,
        body: { TenantName: "contract-wsp_1", ResourceArn: identityArn },
      },
      {
        method: "POST",
        url: `${base}/tenants/resources/delete`,
        body: { TenantName: "contract-wsp_1", ResourceArn: identityArn },
      },
      { method: "POST", url: `${base}/resources/tenants/list`, body: { ResourceArn: identityArn } },
      {
        method: "POST",
        url: `${base}/identities`,
        body: {
          EmailIdentity: DOMAIN,
          DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
          Tags: sesTags,
        },
      },
      { method: "GET", url: `${base}/identities/mail.example.test`, body: null },
      {
        method: "PUT",
        url: `${base}/identities/mail.example.test/mail-from`,
        body: { MailFromDomain: MAIL_FROM, BehaviorOnMxFailure: "REJECT_MESSAGE" },
      },
      { method: "DELETE", url: `${base}/identities/mail.example.test`, body: null },
    ]);
    for (const { authorization } of seen) {
      expect(authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIAPROVISIONINGEXAMPLE\/\d{8}\/eu-west-1\/ses\/aws4_request,/,
      );
    }
  });

  it("names a stream's configuration set by the send path's name for the Region", async () => {
    const { provisioning, seen } = answering(() => ok());
    await provisioning.associate("us-east-1", "contract-wsp_1", {
      kind: "stream",
      stream: "marketing",
    });
    expect(seen[0]).toMatchObject({
      url: "https://email.us-east-1.amazonaws.com/v2/email/tenants/resources",
      body: {
        ResourceArn: "arn:aws:ses:us-east-1:123456789012:configuration-set/cl-marketing-us-east-1",
      },
    });
    expect(seen[0]!.authorization).toContain("/us-east-1/ses/aws4_request");
  });

  it("builds ARNs in the partition of the Region", async () => {
    const config = {
      ...PROVISIONING_CONFIG,
      regions: { defaultRegion: "us-gov-west-1", allowedRegions: ["us-gov-west-1", "eu-west-1"] },
    };
    const seen: string[] = [];
    const provisioning = createSesProviderProvisioning({
      config,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(((await new Request(input, init).json()) as { ResourceArn: string }).ResourceArn);
        return ok({});
      }) as typeof fetch,
    });
    await provisioning.listTenantsOf("us-gov-west-1", DOMAIN);
    await provisioning.listTenantsOf("eu-west-1", DOMAIN);
    expect(seen).toEqual([
      "arn:aws-us-gov:ses:us-gov-west-1:123456789012:identity/mail.example.test",
      "arn:aws:ses:eu-west-1:123456789012:identity/mail.example.test",
    ]);
  });

  it("encodes the domain into the identity path", async () => {
    const { provisioning, seen } = answering(() => sesError(404, "NotFoundException"));
    await provisioning.getDomain(REGION, "a/b.example.test");
    expect(seen[0]!.url).toBe(
      "https://email.eu-west-1.amazonaws.com/v2/email/identities/a%2Fb.example.test",
    );
  });
});

describe("SES provisioning answers", () => {
  it("reads the documented responses into the port's values", async () => {
    const responses: Record<string, unknown> = {
      "/tenants/get": getTenant,
      "/resources/tenants/list": listResourceTenants,
      "/identities": createEmailIdentity,
      "/identities/mail.example.test": getEmailIdentity,
    };
    const { provisioning } = answering((request) => {
      const path = new URL(request.url).pathname.replace("/v2/email", "");
      return ok(responses[path]);
    });
    const dkim = {
      status: "pending",
      tokens: createEmailIdentity.DkimAttributes.Tokens,
      signingHostedZone: "dkim.amazonses.com",
    };
    expect(await provisioning.getTenant(REGION, "contract-wsp_1")).toEqual({
      status: "ok",
      value: { tags: TAGS },
    });
    expect(await provisioning.listTenantsOf(REGION, DOMAIN)).toEqual({
      status: "ok",
      value: { tenants: ["contract-wsp_1"], more: true },
    });
    expect(await provisioning.createDomain(REGION, DOMAIN, TAGS)).toEqual({
      status: "ok",
      value: { verifiedForSending: false, dkim },
    });
    expect(await provisioning.getDomain(REGION, DOMAIN)).toEqual({
      status: "ok",
      value: {
        verification: "pending",
        verifiedForSending: false,
        dkim,
        mailFrom: null,
        tags: TAGS,
      },
    });
  });

  it("reads each verification status and a custom MAIL FROM domain", async () => {
    const statuses = ["PENDING", "SUCCESS", "FAILED", "TEMPORARY_FAILURE", "NOT_STARTED"] as const;
    for (const status of statuses) {
      const { provisioning } = answering(() =>
        ok({
          ...getEmailIdentity,
          VerificationStatus: status,
          DkimAttributes: { ...getEmailIdentity.DkimAttributes, Status: status },
          MailFromAttributes: {
            MailFromDomain: "bounce.mail.example.test",
            MailFromDomainStatus: status,
            BehaviorOnMxFailure: "REJECT_MESSAGE",
          },
        }),
      );
      const expected = status.toLowerCase();
      expect(await provisioning.getDomain(REGION, DOMAIN)).toMatchObject({
        status: "ok",
        value: {
          verification: expected,
          dkim: { status: expected },
          mailFrom: {
            domain: "bounce.mail.example.test",
            status: expected,
            rejectOnMxFailure: true,
          },
        },
      });
    }
  });

  it("reads a MAIL FROM that falls back to SES's own on MX failure as not rejecting", async () => {
    const { provisioning } = answering(() =>
      ok({
        ...getEmailIdentity,
        MailFromAttributes: {
          MailFromDomain: "bounce.mail.example.test",
          MailFromDomainStatus: "SUCCESS",
          BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
        },
      }),
    );
    expect(await provisioning.getDomain(REGION, DOMAIN)).toMatchObject({
      status: "ok",
      value: {
        mailFrom: {
          domain: "bounce.mail.example.test",
          status: "success",
          rejectOnMxFailure: false,
        },
      },
    });
  });

  it("answers an empty NextToken as the last page", async () => {
    const { provisioning } = answering(() => ok({ ResourceTenants: [], NextToken: "" }));
    expect(await provisioning.listTenantsOf(REGION, DOMAIN)).toEqual({
      status: "ok",
      value: { tenants: [], more: false },
    });
  });

  it("answers an empty tenant list, with no NextToken, as complete", async () => {
    const { provisioning } = answering(() => ok({ ResourceTenants: [] }));
    expect(await provisioning.listTenantsOf(REGION, DOMAIN)).toEqual({
      status: "ok",
      value: { tenants: [], more: false },
    });
  });

  it("reports a response it cannot read as unknown, never as a value", async () => {
    const unreadable = [
      ok({
        ...getEmailIdentity,
        DkimAttributes: { ...getEmailIdentity.DkimAttributes, SigningHostedZone: undefined },
      }),
      ok({ ...getEmailIdentity, VerificationStatus: "SOMETHING_NEW" }),
      ok({
        ...getEmailIdentity,
        MailFromAttributes: { MailFromDomain: "bounce.mail.example.test" },
      }),
      new Response("{not json", { status: 200, headers: json }),
      new Response(null, { status: 302, headers: { location: "https://elsewhere.example.test/" } }),
    ];
    for (const response of unreadable) {
      const { provisioning } = answering(() => response);
      expect(await provisioning.getDomain(REGION, DOMAIN)).toEqual({
        status: "unknown",
        providerReason: "unparseable_response",
      });
    }
  });
});

describe("SES provisioning outcome classification (ADR 0039)", () => {
  const cases: [string, () => Response, unknown][] = [
    [
      "429",
      () => new Response("{}", { status: 429 }),
      { status: "throttled", providerReason: "throttled" },
    ],
    [
      "TooManyRequestsException",
      () => sesError(400, "TooManyRequestsException"),
      { status: "throttled", providerReason: "throttled" },
    ],
    [
      "LimitExceededException",
      () => sesError(400, "LimitExceededException"),
      { status: "unavailable", providerReason: "quota_exceeded" },
    ],
    [
      "UnrecognizedClientException",
      () => sesError(403, "UnrecognizedClientException"),
      { status: "unavailable", providerReason: "provider_auth" },
    ],
    [
      "InvalidSignatureException",
      () => sesError(403, "InvalidSignatureException"),
      { status: "unavailable", providerReason: "provider_auth" },
    ],
    [
      "BadRequestException",
      () => sesError(400, "BadRequestException"),
      { status: "rejected", providerReason: "bad_request" },
    ],
    [
      "ConcurrentModificationException",
      () => sesError(500, "ConcurrentModificationException"),
      { status: "unknown", providerReason: "concurrent_modification" },
    ],
    [
      "503",
      () => new Response("", { status: 503 }),
      { status: "unknown", providerReason: "provider_5xx" },
    ],
    ["a reset connection", sesAcceptedThenReset, { status: "unknown", providerReason: "network" }],
    [
      "ThrottlingException",
      () => sesError(400, "ThrottlingException"),
      { status: "throttled", providerReason: "throttled" },
    ],
    [
      "a 403 without a code",
      () => new Response("", { status: 403 }),
      { status: "unavailable", providerReason: "provider_auth" },
    ],
    [
      "a 401 without a code",
      () => new Response("", { status: 401 }),
      { status: "unavailable", providerReason: "provider_auth" },
    ],
    // Only NotFoundException means the resource is missing: `not_found` reads as done or revoked.
    [
      "a 404 without a code",
      () => new Response("", { status: 404 }),
      { status: "unknown", providerReason: "unexpected_response" },
    ],
    [
      "a 404 UnknownOperationException",
      () => sesError(404, "UnknownOperationException"),
      { status: "unknown", providerReason: "unexpected_response" },
    ],
    // The code decides before the status.
    [
      "ConcurrentModificationException as 409",
      () => sesError(409, "ConcurrentModificationException"),
      { status: "unknown", providerReason: "concurrent_modification" },
    ],
    [
      "TooManyRequestsException as 500",
      () => sesError(500, "TooManyRequestsException"),
      { status: "throttled", providerReason: "throttled" },
    ],
  ];

  for (const [name, response, outcome] of cases) {
    it(`maps ${name} to ${JSON.stringify(outcome)} on every operation, after one request`, async () => {
      for (const call of Object.values(everyCall)) {
        const { provisioning, seen } = answering(response);
        expect(await call(provisioning)).toEqual(outcome);
        expect(seen).toHaveLength(1);
      }
    });
  }

  it("reports a connection lost before an answer as unknown:network", async () => {
    const { provisioning, seen } = answering(() => {
      throw new TypeError("Network connection lost.");
    });
    expect(await provisioning.createDomain(REGION, DOMAIN, TAGS)).toEqual({
      status: "unknown",
      providerReason: "network",
    });
    expect(seen).toHaveLength(1);
  });

  it("reports a 4xx whose code it could not read as unknown, never a definite refusal", async () => {
    const stalled = () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError("Network connection lost."));
        },
      });
      return new Response(body, { status: 400 });
    };
    for (const call of Object.values(everyCall)) {
      expect(await call(answering(stalled).provisioning)).toEqual({
        status: "unknown",
        providerReason: "unparseable_response",
      });
    }
  });

  it("reports AccessDenied without the Exception suffix as access_denied on getDomain", async () => {
    const { provisioning } = answering(() => sesError(403, "AccessDenied"));
    expect(await provisioning.getDomain(REGION, DOMAIN)).toEqual({
      status: "access_denied",
      providerReason: "provider_access_denied",
    });
  });

  it("reports a request it cannot sign as unavailable, with no request", async () => {
    const provisioning = createSesProviderProvisioning({
      config: PROVISIONING_CONFIG,
      fetch: (() => {
        throw new Error("must not be called");
      }) as typeof fetch,
    });
    const sign = vi.spyOn(crypto.subtle, "sign").mockRejectedValueOnce(new Error("no key"));
    try {
      expect(await provisioning.getDomain(REGION, DOMAIN)).toEqual({
        status: "unavailable",
        providerReason: "provider_configuration",
      });
    } finally {
      sign.mockRestore();
    }
  });

  it("accepts a tenant SES reports in the call's Region of the configured account", async () => {
    const { provisioning } = sesProvisioningUnderTest(2);
    expect(await provisioning.createTenant("us-east-1", "contract-wsp_1", TAGS)).toEqual({
      status: "ok",
      value: null,
    });
    expect(await provisioning.getTenant("us-east-1", "contract-wsp_1")).toEqual({
      status: "ok",
      value: { tags: TAGS },
    });
  });

  it("refuses a tenant SES reports in another account as a setting", async () => {
    const elsewhere =
      "arn:aws:ses:eu-west-1:210987654321:tenant/contract-wsp_1/tn-0000000000000000000000000";
    const read = answering(() =>
      ok({ ...getTenant, Tenant: { ...getTenant.Tenant, TenantArn: elsewhere } }),
    );
    expect(await read.provisioning.getTenant(REGION, "contract-wsp_1")).toEqual({
      status: "unavailable",
      providerReason: "provider_configuration",
    });
    const created = answering(() => ok({ TenantName: "contract-wsp_1", TenantArn: elsewhere }));
    expect(await created.provisioning.createTenant(REGION, "contract-wsp_1", TAGS)).toEqual({
      status: "unavailable",
      providerReason: "provider_configuration",
    });
  });

  it("refuses a tenant answer without its ARN as a setting, since the runner reads it as the account's", async () => {
    const { TenantArn: _omitted, ...withoutArn } = getTenant.Tenant;
    const read = answering(() => ok({ ...getTenant, Tenant: withoutArn }));
    expect(await read.provisioning.getTenant(REGION, "contract-wsp_1")).toEqual({
      status: "unavailable",
      providerReason: "provider_configuration",
    });
    const created = answering(() => ok({ TenantName: "contract-wsp_1" }));
    expect(await created.provisioning.createTenant(REGION, "contract-wsp_1", TAGS)).toEqual({
      status: "unavailable",
      providerReason: "provider_configuration",
    });
  });

  it("reports AccessDenied on getDomain apart from not_found, and as unavailable elsewhere", async () => {
    const { provisioning } = answering(() => sesError(403, "AccessDeniedException"));
    expect(await provisioning.getDomain(REGION, DOMAIN)).toEqual({
      status: "access_denied",
      providerReason: "provider_access_denied",
    });
    for (const [name, call] of Object.entries(everyCall)) {
      if (name === "getDomain") continue;
      expect(await call(provisioning)).toEqual({
        status: "unavailable",
        providerReason: "provider_auth",
      });
    }
  });

  it("answers AlreadyExists and NotFound only where the operation has them", async () => {
    const exists = answering(() => sesError(400, "AlreadyExistsException")).provisioning;
    expect(await exists.createTenant(REGION, "contract-wsp_1", TAGS)).toEqual({
      status: "already_exists",
    });
    expect(await exists.createDomain(REGION, DOMAIN, TAGS)).toEqual({ status: "already_exists" });
    expect(await everyCall.associate!(exists)).toEqual({ status: "already_exists" });
    const missing = answering(() => sesError(404, "NotFoundException")).provisioning;
    for (const name of [
      "getTenant",
      "associate",
      "disassociate",
      "listTenantsOf",
      "getDomain",
      "setMailFrom",
      "deleteDomain",
    ]) {
      expect(await everyCall[name]!(missing)).toEqual({ status: "not_found" });
    }
    // A NotFound a call should never meet is read as a setting.
    expect(await missing.createTenant(REGION, "contract-wsp_1", TAGS)).toEqual({
      status: "unavailable",
      providerReason: "provider_configuration",
    });
  });

  it("never returns the provider's message, an ARN, the account ID, or a credential", async () => {
    const message =
      "User arn:aws:iam::123456789012:user/x is not authorized; key AKIAPROVISIONINGEXAMPLE";
    const responses = [
      () => sesError(403, "AccessDeniedException", message),
      () => sesError(400, "BadRequestException", message),
      () => sesError(500, "InternalFailure", message),
      () => sesError(400, "LimitExceededException", message),
    ];
    for (const response of responses) {
      for (const call of Object.values(everyCall)) {
        const text = JSON.stringify(await call(answering(response).provisioning));
        expect(text).not.toMatch(/arn:|123456789012|AKIA|secret|not authorized/i);
      }
    }
  });

  describe("timeout", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("aborts a response body still arriving after 10 seconds and reports unknown:timeout", async () => {
      vi.useFakeTimers();
      let requested!: () => void;
      const reachedFetch = new Promise<void>((resolve) => (requested = resolve));
      const { provisioning } = answering((request) => {
        requested();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
            request.signal.addEventListener("abort", () => controller.error(request.signal.reason));
          },
        });
        return new Response(body, { status: 200, headers: json });
      });
      let result: unknown;
      void provisioning.getDomain(REGION, DOMAIN).then((r) => (result = r));
      await reachedFetch;
      await vi.advanceTimersByTimeAsync(SES_PROVISIONING_TIMEOUT_MS);
      expect(result).toEqual({ status: "unknown", providerReason: "timeout" });
    });

    it("aborts a request still pending after 10 seconds and reports unknown:timeout", async () => {
      vi.useFakeTimers();
      let requested!: () => void;
      const reachedFetch = new Promise<void>((resolve) => (requested = resolve));
      const { provisioning, seen } = answering(
        (request) =>
          new Promise<Response>((_resolve, reject) => {
            requested();
            request.signal.addEventListener("abort", () => reject(request.signal.reason));
          }),
      );
      let result: unknown;
      void provisioning.createDomain(REGION, DOMAIN, TAGS).then((r) => (result = r));
      await reachedFetch;
      await vi.advanceTimersByTimeAsync(SES_PROVISIONING_TIMEOUT_MS - 1);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toEqual({ status: "unknown", providerReason: "timeout" });
      expect(SES_PROVISIONING_TIMEOUT_MS).toBe(10_000);
      expect(seen).toHaveLength(1);
    });
  });
});

describe("sesProvisioningConfigFromEnv", () => {
  const env = {
    SES_REGION: "eu-west-1",
    SES_REGIONS: "eu-west-1,us-east-1",
    SES_PROVISIONING_ACCESS_KEY_ID: "AKIAPROVISIONINGEXAMPLE",
    SES_PROVISIONING_SECRET_ACCESS_KEY: "provisioning/secret+key",
    SES_ACCESS_KEY_ID: "AKIASENDINGEXAMPLE",
    SES_SECRET_ACCESS_KEY: "sending/secret+key",
    SES_ACCOUNT_ID: "123456789012",
    SES_CONFIGURATION_SET_TRANSACTIONAL: "cl-transactional-{region}",
    SES_CONFIGURATION_SET_MARKETING: "cl-marketing-{region}",
  };

  it("reads the provisioning credential, never the sending one", () => {
    expect(sesProvisioningConfigFromEnv(env)).toEqual(PROVISIONING_CONFIG);
  });

  const refusals: [string, Record<string, string | undefined>][] = [
    ["SES_PROVISIONING_ACCESS_KEY_ID", { SES_PROVISIONING_ACCESS_KEY_ID: undefined }],
    ["SES_PROVISIONING_SECRET_ACCESS_KEY", { SES_PROVISIONING_SECRET_ACCESS_KEY: "" }],
    ["SES_ACCOUNT_ID", { SES_ACCOUNT_ID: undefined }],
    ["SES_ACCOUNT_ID", { SES_ACCOUNT_ID: "12345" }],
    ["SES_CONFIGURATION_SET_MARKETING", { SES_CONFIGURATION_SET_MARKETING: "cl-marketing" }],
    ["SES_REGIONS", { SES_REGIONS: "eu-west-1,not a region" }],
    // SES is not offered in the China Regions, which also have other endpoints.
    ["SES_REGIONS", { SES_REGION: "cn-north-1", SES_REGIONS: "cn-north-1" }],
    ["SES_REGIONS", { SES_REGIONS: "eu-west-1,us-iso-east-1" }],
    // The provisioning credential is its own IAM user's (ADR 0039).
    ["SES_PROVISIONING_ACCESS_KEY_ID", { SES_PROVISIONING_ACCESS_KEY_ID: "AKIASENDINGEXAMPLE" }],
  ];
  for (const [variable, change] of refusals) {
    it(`refuses ${JSON.stringify(change)}, naming ${variable} and not its value`, () => {
      let error: unknown;
      try {
        sesProvisioningConfigFromEnv({ ...env, ...change });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SesConfigurationError);
      expect((error as SesConfigurationError).variable).toBe(variable);
      for (const value of Object.values(change)) {
        if (value) expect((error as Error).message).not.toContain(value);
      }
    });
  }

  it("refuses a configuration it is handed directly with a malformed account ID", () => {
    expect(() =>
      createSesProviderProvisioning({ config: { ...PROVISIONING_CONFIG, accountId: "x" } }),
    ).toThrow(SesConfigurationError);
  });
});
