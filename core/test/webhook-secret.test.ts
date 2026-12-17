// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  bytesToBase64,
  MESSAGE_EVENT_TYPE_GROUPS,
  MESSAGE_EVENT_TYPES,
  mintWebhookSigningSecret,
  webhookSecretLast4,
  webhookSigningKey,
  type IdGenerator,
} from "../src/index";

// A webhook signing secret (ADR 0059): `cl_whsec_` and the standard base64 of 32 random bytes,
// which are the HMAC key. A Standard Webhooks library takes it without the leading `cl_`.

const ids = (secret: string): IdGenerator => ({ next: (p) => `${p}_1`, secret: () => secret });

describe("mintWebhookSigningSecret", () => {
  it("encodes the generator's 256 random bits in standard base64, padded", () => {
    // 32 bytes: 0xfb 0xff 0xbf repeated, whose base64 holds both + and / where base64url has - and _.
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => [0xfb, 0xff, 0xbf][i % 3]!);
    const base64url = bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").slice(0, 43);
    const secret = mintWebhookSigningSecret(ids(base64url));
    expect(secret).toMatch(/^cl_whsec_[A-Za-z0-9+/]{43}=$/);
    expect(secret).toContain("+");
    expect(secret).toContain("/");
    expect(webhookSigningKey(secret)).toEqual(bytes);
  });

  it("refuses a generator secret that is not 256 bits of base64url", () => {
    expect(() => mintWebhookSigningSecret(ids("short"))).toThrow();
    expect(() => mintWebhookSigningSecret(ids("+".repeat(43)))).toThrow();
  });
});

describe("webhookSecretLast4", () => {
  it("shows the last four characters before the padding every secret ends with", () => {
    expect(webhookSecretLast4(`cl_whsec_${"A".repeat(39)}wxyz=`)).toBe("wxyz");
  });
});

describe("webhookSigningKey", () => {
  it("decodes the Standard Webhooks vector's secret with our prefix to its key", () => {
    const key = webhookSigningKey("cl_whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw");
    expect(key).not.toBeNull();
    expect(bytesToBase64(key!)).toBe("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw");
  });

  it.each([
    "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    "cl_whsec_",
    "cl_whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaS",
    "cl_whsec_MfKQ-r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  ])("refuses %s", (secret) => {
    expect(webhookSigningKey(secret)).toBeNull();
  });
});

describe("the message event type catalog", () => {
  it("has the eleven types of ADR 0059", () => {
    expect(MESSAGE_EVENT_TYPES).toEqual([
      "message.sent",
      "message.delivered",
      "message.delayed",
      "message.soft_bounced",
      "message.bounced",
      "message.complained",
      "message.content_rejected",
      "message.opened",
      "message.clicked",
      "message.unsubscribed",
      "message.failed",
    ]);
  });

  it("puts every type in exactly one of the dashboard's groups", () => {
    const grouped = MESSAGE_EVENT_TYPE_GROUPS.flatMap((g) => g.types);
    expect([...grouped].sort()).toEqual([...MESSAGE_EVENT_TYPES].sort());
    expect(MESSAGE_EVENT_TYPE_GROUPS.map((g) => g.group)).toEqual([
      "delivery",
      "problems",
      "engagement",
      "subscription",
    ]);
  });
});
