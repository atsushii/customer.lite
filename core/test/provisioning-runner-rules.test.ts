// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  dnsWarningMail,
  parentDomainsOf,
  workspaceHasBudgetSource,
  type ObservedDnsRecord,
  type ProvisioningCallLimit,
  type ProvisioningPacing,
} from "../src/index";
import {
  initialPacing,
  intervalAfter,
  nextCallAt,
  pacingWithCall,
} from "../src/sending-domains/provisioning/pacing";
import {
  MAX_INTERVAL_MS,
  backoffMs,
  nextPollAt,
  taggedFor,
  tenantNameOf,
} from "../src/sending-domains/provisioning/schedule";
import {
  formatVerificationStep,
  parseVerificationStep,
} from "../src/sending-domains/provisioning/verification-step";

// The provisioning runner's pure rules (ADR 0039 and its amendment of 2026-11-29): pacing and
// call limits, backoff, the poll schedule, names and tags, and the DNS warning mail's text.

const MINUTE = 60_000;

describe("pacing", () => {
  it("allows one call per interval, the first at once", () => {
    let pacing = initialPacing(2_000);
    expect(nextCallAt(pacing, "getDomain", [], 100)).toBe(100);
    pacing = pacingWithCall(pacing, "getDomain", [], 100);
    expect(nextCallAt(pacing, "getDomain", [], 101)).toBe(2_100);
    expect(nextCallAt(pacing, "getDomain", [], 5_000)).toBe(5_000);
  });

  it("holds a limited operation until the oldest call in the window leaves it, and counts only its operations", () => {
    const limits: ProvisioningCallLimit[] = [
      { operations: ["createDomain", "deleteDomain"], windowMs: 10 * MINUTE, max: 2 },
    ];
    let pacing: ProvisioningPacing = initialPacing(1_000);
    pacing = pacingWithCall(pacing, "createDomain", limits, 0);
    pacing = pacingWithCall(pacing, "getDomain", limits, 1_000);
    pacing = pacingWithCall(pacing, "deleteDomain", limits, 2_000);
    expect(pacing.recentCalls.map((c) => c.operation)).toEqual(["createDomain", "deleteDomain"]);
    expect(nextCallAt(pacing, "createDomain", limits, 3_000)).toBe(10 * MINUTE);
    expect(nextCallAt(pacing, "getDomain", limits, 3_000)).toBe(3_000);
    // A call no window still counts is dropped.
    pacing = pacingWithCall(pacing, "createDomain", limits, 11 * MINUTE);
    expect(pacing.recentCalls.map((c) => c.at)).toEqual([11 * MINUTE]);
  });

  it("doubles the interval on throttling up to a minute, and goes back to the base on any other outcome", () => {
    let pacing = initialPacing(1_000);
    for (let i = 0; i < 10; i += 1) {
      pacing = { ...pacing, intervalMs: intervalAfter(pacing, "throttled", 1_000) };
    }
    expect(pacing.intervalMs).toBe(MAX_INTERVAL_MS);
    expect(intervalAfter(pacing, "ok", 1_000)).toBe(1_000);
    expect(intervalAfter(pacing, "unknown", 1_000)).toBe(1_000);
  });
});

describe("schedule", () => {
  it("backs off exponentially from the first retry, capped", () => {
    expect(backoffMs(2)).toBe(2 * backoffMs(1));
    expect(backoffMs(100)).toBe(backoffMs(99));
  });

  it("polls at 1, 5, 15, and 30 minutes, then hourly, never past the final check", () => {
    const gaps = [0, 1, 2, 3, 4, 5].map((polls) => nextPollAt(0, polls, Infinity));
    expect(gaps).toEqual([1, 4, 10, 15, 60, 60].map((m) => m * MINUTE));
    expect(nextPollAt(0, 5, 30 * MINUTE)).toBe(30 * MINUTE);
  });

  it("names the tenant by the prefix and workspace ID, and none that SES would refuse", () => {
    expect(tenantNameOf(null, "wsp_abc")).toBe("wsp_abc");
    expect(tenantNameOf("stg", "wsp_abc")).toBe("stg-wsp_abc");
    expect(tenantNameOf("a b", "wsp_abc")).toBeNull();
  });

  it("finds parents on whole labels, nearest first", () => {
    expect(parentDomainsOf("news.mail.example.test")).toEqual([
      "mail.example.test",
      "example.test",
      "test",
    ]);
  });

  it("counts a resource as this workspace's only with both tags", () => {
    const tags = { "customer-lite:environment": "prod", "customer-lite:workspace": "wsp_a" };
    expect(taggedFor(tags, "prod", "wsp_a")).toBe(true);
    expect(taggedFor(tags, "stg", "wsp_a")).toBe(false);
    expect(taggedFor(tags, "prod", "wsp_b")).toBe(false);
  });

  it("round-trips a verification step", () => {
    for (const step of ["dns", "poll:3", "probe", "poll:0+repaired", "dns+repaired"]) {
      expect(formatVerificationStep(parseVerificationStep(step))).toBe(step);
    }
    expect(parseVerificationStep(null)).toEqual({ phase: "dns", polls: 0, repaired: false });
    expect(() => parseVerificationStep("nope")).toThrow();
  });
});

describe("the plan check (cloud mode)", () => {
  const sources = (allowance: number | null, grants: number) => ({
    organizationOf: (ws: string) => Promise.resolve(ws === "wsp_none" ? null : "org_a"),
    allowanceSourcesOf: () =>
      Promise.resolve({ operatorAllowance: allowance, subscription: null } as never),
    creditGrantsOf: () =>
      Promise.resolve(Array.from({ length: grants }, () => ({ amount: 1, voided: 0 }) as never)),
  });

  it("answers yes for an allowance or an unexpired credit grant, no otherwise", async () => {
    expect(await workspaceHasBudgetSource(sources(1_000, 0), "wsp_a", Date.UTC(2026, 10, 29))).toBe(
      true,
    );
    expect(await workspaceHasBudgetSource(sources(null, 1), "wsp_a", Date.UTC(2026, 10, 29))).toBe(
      true,
    );
    expect(await workspaceHasBudgetSource(sources(null, 0), "wsp_a", Date.UTC(2026, 10, 29))).toBe(
      false,
    );
    expect(await workspaceHasBudgetSource(sources(0, 0), "wsp_a", Date.UTC(2026, 10, 29))).toBe(
      false,
    );
    expect(await workspaceHasBudgetSource(sources(1_000, 1), "wsp_none", 0)).toBe(false);
  });
});

describe("the DNS warning mail", () => {
  const record = (
    purpose: ObservedDnsRecord["purpose"],
    name: string,
    state: ObservedDnsRecord["state"],
  ) => ({ purpose, name, state, type: "TXT", value: "v" }) as ObservedDnsRecord;

  it("lists only the records it needs, says sending goes on, and tells a proxied record to be DNS only", () => {
    const mail = dnsWarningMail("example.test", [
      record("dkim", "a._domainkey.example.test", "missing"),
      record("mail_from_mx", "bounce.example.test", "proxied"),
      record("mail_from_spf", "bounce.example.test", "present"),
      record("dmarc", "_dmarc.example.test", "missing"),
    ]);
    expect(mail!.subject).toBe("Some DNS records for example.test need fixing");
    expect(mail!.text).toBe(
      [
        "Hi,",
        "",
        "Our daily DNS check of example.test found 2 records that need fixing. Mail from example.test is still going out for now.",
        "",
        "Please fix these at your DNS host:",
        "",
        "- DKIM CNAME at a._domainkey.example.test",
        "  Not found. Publish it with this value: v",
        "- MAIL FROM MX at bounce.example.test",
        "  Proxied by your DNS host. Set this record to DNS only.",
        "",
        "If the email provider stops finding these records too, it will stop sending from example.test. We'll check again every day, and this warning clears once every record is found.",
        "",
        "Only the workspace's admins get this email.",
      ].join("\n"),
    );
    expect(mail!.text).not.toContain("_dmarc");
    expect(mail!.text).not.toContain("MAIL FROM SPF");
  });

  it("says what a mismatched record should be, and counts one record as one", () => {
    const mail = dnsWarningMail("example.test", [
      record("mail_from_spf", "bounce.example.test", "mismatch"),
    ]);
    expect(mail!.text).toContain("found 1 record that needs fixing.");
    expect(mail!.text).toContain("  Its value is different. Change it to: v");
  });

  it("has no mail when no record it lists needs fixing", () => {
    expect(
      dnsWarningMail("example.test", [
        record("dmarc", "_dmarc.example.test", "missing"),
        record("dkim", "a._domainkey.example.test", "unchecked"),
      ]),
    ).toBeNull();
  });
});
