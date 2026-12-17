// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { normalizeSendingDomain } from "../src/index";

// Sending domains are normalized once, where they enter the control plane
// (ADR 0034), so the replica and the `from` check compare one spelling.

describe("normalizeSendingDomain", () => {
  it.each([
    ["example.test", "example.test"],
    ["Example.TEST", "example.test"],
    ["example.test.", "example.test"],
    ["MAIL.Example.Test.", "mail.example.test"],
    ["xn--BCHER-kva.example", "xn--bcher-kva.example"],
    // A full-width trailing dot is a dot.
    ["example.test．", "example.test"],
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeSendingDomain(input)).toBe(expected);
  });

  it.each([
    // RFC 3492, section 7.1 sample strings, as labels.
    ["他们为什么不说中文.example", "xn--ihqwcrb4cv8a8dqg056pqjye.example"],
    ["そのスピードで.example", "xn--d9juau41awczczp.example"],
    ["3年B組金八先生.example", "xn--3b-ww4c5e180e575a65lsy2b.example"],
    ["bücher.example", "xn--bcher-kva.example"],
    ["MÜNCHEN.Example", "xn--mnchen-3ya.example"],
    // A decomposed ü is the same domain as the composed one.
    ["bücher.example", "xn--bcher-kva.example"],
    // UTS 46 maps full-width and other compatibility forms to their plain letters.
    ["ｅｘａｍｐｌｅ.test", "example.test"],
    ["ⓔxample.test", "example.test"],
    ["mail.bücher.example.", "mail.xn--bcher-kva.example"],
  ])("writes the IDN %s as the A-label %s", (input, expected) => {
    expect(normalizeSendingDomain(input)).toBe(expected);
  });

  it.each([
    "",
    ".",
    "example",
    "example.",
    "a..example",
    ".example.test",
    "example.test..",
    "-mail.example.test",
    "mail-.example.test",
    "ex ample.test",
    "team@example.test",
    "example.test/path",
    "example_test.test",
    "xn--bücher.example",
    // An A-label that does not decode, or that the URL parser would not write.
    "xn--zzzz.com",
    "xn--a.com",
    "xn--.example",
    // A label starting with a combining mark, and a character UTS 46 disallows.
    "\u0308a.example",
    "a\u2488example",
    // IP addresses and what the URL parser would read as something else.
    "1.2.3.4",
    "example.0x7f",
    "[::1]",
    "ex%41mple.test",
    "example.test:25",
    "example.test?x",
    "bü cher.example",
    `${"a".repeat(64)}.example`,
    `${Array.from({ length: 64 }, () => "abc").join(".")}.example`,
  ])("refuses %j", (input) => {
    expect(normalizeSendingDomain(input)).toBeNull();
  });

  it("accepts a 253-character domain and refuses a 254-character one", () => {
    const of = (length: number) => `${"a.".repeat((length - 1) / 2)}b`;
    expect(of(253)).toHaveLength(253);
    expect(normalizeSendingDomain(of(253))).toBe(of(253));
    expect(normalizeSendingDomain(`${of(253)}.`)).toBe(of(253));
    const longer = `a${of(253)}`;
    expect(longer).toHaveLength(254);
    expect(normalizeSendingDomain(longer)).toBeNull();
  });

  it("accepts a 63-character label and refuses a label that is 64 characters as an A-label", () => {
    expect(normalizeSendingDomain(`${"a".repeat(63)}.example`)).toBe(`${"a".repeat(63)}.example`);
    expect(normalizeSendingDomain(`${"ü".repeat(60)}.example`)).toBeNull();
  });
});
