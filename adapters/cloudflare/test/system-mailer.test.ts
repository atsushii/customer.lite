// SPDX-License-Identifier: AGPL-3.0-only
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CloudflareSystemMailConfigurationError,
  cloudflareSystemMailerFromEnv,
  type CloudflareSystemMailEnv,
  createCloudflareSystemMailer,
} from "../src/index";
import { bindingError, stubSendEmail } from "./send-email-stub";

afterEach(() => vi.restoreAllMocks());

const from = "system@example.test";
const mail = { to: "approver@example.test", subject: "Approve v2", text: "Open the link" };

function mailerThatThrows(error: unknown) {
  const stub = stubSendEmail(async () => {
    throw error;
  });
  return {
    stub,
    mailer: createCloudflareSystemMailer({ binding: stub.binding, from }),
  };
}

describe("Cloudflare system mailer: outcomes", () => {
  it.each([
    ["E_VALIDATION_ERROR", "validation_error"],
    ["E_FIELD_MISSING", "field_missing"],
    ["E_TOO_MANY_RECIPIENTS", "too_many_recipients"],
    ["E_TOO_MANY_ATTACHMENTS", "too_many_attachments"],
    ["E_SENDER_NOT_VERIFIED", "sender_not_verified"],
    ["E_RECIPIENT_NOT_ALLOWED", "recipient_not_allowed"],
    ["E_RECIPIENT_SUPPRESSED", "recipient_suppressed"],
    ["E_ACCOUNT_SUSPENDED", "account_suspended"],
    ["E_SENDER_DOMAIN_NOT_AVAILABLE", "sender_domain_not_available"],
    ["E_CONTENT_TOO_LARGE", "content_too_large"],
    ["E_RATE_LIMIT_EXCEEDED", "rate_limit_exceeded"],
    ["E_DAILY_LIMIT_EXCEEDED", "daily_limit_exceeded"],
    ["E_HEADER_NOT_ALLOWED", "header_not_allowed"],
    ["E_HEADER_USE_API_FIELD", "header_use_api_field"],
    ["E_HEADER_VALUE_INVALID", "header_value_invalid"],
    ["E_HEADER_VALUE_TOO_LONG", "header_value_too_long"],
    ["E_HEADER_NAME_INVALID", "header_name_invalid"],
    ["E_HEADERS_TOO_LARGE", "headers_too_large"],
    ["E_HEADERS_TOO_MANY", "headers_too_many"],
  ])("%s is rejected as %s", async (code, providerReason) => {
    const { mailer } = mailerThatThrows(bindingError(code, "refused"));
    expect(await mailer.send(mail)).toEqual({ status: "rejected", providerReason });
  });

  it.each([
    [
      "a delivery failure, which may have reached the recipient",
      bindingError("E_DELIVERY_FAILED", "x"),
      "delivery_failed",
    ],
    [
      "the service's internal error",
      bindingError("E_INTERNAL_SERVER_ERROR", "x"),
      "internal_server_error",
    ],
    ["an unrecognized code", bindingError("E_SOMETHING_NEW", "x"), "unrecognized_error"],
    ["an error without a code", new Error("network connection lost"), "unrecognized_error"],
    ["a thrown non-Error", "boom", "unrecognized_error"],
  ])("%s is unknown, after one attempt", async (_case, error, providerReason) => {
    const { stub, mailer } = mailerThatThrows(error);
    expect(await mailer.send(mail)).toEqual({ status: "unknown", providerReason });
    expect(stub.received).toHaveLength(1);
  });

  it("a binding that throws synchronously is unknown", async () => {
    const binding = {
      send() {
        throw new Error("binding broke");
      },
    } as unknown as SendEmail;
    const mailer = createCloudflareSystemMailer({ binding, from });
    expect(await mailer.send(mail)).toEqual({
      status: "unknown",
      providerReason: "unrecognized_error",
    });
  });

  it.each([
    ["without a message ID", {} as EmailSendResult],
    ["with an empty message ID", { messageId: "" }],
  ])("an answer %s is unknown", async (_case, answer) => {
    const stub = stubSendEmail(async () => answer);
    const mailer = createCloudflareSystemMailer({ binding: stub.binding, from });
    expect(await mailer.send(mail)).toEqual({
      status: "unknown",
      providerReason: "unrecognized_response",
    });
  });

  it("a send that does not settle in time is unknown, and is not attempted again", async () => {
    const stub = stubSendEmail(() => new Promise(() => {}));
    const mailer = createCloudflareSystemMailer({
      binding: stub.binding,
      from,
      timeoutMs: 5,
    });
    expect(await mailer.send(mail)).toEqual({ status: "unknown", providerReason: "timeout" });
    expect(stub.received).toHaveLength(1);
  });

  it("logs a failure by its outcome and code only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { mailer } = mailerThatThrows(
      bindingError("E_RECIPIENT_SUPPRESSED", `${mail.to} is suppressed (${mail.subject})`),
    );
    await mailer.send(mail);
    expect(log.mock.calls).toEqual([["system mail not sent: rejected recipient_suppressed"]]);
  });
});

describe("Cloudflare system mailer: configuration", () => {
  const binding = stubSendEmail(async () => ({ messageId: "m" })).binding;

  it("reads the sender from SYSTEM_MAIL_FROM and the binding from SYSTEM_MAIL", async () => {
    const stub = stubSendEmail(async () => ({ messageId: "m" }));
    const mailer = cloudflareSystemMailerFromEnv({
      SYSTEM_MAIL: stub.binding,
      SYSTEM_MAIL_FROM: from,
    });
    expect(await mailer.send(mail)).toEqual({ status: "accepted", providerMessageId: "m" });
    expect(stub.received[0]!.from).toBe(from);
  });

  const cases: [string, CloudflareSystemMailEnv, string, string][] = [
    [
      "no binding",
      { SYSTEM_MAIL_FROM: from },
      "SYSTEM_MAIL",
      "SYSTEM_MAIL is not bound to a send_email binding",
    ],
    ["no sender", { SYSTEM_MAIL: binding }, "SYSTEM_MAIL_FROM", "SYSTEM_MAIL_FROM is not set"],
    [
      "an empty sender",
      { SYSTEM_MAIL: binding, SYSTEM_MAIL_FROM: "" },
      "SYSTEM_MAIL_FROM",
      "SYSTEM_MAIL_FROM is not set",
    ],
    ...[
      "system",
      "system@",
      "@example.test",
      "system@localhost",
      "System <system@example.test>",
      "system@example.test,other@example.test",
      "two@at@example.test",
    ].map(
      (value) =>
        [
          `a malformed sender ${value}`,
          { SYSTEM_MAIL: binding, SYSTEM_MAIL_FROM: value },
          "SYSTEM_MAIL_FROM",
          "SYSTEM_MAIL_FROM is not a single email address",
        ] satisfies (typeof cases)[number],
    ),
  ];
  it.each(cases)(
    "%s fails with an error naming the variable, not its value",
    (_case, values, variable, message) => {
      let thrown: unknown;
      try {
        cloudflareSystemMailerFromEnv(values);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CloudflareSystemMailConfigurationError);
      expect(thrown).toMatchObject({ variable, message });
    },
  );

  it("refuses a malformed sender when built directly", () => {
    expect(() => createCloudflareSystemMailer({ binding, from: "not an address" })).toThrow(
      new CloudflareSystemMailConfigurationError(
        "SYSTEM_MAIL_FROM",
        "is not a single email address",
      ),
    );
  });
});

describe("Cloudflare system mailer on the local send_email binding", () => {
  it("sends text and HTML through the binding", async () => {
    const mailer = cloudflareSystemMailerFromEnv(env);
    const result = await mailer.send({ ...mail, html: "<p>Open the link</p>" });
    expect(result).toMatchObject({ status: "accepted" });
    if (result.status === "accepted") expect(result.providerMessageId).not.toBe("");
  });

  it("does not report a recipient the binding refuses as accepted, and logs only the outcome and code", async () => {
    // Locally the binding throws a plain Error quoting the address, with no code
    // (unknown); the deployed service throws E_RECIPIENT_NOT_ALLOWED (rejected).
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const mailer = cloudflareSystemMailerFromEnv(env);
    const result = await mailer.send({ ...mail, to: "stranger@example.test" });
    if (result.status === "accepted")
      throw new Error("a refused recipient was reported as accepted");
    expect(log.mock.calls).toEqual([
      [`system mail not sent: ${result.status} ${result.providerReason}`],
    ]);
  });
});
