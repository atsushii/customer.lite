// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { disposableEmailMatcher, isDisposableEmail } from "../src/auth/disposable-email";
import { DISPOSABLE_EMAIL_DOMAINS } from "../src/auth/disposable-email-domains";

// While anyone may sign in, an address at a disposable domain does not sign up
// (ADR 0040, amendment of 2026-12-06). The domains are a vendored snapshot that only
// scripts/update-disposable-email-domains.mjs writes.

describe("disposableEmailMatcher", () => {
  const listed = disposableEmailMatcher(["mailinator.com", "0-mailer.dynv6.net"]);

  it("matches a listed domain whatever its case, with a trailing dot or spaces", () => {
    expect(listed("someone@mailinator.com")).toBe(true);
    expect(listed("Someone@MAILINATOR.COM")).toBe(true);
    expect(listed(" someone@mailinator.com. ")).toBe(true);
  });

  it("matches a domain below a listed one, at any depth", () => {
    expect(listed("someone@inbox.mailinator.com")).toBe(true);
    expect(listed("someone@a.b.mailinator.com")).toBe(true);
    expect(listed("someone@x.0-mailer.dynv6.net")).toBe(true);
  });

  it("does not match a parent of a listed domain, a lookalike, or another domain", () => {
    expect(listed("someone@dynv6.net")).toBe(false);
    expect(listed("someone@notmailinator.com")).toBe(false);
    expect(listed("someone@mailinator.com.example.com")).toBe(false);
    expect(listed("someone@example.com")).toBe(false);
  });

  it("reads the domain after the last @, as mail does", () => {
    expect(listed('"a@example.com"@mailinator.com')).toBe(true);
    expect(listed("someone@mailinator.com@example.com")).toBe(false);
  });

  it("matches a full-width or Unicode spelling of a listed domain", () => {
    expect(listed("someone@ｍａｉｌｉｎａｔｏｒ.com")).toBe(true);
    expect(listed("someone@mailinator。com")).toBe(true);
  });

  it("matches nothing for a string with no domain", () => {
    expect(listed("someone")).toBe(false);
    expect(listed("someone@")).toBe(false);
    expect(listed("")).toBe(false);
  });
});

describe("isDisposableEmail, on the vendored snapshot", () => {
  it("knows well-known disposable domains and leaves common providers alone", () => {
    expect(isDisposableEmail("x@mailinator.com")).toBe(true);
    expect(isDisposableEmail("x@yopmail.com")).toBe(true);
    for (const domain of [
      "gmail.com",
      "outlook.com",
      "icloud.com",
      "example.com",
      "example.test",
    ]) {
      expect(isDisposableEmail(`x@${domain}`)).toBe(false);
    }
  });

  it("keeps the snapshot sorted, in lower case, and without duplicates", () => {
    const domains = DISPOSABLE_EMAIL_DOMAINS.split(" ");
    expect(domains.length).toBeGreaterThan(1000);
    expect(domains).toEqual([...new Set(domains)].sort());
    expect(domains.every((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d))).toBe(true);
  });
});
