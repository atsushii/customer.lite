// SPDX-License-Identifier: AGPL-3.0-only
import type { SendContext, SendResult } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSesEmailProvider,
  SES_SEND_TIMEOUT_MS,
  sesSendConfigFromEnv,
  type SesSendConfig,
} from "../src/index";
import {
  sesAccepted,
  sesAcceptedThenReset,
  sesError,
  stubFetch,
  type FetchStub,
} from "./ses-fetch-stub";

const config: SesSendConfig = {
  regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  configurationSets: { transactional: "cl-transactional", marketing: "cl-marketing" },
};
const events = { secret: "ses-events-secret", accountId: null };
const email = { to: "ada@example.test", from: "team@example.test", subject: "Hi", text: "Hello" };
const tags = { projectId: "prj_1", messageId: "msg_1", attemptId: "att_1" };
const marketing: SendContext = { stream: "marketing", providerTenant: null, providerRegion: null };

function provider(stub: FetchStub) {
  return createSesEmailProvider({ config, events, fetch: stub.fetch });
}

async function sendOnce(response: () => Response | Promise<Response>) {
  const stub = stubFetch(response);
  const result = await provider(stub).send(email, tags, marketing);
  return { result, stub };
}

function expectNoCredential(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  expect(text).not.toContain(config.secretAccessKey);
  expect(text).not.toContain(config.accessKeyId);
}

const PAUSED_TENANT_MESSAGE =
  "Sending disabled for <arn:aws:ses:us-east-1:123456789012:tenant/tenant-a/tn-0000000000000000000000000>. For more information, please check the resource configuration and status.";

// The classification table of ADR 0034, one row per case.
const table: { name: string; response: () => Response; outcome: SendResult }[] = [
  {
    name: "200 with a MessageId",
    response: () => sesAccepted("0100018f-accepted"),
    outcome: { status: "accepted", providerMessageId: "0100018f-accepted" },
  },
  {
    name: "200 without a MessageId",
    response: () => new Response("{}", { status: 200 }),
    outcome: { status: "unknown", providerReason: "unparseable_response" },
  },
  {
    name: "200 with a body that is not JSON",
    response: () => new Response("<html>", { status: 200 }),
    outcome: { status: "unknown", providerReason: "unparseable_response" },
  },
  {
    name: "429 TooManyRequestsException",
    response: () => sesError(429, "TooManyRequestsException"),
    outcome: { status: "rejected", retryable: true, providerReason: "throttled" },
  },
  {
    name: "400 LimitExceededException",
    response: () => sesError(400, "LimitExceededException"),
    outcome: { status: "rejected", retryable: true, providerReason: "throttled" },
  },
  {
    name: "400 ThrottlingException",
    response: () => sesError(400, "ThrottlingException"),
    outcome: { status: "rejected", retryable: true, providerReason: "throttled" },
  },
  {
    name: "400 ThrottlingException for the daily quota",
    response: () =>
      sesError(400, "ThrottlingException", "Throttling failure: Daily message quota exceeded."),
    outcome: { status: "unavailable", providerReason: "daily_quota_exceeded" },
  },
  {
    name: "429 TooManyRequestsException for the daily quota",
    response: () => sesError(429, "TooManyRequestsException", "Daily message quota exceeded."),
    outcome: { status: "unavailable", providerReason: "daily_quota_exceeded" },
  },
  {
    name: "400 ThrottlingException for the daily quota in other casing",
    response: () =>
      sesError(400, "ThrottlingException", "Throttling failure: DAILY MESSAGE QUOTA EXCEEDED."),
    outcome: { status: "unavailable", providerReason: "daily_quota_exceeded" },
  },
  {
    // AWS's front end, unlike the SESv2 model, may name the field `Message`.
    name: "400 ThrottlingException for the daily quota with a capitalized Message field",
    response: () =>
      new Response(JSON.stringify({ Message: "Daily message quota exceeded." }), {
        status: 400,
        headers: { "x-amzn-ErrorType": "ThrottlingException" },
      }),
    outcome: { status: "unavailable", providerReason: "daily_quota_exceeded" },
  },
  {
    name: "400 ThrottlingException for the sending rate",
    response: () =>
      sesError(400, "ThrottlingException", "Throttling failure: Maximum sending rate exceeded."),
    outcome: { status: "rejected", retryable: true, providerReason: "throttled" },
  },
  {
    name: "400 SendingPausedException",
    response: () => sesError(400, "SendingPausedException"),
    outcome: { status: "unavailable", providerReason: "sending_paused" },
  },
  {
    name: "400 AccountSuspendedException",
    response: () => sesError(400, "AccountSuspendedException"),
    outcome: { status: "unavailable", providerReason: "sending_paused" },
  },
  {
    name: "403 without a code",
    response: () => new Response("", { status: 403 }),
    outcome: { status: "unavailable", providerReason: "provider_auth" },
  },
  {
    name: "403 SignatureDoesNotMatch",
    response: () => sesError(403, "SignatureDoesNotMatch"),
    outcome: { status: "unavailable", providerReason: "provider_auth" },
  },
  {
    name: "400 IncompleteSignatureException",
    response: () => sesError(400, "IncompleteSignatureException"),
    outcome: { status: "unavailable", providerReason: "provider_auth" },
  },
  {
    name: "400 ExpiredTokenException",
    response: () => sesError(400, "ExpiredTokenException"),
    outcome: { status: "unavailable", providerReason: "provider_auth" },
  },
  {
    name: "401 without a code",
    response: () => new Response("", { status: 401 }),
    outcome: { status: "unavailable", providerReason: "provider_auth" },
  },
  {
    name: "403 UnrecognizedClientException",
    response: () => sesError(403, "UnrecognizedClientException"),
    outcome: { status: "unavailable", providerReason: "provider_auth" },
  },
  ...[
    "AccessDeniedException",
    "IncompleteSignature",
    "InvalidAccessKeyId",
    "InvalidClientTokenId",
    "InvalidSignatureException",
    "MissingAuthenticationToken",
    "MissingAuthenticationTokenException",
    "NotAuthorized",
    "OptInRequired",
    "RequestExpired",
  ].map((code) => ({
    name: `400 ${code}`,
    response: () => sesError(400, code),
    outcome: { status: "unavailable", providerReason: "provider_auth" } as SendResult,
  })),
  {
    name: "404 NotFoundException",
    response: () => sesError(404, "NotFoundException"),
    outcome: { status: "unavailable", providerReason: "provider_configuration" },
  },
  {
    name: "400 MessageRejected",
    response: () => sesError(400, "MessageRejected"),
    outcome: { status: "rejected", retryable: false, providerReason: "message_rejected" },
  },
  {
    // Recorded from a send with an unverified sender (staging smoke test, 2026-11-17).
    name: "400 MessageRejected for an unverified sender",
    response: () =>
      sesError(
        400,
        "MessageRejected",
        "Email address is not verified. The following identities failed the check in region US-EAST-1: sender@example.test",
      ),
    outcome: { status: "rejected", retryable: false, providerReason: "message_rejected" },
  },
  {
    // Recorded from a send with a tenant whose sending SES or the operator paused
    // (staging smoke test, 2026-11-17), with the account and tenant ID replaced.
    name: "400 MessageRejected for a paused tenant",
    response: () => sesError(400, "MessageRejected", PAUSED_TENANT_MESSAGE),
    outcome: { status: "unavailable", providerReason: "provider_tenant_paused" },
  },
  {
    name: "400 MessageRejected for a paused tenant with the message and ARN in upper case",
    response: () => sesError(400, "MessageRejected", PAUSED_TENANT_MESSAGE.toUpperCase()),
    outcome: { status: "unavailable", providerReason: "provider_tenant_paused" },
  },
  {
    // Not recorded: the text is assumed to match the tenant's. SES can disable
    // sending for a configuration set too, which is no more the message's fault.
    name: "400 MessageRejected for disabled sending of a resource other than a tenant",
    response: () =>
      sesError(
        400,
        "MessageRejected",
        "Sending disabled for <arn:aws:ses:us-east-1:123456789012:configuration-set/cl-marketing>.",
      ),
    outcome: { status: "unavailable", providerReason: "sending_paused" },
  },
  {
    name: "400 MailFromDomainNotVerifiedException",
    response: () => sesError(400, "MailFromDomainNotVerifiedException"),
    outcome: { status: "unavailable", providerReason: "mail_from_not_verified" },
  },
  {
    name: "400 BadRequestException",
    response: () => sesError(400, "BadRequestException"),
    outcome: { status: "rejected", retryable: false, providerReason: "bad_request" },
  },
  {
    name: "another 4xx",
    response: () => new Response("", { status: 413 }),
    outcome: { status: "rejected", retryable: false, providerReason: "bad_request" },
  },
  {
    name: "500",
    response: () => sesError(500, "InternalFailure"),
    outcome: { status: "unknown", providerReason: "provider_5xx" },
  },
  {
    name: "503",
    response: () => new Response("", { status: 503 }),
    outcome: { status: "unknown", providerReason: "provider_5xx" },
  },
];

describe("SES send outcomes", () => {
  for (const row of table) {
    it(`classifies ${row.name} as ${row.outcome.status} after exactly one fetch`, async () => {
      const { result, stub } = await sendOnce(row.response);
      expect(result).toEqual(row.outcome);
      expect(stub.requests).toHaveLength(1);
      expectNoCredential(result);
    });
  }

  it("takes the error code from the body when the header is missing", async () => {
    const { result } = await sendOnce(
      () =>
        new Response(JSON.stringify({ __type: "com.amazonaws.sesv2#MessageRejected" }), {
          status: 400,
        }),
    );
    expect(result).toEqual({
      status: "rejected",
      retryable: false,
      providerReason: "message_rejected",
    });
  });

  it("takes the error code from the header when the header and the body disagree", async () => {
    const { result } = await sendOnce(
      () =>
        new Response(JSON.stringify({ __type: "com.amazonaws.sesv2#MessageRejected" }), {
          status: 400,
          headers: { "x-amzn-ErrorType": "SendingPausedException" },
        }),
    );
    expect(result).toEqual({ status: "unavailable", providerReason: "sending_paused" });
  });

  it("makes exactly one fetch for a 503 and reports unknown, never retrying", async () => {
    const { result, stub } = await sendOnce(() => new Response("", { status: 503 }));
    expect(result).toEqual({ status: "unknown", providerReason: "provider_5xx" });
    expect(stub.requests).toHaveLength(1);
  });

  it("makes exactly one fetch for a 429 and reports a retryable rejection", async () => {
    const { result, stub } = await sendOnce(() => sesError(429, "TooManyRequestsException"));
    expect(result).toEqual({ status: "rejected", retryable: true, providerReason: "throttled" });
    expect(stub.requests).toHaveLength(1);
  });

  it("reports unknown after exactly one fetch when SES accepted and the connection then reset", async () => {
    const { result, stub } = await sendOnce(sesAcceptedThenReset);
    expect(result).toEqual({ status: "unknown", providerReason: "network" });
    expect(stub.requests).toHaveLength(1);
  });

  it("reports a send it cannot sign as unavailable, with no request", async () => {
    const stub = stubFetch(() => sesAccepted("0100018f-accepted"));
    const sign = vi.spyOn(crypto.subtle, "sign").mockRejectedValueOnce(new Error("no key"));
    try {
      expect(await provider(stub).send(email, tags, marketing)).toEqual({
        status: "unavailable",
        providerReason: "provider_configuration",
      });
      expect(stub.requests).toHaveLength(0);
    } finally {
      sign.mockRestore();
    }
  });

  it("reports a connection error as unknown: it may have happened after the request was sent", async () => {
    const { result, stub } = await sendOnce(() => {
      throw new TypeError("Network connection lost.");
    });
    expect(result).toEqual({ status: "unknown", providerReason: "network" });
    expect(stub.requests).toHaveLength(1);
  });

  describe("timeout", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("aborts a request still pending after 10 seconds and reports unknown:timeout", async () => {
      vi.useFakeTimers();
      let requested!: () => void;
      const reachedFetch = new Promise<void>((resolve) => (requested = resolve));
      const stub = stubFetch((request) => {
        requested();
        return new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason));
        });
      });
      let result: SendResult | undefined;
      void provider(stub)
        .send(email, tags, marketing)
        .then((r) => (result = r));
      // Signing runs on WebCrypto, outside the fake clock: start the clock once the request is out.
      await reachedFetch;
      await vi.advanceTimersByTimeAsync(SES_SEND_TIMEOUT_MS - 1);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toEqual({ status: "unknown", providerReason: "timeout" });
      expect(SES_SEND_TIMEOUT_MS).toBe(10_000);
      expect(stub.requests).toHaveLength(1);
    });
  });

  it("does not follow a redirect: a 3xx is unknown, and the POST is never repeated", async () => {
    const { result, stub } = await sendOnce(
      () => new Response(null, { status: 307, headers: { location: "https://example.test/" } }),
    );
    expect(stub.requests[0]!.redirect).toBe("manual");
    expect(result).toEqual({ status: "unknown", providerReason: "unparseable_response" });
    expect(stub.requests).toHaveLength(1);
  });
});

describe("the SendEmail request", () => {
  it("is a SigV4-signed POST to the SESv2 endpoint of the configured Region", async () => {
    const { stub } = await sendOnce(() => sesAccepted("0100018f-accepted"));
    const [request] = stub.requests;
    expect(request!.method).toBe("POST");
    expect(request!.url).toBe("https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails");
    expect(request!.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/eu-west-1\/ses\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/,
    );
    expect(request!.headers.get("x-amz-date")).toMatch(/^\d{8}T\d{6}Z$/);
    expectNoCredential(
      [...request!.headers.entries()].filter(([name]) => name !== "authorization"),
    );
  });

  it("carries the email, the tags, and the marketing configuration set, without a tenant", async () => {
    const { stub } = await sendOnce(() => sesAccepted("0100018f-accepted"));
    expect(stub.bodies[0]).toEqual({
      FromEmailAddress: "team@example.test",
      Destination: { ToAddresses: ["ada@example.test"] },
      Content: {
        Simple: {
          Subject: { Data: "Hi", Charset: "UTF-8" },
          Body: { Text: { Data: "Hello", Charset: "UTF-8" } },
        },
      },
      EmailTags: [
        { Name: "project_id", Value: "prj_1" },
        { Name: "message_id", Value: "msg_1" },
        { Name: "attempt_id", Value: "att_1" },
      ],
      ConfigurationSetName: "cl-marketing",
    });
  });

  it("carries an HTML part beside the text part, both UTF-8, so SES sends multipart/alternative", async () => {
    const stub = stubFetch(() => sesAccepted("0100018f-accepted"));
    await provider(stub).send({ ...email, html: "<p>Hello</p>" }, tags, {
      stream: "marketing",
      providerTenant: null,
      providerRegion: null,
    });
    expect(stub.bodies[0]).toMatchObject({
      Content: {
        Simple: {
          Body: {
            Text: { Data: "Hello", Charset: "UTF-8" },
            Html: { Data: "<p>Hello</p>", Charset: "UTF-8" },
          },
        },
      },
    });
  });

  it("maps the transactional stream to its configuration set and the provider tenant to TenantName", async () => {
    const stub = stubFetch(() => sesAccepted("0100018f-accepted"));
    await provider(stub).send(email, tags, {
      stream: "transactional",
      providerTenant: "wsp_1",
      providerRegion: null,
    });
    expect(stub.bodies[0]).toMatchObject({
      ConfigurationSetName: "cl-transactional",
      TenantName: "wsp_1",
    });
  });
});

// ADR 0037: each send goes through the Region of the workspace's tenant, with that Region's
// configuration set, and only through a Region the installation allows.
describe("the send's Region", () => {
  const twoRegions: SesSendConfig = {
    ...config,
    regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", "ap-southeast-2"] },
    configurationSets: {
      transactional: "cl-{region}-transactional",
      marketing: "cl-{region}-marketing",
    },
  };
  const inRegion = (providerRegion: string | null): SendContext => ({
    stream: "marketing",
    providerTenant: "wsp_1",
    providerRegion,
  });

  it("sends through the context's Region: its endpoint, signing Region, and configuration set", async () => {
    const stub = stubFetch(() => sesAccepted("0100018f-accepted"));
    const ses = createSesEmailProvider({ config: twoRegions, events, fetch: stub.fetch });
    await ses.send(email, tags, inRegion("ap-southeast-2"));
    await ses.send(email, tags, inRegion("eu-west-1"));
    await ses.send(email, tags, inRegion("ap-southeast-2"));
    expect(stub.requests.map((r) => r.url)).toEqual([
      "https://email.ap-southeast-2.amazonaws.com/v2/email/outbound-emails",
      "https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails",
      "https://email.ap-southeast-2.amazonaws.com/v2/email/outbound-emails",
    ]);
    expect(stub.requests.map((r) => r.headers.get("authorization"))).toEqual([
      expect.stringContaining("/ap-southeast-2/ses/aws4_request"),
      expect.stringContaining("/eu-west-1/ses/aws4_request"),
      expect.stringContaining("/ap-southeast-2/ses/aws4_request"),
    ]);
    expect(
      stub.bodies.map((b) => (b as { ConfigurationSetName: string }).ConfigurationSetName),
    ).toEqual([
      "cl-ap-southeast-2-marketing",
      "cl-eu-west-1-marketing",
      "cl-ap-southeast-2-marketing",
    ]);
  });

  it("sends through the default Region when the context has none", async () => {
    const stub = stubFetch(() => sesAccepted("0100018f-accepted"));
    await createSesEmailProvider({ config: twoRegions, events, fetch: stub.fetch }).send(
      email,
      tags,
      {
        ...inRegion(null),
        stream: "transactional",
      },
    );
    expect(stub.requests[0]!.url).toBe(
      "https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails",
    );
    expect(stub.bodies[0]).toMatchObject({ ConfigurationSetName: "cl-eu-west-1-transactional" });
  });

  it("sends nothing through a Region it does not allow, and reports the configuration", async () => {
    for (const region of ["us-west-2", "eu-west-1.attacker.example", ""]) {
      const stub = stubFetch(() => sesAccepted("0100018f-accepted"));
      const result = await createSesEmailProvider({
        config: twoRegions,
        events,
        fetch: stub.fetch,
      }).send(email, tags, inRegion(region));
      expect(result).toEqual({ status: "unavailable", providerReason: "provider_configuration" });
      expect(stub.requests).toHaveLength(0);
    }
  });
});

describe("SES send configuration", () => {
  it("refuses to build a provider for a malformed Region, naming the setting, not the value", () => {
    const region = "eu-west-1.attacker.example";
    for (const regions of [
      { defaultRegion: region, allowedRegions: [region] },
      { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", region] },
    ]) {
      const build = () => createSesEmailProvider({ config: { ...config, regions }, events });
      expect(build).toThrow(/SES_REGION/);
      expect(build).not.toThrow(region);
    }
  });

  it("refuses to build a provider whose default Region is not allowed", () => {
    const regions = { defaultRegion: "eu-west-1", allowedRegions: ["ap-southeast-2"] };
    expect(() => createSesEmailProvider({ config: { ...config, regions }, events })).toThrow(
      "SES_REGIONS does not include SES_REGION",
    );
  });

  const env = {
    SES_REGION: "eu-west-1",
    SES_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
    SES_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    SES_CONFIGURATION_SET_TRANSACTIONAL: "cl-transactional",
    SES_CONFIGURATION_SET_MARKETING: "cl-marketing",
  };

  it("reads the send configuration from the environment", () => {
    expect(sesSendConfigFromEnv(env)).toEqual(config);
  });

  for (const variable of Object.keys(env)) {
    it(`names ${variable} when it is missing or empty, never a value`, () => {
      for (const value of [undefined, ""]) {
        const error = (() => {
          try {
            sesSendConfigFromEnv({ ...env, [variable]: value });
          } catch (e) {
            return e as Error;
          }
          throw new Error("expected a configuration error");
        })();
        expect(error.message).toContain(variable);
        for (const v of Object.values(env)) expect(error.message).not.toContain(v);
      }
    });
  }

  const perRegionSets = {
    SES_CONFIGURATION_SET_TRANSACTIONAL: "cl-{region}-transactional",
    SES_CONFIGURATION_SET_MARKETING: "cl-{region}-marketing",
  };

  it("allows SES_REGION alone unless SES_REGIONS lists more", () => {
    expect(sesSendConfigFromEnv(env).regions).toEqual({
      defaultRegion: "eu-west-1",
      allowedRegions: ["eu-west-1"],
    });
    expect(
      sesSendConfigFromEnv({
        ...env,
        ...perRegionSets,
        SES_REGIONS: " ap-southeast-2, eu-west-1 ,eu-west-1",
      }).regions,
    ).toEqual({ defaultRegion: "eu-west-1", allowedRegions: ["ap-southeast-2", "eu-west-1"] });
  });

  it("refuses SES_REGIONS without SES_REGION, or with an entry that is not a Region, never naming a value", () => {
    expect(() =>
      sesSendConfigFromEnv({ ...env, ...perRegionSets, SES_REGIONS: "ap-southeast-2" }),
    ).toThrow("SES_REGIONS does not include SES_REGION");
    for (const value of ["eu-west-1,evil.example", "eu-west-1,,ap-southeast-2"]) {
      expect(() => sesSendConfigFromEnv({ ...env, SES_REGIONS: value })).toThrow(
        "SES_REGIONS is not an AWS Region name",
      );
      expect(() => sesSendConfigFromEnv({ ...env, SES_REGIONS: value })).not.toThrow("evil");
    }
  });

  it("refuses a configuration set name without {region} when more than one Region is allowed", () => {
    const twoRegions = { ...env, ...perRegionSets, SES_REGIONS: "eu-west-1,ap-southeast-2" };
    expect(() => sesSendConfigFromEnv(twoRegions)).not.toThrow();
    for (const variable of Object.keys(perRegionSets)) {
      const error = (() => {
        try {
          sesSendConfigFromEnv({ ...twoRegions, [variable]: "cl-eu-west-1-fixed" });
        } catch (e) {
          return e as Error;
        }
        throw new Error("expected a configuration error");
      })();
      expect(error.message).toBe(
        `${variable} must contain {region} when SES_REGIONS lists more than one Region`,
      );
    }
    // One Region: a fixed name is fine, as before.
    expect(() =>
      sesSendConfigFromEnv({ ...env, SES_CONFIGURATION_SET_MARKETING: "cl-fixed" }),
    ).not.toThrow();
    expect(() =>
      createSesEmailProvider({
        config: {
          ...config,
          regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1", "ap-southeast-2"] },
        },
        events,
      }),
    ).toThrow("SES_CONFIGURATION_SET_TRANSACTIONAL must contain {region}");
  });

  it("names SES_REGION, not its value, when the Region is malformed", () => {
    const value = "eu-west-1.attacker.example";
    expect(() => sesSendConfigFromEnv({ ...env, SES_REGION: value })).toThrow(/SES_REGION/);
    expect(() => sesSendConfigFromEnv({ ...env, SES_REGION: value })).not.toThrow(value);
  });
});
