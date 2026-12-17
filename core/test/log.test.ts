// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CREDENTIAL_PREFIXES,
  errorSummaryForLog,
  logError,
  logWarning,
  redactForLog,
} from "../src/index";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("redactForLog", () => {
  it("redacts every credential prefix and Bearer credentials", () => {
    expect(
      redactForLog(
        "cl_sk_a1 cl_rk_b-2 cl_pk_c_3 cl_whsec_d4 authorization: Bearer some.token, bearer x",
      ),
    ).toBe(
      "cl_sk_[redacted] cl_rk_[redacted] cl_pk_[redacted] cl_whsec_[redacted] " +
        "authorization: Bearer [redacted], Bearer [redacted]",
    );
  });

  it("redacts each prefix in the one credential list", () => {
    for (const prefix of Object.values(CREDENTIAL_PREFIXES)) {
      expect(redactForLog(`key ${prefix}abc123`)).toBe(`key ${prefix}[redacted]`);
      expect(redactForLog(`key_${prefix}abc123`)).toBe(`key_${prefix}[redacted]`);
    }
  });

  it("redacts the whole of a webhook signing secret, whose standard base64 holds + / and = (ADR 0059)", () => {
    const secret = "cl_whsec_ab+/cd+ef/gh0123456789ABCDEFGHIJKLMNOPQRSTUVWX=";
    expect(redactForLog(`secret ${secret} end`)).toBe("secret cl_whsec_[redacted] end");
    expect(redactForLog(`"secret":"${secret}"`)).toBe('"secret":"cl_whsec_[redacted]"');
    // As a receiver's library takes it, without cl_, and URL-encoded.
    expect(redactForLog(`key ${secret.slice("cl_".length)} end`)).toBe("key whsec_[redacted] end");
    expect(redactForLog(`?s=${encodeURIComponent(secret)}&x`)).toBe("?s=cl_whsec_[redacted]&x");
  });

  it("masks email addresses", () => {
    expect(
      redactForLog(
        "duplicate customer ann.lee+test@example.co.uk, contact <Bob_O'Neil@mail.example.com>",
      ),
    ).toBe("duplicate customer [email], contact <[email]>");
    expect(redactForLog('{"email":"x@y.io"}')).toBe('{"email":"[email]"}');
    expect(redactForLog("Bearer ann@example.com")).toBe("Bearer [redacted]");
    expect(redactForLog("josé@example.com, müller@bücher.de")).toBe("[email], [email]");
  });

  it("masks IPv4 and IPv6 addresses", () => {
    expect(redactForLog("from 203.0.113.7:443 and 10.0.0.1")).toBe("from [ip]:443 and [ip]");
    expect(
      redactForLog("from 2001:0db8:85a3:0000:0000:8a2e:0370:7334 via 2001:db8::8a2e:370:7334"),
    ).toBe("from [ip] via [ip]");
  });

  it.each([
    "project prj_1 failed",
    "wake item deliver failed and was quarantined",
    "import @customer-lite/core at react@18.3.1",
    "user@localhost has no domain",
    "steps.2.value at 12:30:45 on 2026-11-11T10:20:30Z",
    "std::vector and a::b and fe80::1",
    "version 1.2.3 and 999.1.1.1 and step 256.0.0.1",
  ])("leaves %s alone", (text) => {
    expect(redactForLog(text)).toBe(text);
  });

  it("stays linear on long text with no address in it", () => {
    // Without the lookbehind the email pattern rescans from every position: seconds at this size.
    const started = performance.now();
    for (const text of ["a".repeat(50_000), "a.".repeat(25_000), "a@" + "a-".repeat(25_000)]) {
      expect(redactForLog(text)).toBe(text);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("errorSummaryForLog", () => {
  it("summarizes every error of an AggregateError, redacted", () => {
    const both = new AggregateError(
      [new Error("queue down"), new TypeError("mail to ann@example.com refused")],
      "outbox drain failed for every kind",
    );
    expect(errorSummaryForLog(both)).toBe(
      "AggregateError: outbox drain failed for every kind [Error: queue down; TypeError: mail to [email] refused]",
    );
  });

  it("keeps the error name and the redacted message, and nothing of a non-Error", () => {
    expect(errorSummaryForLog(new RangeError("key cl_sk_x for ann@example.com"))).toBe(
      "RangeError: key cl_sk_[redacted] for [email]",
    );
    expect(errorSummaryForLog({ password: "hunter2" })).toBe("non-Error thrown (object)");
  });
});

describe("logError", () => {
  it("logs the redacted message and error summary, never the raw error", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = Object.assign(new Error("refused ann@example.com from 198.51.100.4"), {
      payload: { email: "ann@example.com" },
    });
    logError("send for ann@example.com failed", error);
    logError("no error here, cl_sk_secret");
    expect(log.mock.calls).toEqual([
      ["send for [email] failed", "Error: refused [email] from [ip]"],
      ["no error here, cl_sk_[redacted]"],
    ]);
  });
});

describe("logWarning", () => {
  it("logs the redacted message at warning level, not as an error", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errored = vi.spyOn(console, "error").mockImplementation(() => {});
    logWarning("event for ann@example.com acknowledged, cl_sk_secret");
    expect(warned.mock.calls).toEqual([["event for [email] acknowledged, cl_sk_[redacted]"]]);
    expect(errored).not.toHaveBeenCalled();
  });
});
