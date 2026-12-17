// SPDX-License-Identifier: AGPL-3.0-only
import type { NormalizedProviderEvent } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSesEmailProvider,
  SES_EVENTS_SECRET_HEADER,
  SesConfigurationError,
  sesEventsConfigFromEnv,
  type SesEventsConfig,
  type SesSendConfig,
} from "../src/index";
import {
  SES_EVENT_FIXTURES,
  sesEventBody,
  sesEventsRequest,
  type SesEventFixture,
} from "../src/testing";

// Verifying and normalizing SES events from EventBridge (ADR 0034), with the
// anonymized fixtures of src/testing/fixtures.

const config: SesSendConfig = {
  regions: { defaultRegion: "eu-west-1", allowedRegions: ["eu-west-1"] },
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  configurationSets: { transactional: "cl-transactional", marketing: "cl-marketing" },
};
const SECRET = "ses-events-secret-for-tests";
const ACCOUNT = "123456789012";

function provider(events: SesEventsConfig = { secret: SECRET, accountId: null }) {
  return createSesEmailProvider({ config, events, fetch: () => Promise.reject(new Error("no")) });
}

const tags = { projectId: "prj_fixture", messageId: "msg_fixture", attemptId: "att_fixture" };
const SES_MESSAGE_ID = "0102019a7c191be4-e9aedb9a-02f9-4d12-a87d-dd0099a07f8a-000000";

afterEach(() => vi.restoreAllMocks());

describe("SES events: verification", () => {
  it("accepts an aws.ses event carrying the events secret", async () => {
    expect(await provider().verifyWebhook(sesEventsRequest(SECRET, sesEventBody("send")))).toBe(
      true,
    );
  });

  it("refuses a wrong or missing secret before parsing anything", async () => {
    const parse = vi.spyOn(JSON, "parse");
    const ses = provider();
    for (const secret of [
      null,
      "",
      "wrong",
      `${SECRET}x`,
      SECRET.slice(0, -1),
      SECRET.toUpperCase(),
    ]) {
      expect(await ses.verifyWebhook(sesEventsRequest(secret, sesEventBody("send")))).toBe(false);
    }
    expect(parse).not.toHaveBeenCalled();
  });

  it("reads the secret from the lower-case header name the HTTP surface passes", () => {
    expect(SES_EVENTS_SECRET_HEADER).toBe("x-ses-events-secret");
  });

  it("refuses an event whose source is not aws.ses", async () => {
    const ses = provider();
    for (const body of [
      sesEventBody("send", { source: "aws.events" }),
      sesEventBody("send", { source: "" }).replace('"source":"",', ""),
    ]) {
      expect(await ses.verifyWebhook(sesEventsRequest(SECRET, body))).toBe(false);
    }
  });

  it("leaves a body that is not an event object to normalization, which refuses it, once the secret matches", async () => {
    const ses = provider();
    for (const body of ["not json", "null", "[]", '"aws.ses"']) {
      expect(await ses.verifyWebhook(sesEventsRequest(SECRET, body))).toBe(true);
      expect(() => ses.normalizeEvents(body)).toThrow();
    }
  });

  it("checks the account when one is configured, and accepts any account when none is", async () => {
    const pinned = provider({ secret: SECRET, accountId: ACCOUNT });
    expect(await pinned.verifyWebhook(sesEventsRequest(SECRET, sesEventBody("send")))).toBe(true);
    expect(
      await pinned.verifyWebhook(
        sesEventsRequest(SECRET, sesEventBody("send", { account: "210987654321" })),
      ),
    ).toBe(false);
    expect(
      await provider().verifyWebhook(
        sesEventsRequest(SECRET, sesEventBody("send", { account: "210987654321" })),
      ),
    ).toBe(true);
  });
});

describe("SES events: normalization", () => {
  const normalized = (fixture: SesEventFixture) =>
    provider().normalizeEvents(sesEventBody(fixture));
  const one = (type: NormalizedProviderEvent["type"], fixture: SesEventFixture, extra = {}) => ({
    fixture,
    expected: [
      {
        providerEventId: expect.any(String),
        type,
        providerMessageId: SES_MESSAGE_ID,
        occurredAt: Date.parse("2026-11-15T09:00:01Z"),
        tags,
        ...extra,
      },
    ],
  });

  // ADR 0034's mapping, one row per SES event.
  for (const { fixture, expected } of [
    one("send", "send"),
    one("delivered", "delivery"),
    one("delayed", "delivery-delay"),
    one("hard_bounce", "bounce-permanent"),
    one("hard_bounce", "bounce-on-tenant-suppression-list", { suppressionList: "tenant" }),
    one("hard_bounce", "bounce-on-account-suppression-list", { suppressionList: "account" }),
    one("hard_bounce", "bounce-suppressed", { suppressionList: "global" }),
    one("hard_bounce", "complaint-on-account-suppression-list", { suppressionList: "account" }),
    one("soft_bounce", "bounce-transient"),
    one("soft_bounce", "bounce-undetermined"),
    one("complaint", "complaint"),
    one("reject", "reject"),
    one("rendering_failure", "rendering-failure"),
  ]) {
    it(`maps ${fixture} as ADR 0034 says`, () => {
      expect(normalized(fixture)).toEqual(expected);
    });
  }

  it("uses the EventBridge event ID, which EventBridge keeps across its retries, as the provider event ID", () => {
    const body = sesEventBody("delivery", { id: "eb-event-1" });
    expect(provider().normalizeEvents(body)[0]?.providerEventId).toBe("eb-event-1");
    expect(provider().normalizeEvents(body)).toEqual(provider().normalizeEvents(body));
  });

  it("normalizes a message event the same whatever its region (ADR 0037)", () => {
    const home = provider().normalizeEvents(sesEventBody("bounce-permanent"));
    const away = provider().normalizeEvents(
      sesEventBody("bounce-permanent", { region: "ap-southeast-2" }),
    );
    expect(away).toEqual(home);
  });

  it("ignores SES tenant status events until the auto-pause applies them", () => {
    expect(normalized("tenant-sending-status-enabled")).toEqual([]);
    expect(normalized("tenant-sending-status-disabled")).toEqual([]);
  });

  it("ignores aws.ses events of a type it does not use", () => {
    for (const detailType of ["Email Opened", "Email Clicked", "Some Future Event"]) {
      expect(provider().normalizeEvents(sesEventBody("send", { detailType }))).toEqual([]);
    }
  });

  it("reads its lookup tables by own key only: a detail-type or subtype named like an Object property", () => {
    for (const detailType of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(provider().normalizeEvents(sesEventBody("send", { detailType }))).toEqual([]);
    }
    for (const bounceSubType of ["constructor", "toString", "__proto__"]) {
      const event = JSON.parse(sesEventBody("bounce-permanent")) as {
        detail: { bounce: { bounceSubType: string } };
      };
      event.detail.bounce.bounceSubType = bounceSubType;
      const [normalized] = provider().normalizeEvents(JSON.stringify(event));
      expect(normalized).toMatchObject({ type: "hard_bounce" });
      expect(normalized).not.toHaveProperty("suppressionList");
    }
  });

  it("ignores a message event without this service's send-time tags", () => {
    const event = JSON.parse(sesEventBody("delivery")) as {
      detail: { mail: { tags: Record<string, string[]> } };
    };
    delete event.detail.mail.tags.attempt_id;
    expect(provider().normalizeEvents(JSON.stringify(event))).toEqual([]);
  });

  it("refuses a message event it cannot read", () => {
    const event = JSON.parse(sesEventBody("bounce-permanent")) as {
      detail: { mail: Partial<{ messageId: string }> };
    };
    delete event.detail.mail.messageId;
    expect(() => provider().normalizeEvents(JSON.stringify(event))).toThrow();
    expect(() => provider().normalizeEvents("{")).toThrow();
  });

  it("returns no address, domain, or provider text from an event", () => {
    const fixtures = Object.keys(SES_EVENT_FIXTURES) as SesEventFixture[];
    const text = JSON.stringify(fixtures.flatMap((f) => normalized(f)));
    for (const personal of ["@", "example.test", "192.0.2", "smtp", "Bad content", ACCOUNT]) {
      expect(text).not.toContain(personal);
    }
  });
});

describe("SES events: configuration", () => {
  it("reads the events secret and the optional account", () => {
    expect(sesEventsConfigFromEnv({ SES_EVENTS_SECRET: SECRET })).toEqual({
      secret: SECRET,
      accountId: null,
    });
    expect(sesEventsConfigFromEnv({ SES_EVENTS_SECRET: SECRET, SES_ACCOUNT_ID: ACCOUNT })).toEqual({
      secret: SECRET,
      accountId: ACCOUNT,
    });
  });

  it("refuses a missing secret and a malformed account, naming the variable and never the value", () => {
    for (const [env, variable] of [
      [{}, "SES_EVENTS_SECRET"],
      [{ SES_EVENTS_SECRET: "" }, "SES_EVENTS_SECRET"],
      [{ SES_EVENTS_SECRET: SECRET, SES_ACCOUNT_ID: "acct-secret-ish" }, "SES_ACCOUNT_ID"],
    ] as const) {
      let error: unknown;
      try {
        sesEventsConfigFromEnv(env);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(SesConfigurationError);
      expect((error as SesConfigurationError).variable).toBe(variable);
      expect((error as Error).message).not.toContain(SECRET);
      expect((error as Error).message).not.toContain("acct-secret-ish");
    }
  });

  it("refuses to build with an empty events secret, which any request could match", () => {
    expect(() => provider({ secret: "", accountId: null })).toThrow(SesConfigurationError);
  });
});
