// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  parseSmtpUrl,
  SmtpSystemMailConfigurationError,
  smtpSystemMailerFromEnv,
} from "../src/index";
import { loopbackAddress } from "../src/smtp-settings";

// SMTP_URL is parsed here, not by nodemailer, which would take options such as
// `tls.rejectUnauthorized` from its query (ADR 0079 decision 21).

const password = "s3cr3t-pass";

/** The error `run` throws; fails if it throws something else or nothing. */
function configurationError(run: () => unknown): SmtpSystemMailConfigurationError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SmtpSystemMailConfigurationError);
    return error as SmtpSystemMailConfigurationError;
  }
  throw new Error("expected a configuration error");
}

describe("parseSmtpUrl", () => {
  it("reads implicit TLS from smtps, with port 465 by default", () => {
    expect(parseSmtpUrl(`smtps://mailer:${password}@mail.example.test`)).toEqual({
      secure: true,
      host: "mail.example.test",
      port: 465,
      auth: { user: "mailer", pass: password },
    });
  });

  it("reads STARTTLS from smtp, with port 587 by default, and no credentials", () => {
    expect(parseSmtpUrl("smtp://mail.example.test")).toEqual({
      secure: false,
      host: "mail.example.test",
      port: 587,
    });
    expect(parseSmtpUrl("smtp://mail.example.test:2525/").port).toBe(2525);
  });

  it("decodes percent-encoded credentials", () => {
    expect(parseSmtpUrl("smtps://a%40b.test:p%2Fw%3A1@mail.example.test").auth).toEqual({
      user: "a@b.test",
      pass: "p/w:1",
    });
  });

  it("takes an IPv6 host without its brackets", () => {
    expect(parseSmtpUrl("smtps://[2001:db8::1]:465").host).toBe("2001:db8::1");
  });

  it.each([
    ["a query", `smtps://mailer:${password}@mail.example.test/?tls.rejectUnauthorized=false`],
    ["an empty query", `smtps://mailer:${password}@mail.example.test?`],
    ["a fragment", `smtps://mailer:${password}@mail.example.test#${password}`],
    ["a path", `smtps://mailer:${password}@mail.example.test/relay`],
    ["another scheme", `https://mailer:${password}@mail.example.test`],
    ["no host", `smtps://mailer:${password}@`],
    ["a user without a password", "smtps://mailer@mail.example.test"],
    ["a password without a user", `smtps://:${password}@mail.example.test`],
    ["malformed percent-encoding", `smtps://mailer:${password}%zz@mail.example.test`],
    ["no URL at all", `mailer:${password}`],
    ["port 0", `smtps://mailer:${password}@mail.example.test:0`],
  ])("refuses %s, naming SMTP_URL and never its value", (_case, value) => {
    const error = configurationError(() => parseSmtpUrl(value));
    expect(error.variable).toBe("SMTP_URL");
    expect(error.message).toMatch(/^SMTP_URL /);
    expect(error.message).not.toContain(password);
    expect(error.message).not.toContain("mail.example.test");
    expect(error.cause).toBeUndefined();
  });
});

describe("loopbackAddress", () => {
  // `localhost` is dialled as 127.0.0.1, so a forged DNS answer for the name cannot
  // take the connection, whose certificate is not verified, elsewhere.
  it.each([
    ["localhost", "127.0.0.1"],
    ["LOCALHOST", "127.0.0.1"],
    ["127.0.0.1", "127.0.0.1"],
    ["127.1.2.3", "127.1.2.3"],
    ["::1", "::1"],
  ])("dials %s as %s, without a lookup", (host, address) =>
    expect(loopbackAddress(host)).toBe(address),
  );
  it.each([
    "mail.example.test",
    "localhost.example.test",
    "mail.localhost",
    "10.0.0.1",
    "128.0.0.1",
    "::2",
    "::ffff:10.0.0.1",
    "0.0.0.0",
  ])("takes %s as not loopback", (host) => expect(loopbackAddress(host)).toBeUndefined());
});

describe("smtpSystemMailerFromEnv", () => {
  const from = "system@example.test";

  it("builds a mailer from SMTP_URL and SYSTEM_MAIL_FROM", () => {
    const mailer = smtpSystemMailerFromEnv({
      SMTP_URL: "smtps://mail.example.test",
      SYSTEM_MAIL_FROM: from,
    });
    expect(typeof mailer.send).toBe("function");
  });

  it.each([
    [{ SYSTEM_MAIL_FROM: from }, "SMTP_URL", "SMTP_URL is not set"],
    [{ SMTP_URL: "smtps://mail.example.test" }, "SYSTEM_MAIL_FROM", "SYSTEM_MAIL_FROM is not set"],
    [
      { SMTP_URL: "smtps://mail.example.test", SYSTEM_MAIL_FROM: "not an address" },
      "SYSTEM_MAIL_FROM",
      "SYSTEM_MAIL_FROM is not a single email address",
    ],
  ])("refuses an incomplete setup, naming the variable", (env, variable, message) => {
    const error = configurationError(() => smtpSystemMailerFromEnv(env));
    expect(error.variable).toBe(variable);
    expect(error.message).toBe(message);
  });
});
