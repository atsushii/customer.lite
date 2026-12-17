// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { deferredSystemMailerFromEnv, MAIL_LOGO_PATH, mailLogoUrlFromEnv } from "../src/config";
import { isApiPath } from "@customer-lite/composition";

// System mail signs off with the logo the Worker serves on APP_ORIGIN (ADR 0029's amendment of
// 2026-12-02): the dashboard's public/mail-logo.png. Without an APP_ORIGIN it signs with the name.

interface SentSystemMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

function recordingBinding() {
  const sent: SentSystemMail[] = [];
  const binding = {
    async send(message: SentSystemMail) {
      sent.push(message);
      return { messageId: `system-${sent.length}` };
    },
  } as unknown as SendEmail;
  return { binding, sent };
}

const mail = { to: "ann@example.test", subject: "Hello", text: "Hi,\n\nA line." };

describe("the system mail's sign-off", () => {
  it("is the dashboard's logo on APP_ORIGIN, a path the dashboard's assets serve", () => {
    expect(MAIL_LOGO_PATH).toBe("/mail-logo.png");
    expect(isApiPath(MAIL_LOGO_PATH)).toBe(false);
    expect(mailLogoUrlFromEnv({ ...env, APP_ORIGIN: "https://app.example.test" })).toBe(
      "https://app.example.test/mail-logo.png",
    );
  });

  it("has no logo without a valid APP_ORIGIN", () => {
    expect(mailLogoUrlFromEnv({ ...env, APP_ORIGIN: undefined })).toBeNull();
    expect(mailLogoUrlFromEnv({ ...env, APP_ORIGIN: "https://app.test/x" })).toBeNull();
  });

  it("ends every mail the system mailer sends, with the logo in its HTML part", async () => {
    const { binding, sent } = recordingBinding();
    const mailer = deferredSystemMailerFromEnv({
      ...env,
      SYSTEM_MAIL: binding,
      SYSTEM_MAIL_FROM: "system@system.test",
      APP_ORIGIN: "https://app.example.test",
    });
    expect(await mailer.send(mail)).toEqual({ status: "accepted", providerMessageId: "system-1" });
    expect(sent[0]!.text).toBe("Hi,\n\nA line.\n\nThanks,\nCustomer.lite");
    expect(sent[0]!.html).toContain(
      '<img src="https://app.example.test/mail-logo.png" width="28" height="28" alt="Customer.lite"',
    );
  });

  it("signs with the name alone when APP_ORIGIN is unset", async () => {
    const { binding, sent } = recordingBinding();
    await deferredSystemMailerFromEnv({
      ...env,
      SYSTEM_MAIL: binding,
      SYSTEM_MAIL_FROM: "system@system.test",
      APP_ORIGIN: undefined,
    }).send(mail);
    expect(sent[0]!.text).toBe("Hi,\n\nA line.\n\nThanks,\nCustomer.lite");
    expect(sent[0]!.html).not.toContain("<img");
    expect(sent[0]!.html).toContain(">Customer.lite</td>");
  });
});
