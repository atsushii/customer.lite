// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { toSendingDomainDetailView, toSendingDomainView } from "../src/actions/views";
import { relativeHost, shownRecords, type ProvisionedDomain } from "../src/index";

// The records sendingDomains.get shows (ADR 0039's amendment of 2026-11-29 on the actions, decision 4): each by
// its full name and its host relative to the domain, with its state and advice.

const domain = (over: Partial<ProvisionedDomain> = {}): ProvisionedDomain => ({
  id: "sdm_1",
  domain: "example.test",
  status: "pending_ownership",
  managedBy: "runtime",
  ownershipToken: "dv_token",
  mailFromDomain: "bounce.example.test",
  removalReason: null,
  failureReason: null,
  waitingReason: null,
  claimedAt: null,
  expiresAt: 1,
  verifiedAt: null,
  lastCheckedAt: null,
  identityCreatedAt: null,
  lastUnknownCreateAt: null,
  dkimMissingChecks: 0,
  dkim: null,
  recordStates: [],
  dnsWarningSince: null,
  ...over,
});

describe("relativeHost", () => {
  it("names the record relative to the domain, @ for the domain itself", () => {
    expect(relativeHost("example.test", "example.test")).toBe("@");
    expect(relativeHost("_customer-lite.example.test", "example.test")).toBe("_customer-lite");
    expect(relativeHost("a._domainkey.mail.example.test", "mail.example.test")).toBe(
      "a._domainkey",
    );
    // A name not under the domain (never shown) is kept whole, never cut on a partial label.
    expect(relativeHost("badexample.test", "example.test")).toBe("badexample.test");
  });
});

describe("shownRecords", () => {
  it("shows only the ownership TXT while pending_ownership, unchecked until a check saw it", () => {
    expect(shownRecords(domain(), null)).toEqual([
      {
        purpose: "ownership",
        type: "TXT",
        name: "_customer-lite.example.test",
        host: "_customer-lite",
        value: "customer-lite-domain-verification=dv_token",
        priority: null,
        required: true,
        state: "unchecked",
        advice: expect.stringContaining("publish this record"),
      },
    ]);
  });

  it("shows DKIM, MAIL FROM, and DMARC once the identity exists, with each state's advice", () => {
    const d = domain({
      status: "pending_dns",
      dkim: { tokens: ["t1", "t2", "t3"], signingHostedZone: "dkim.example.net" },
      recordStates: [
        { purpose: "dkim", name: "t1._domainkey.example.test", state: "present" },
        { purpose: "dkim", name: "t2._domainkey.example.test", state: "proxied" },
        { purpose: "mail_from_mx", name: "bounce.example.test", state: "mismatch" },
        { purpose: "dmarc", name: "_dmarc.example.test", state: "missing" },
      ],
    });
    const records = shownRecords(d, "eu-west-1");
    expect(records.map((r) => [r.purpose, r.type, r.host, r.state])).toEqual([
      ["dkim", "CNAME", "t1._domainkey", "present"],
      ["dkim", "CNAME", "t2._domainkey", "proxied"],
      ["dkim", "CNAME", "t3._domainkey", "unchecked"],
      ["mail_from_mx", "MX", "bounce", "mismatch"],
      ["mail_from_spf", "TXT", "bounce", "unchecked"],
      ["dmarc", "TXT", "_dmarc", "missing"],
    ]);
    expect(records[0]!.advice).toBeNull();
    expect(records[1]!.advice).toContain("Set this record to DNS only");
    const mx = records[3]!;
    expect(mx).toMatchObject({ priority: 10, value: expect.stringContaining("eu-west-1") });
    expect(mx.value).not.toMatch(/^10 /);
    expect(records[5]).toMatchObject({
      required: false,
      advice: expect.stringContaining("Recommended"),
    });
  });

  it("shows none for an operator's domain, an expired or failed one, or one without its Region", () => {
    expect(shownRecords(domain({ managedBy: "operator", ownershipToken: null }), null)).toEqual([]);
    for (const status of ["expired", "failed", "removing"] as const) {
      expect(shownRecords(domain({ status }), "eu-west-1")).toEqual([]);
    }
    expect(
      shownRecords(
        domain({ status: "verified", dkim: { tokens: ["a", "b", "c"], signingHostedZone: "z" } }),
        null,
      ),
    ).toEqual([]);
  });
});

// ADR 0077: a failed domain shows why in provider-neutral words. A provider's code, such as a
// refusal of the installation's credentials, stays in the operator's alert.
describe("a failed domain's failureReason", () => {
  it("shows domain_in_use and revoked as they are, and every other stored reason as setup_failed", () => {
    for (const [stored, shown] of [
      ["domain_in_use", "domain_in_use"],
      ["revoked", "revoked"],
      ["provider_auth", "setup_failed"],
      ["provider_tenant_missing", "setup_failed"],
      ["tenant_name_invalid", "setup_failed"],
      ["identity_gone", "setup_failed"],
    ]) {
      const failed = domain({ status: "failed", failureReason: stored });
      expect(toSendingDomainView(failed).failureReason).toBe(shown);
      expect(toSendingDomainDetailView(failed, "us-east-1").failureReason).toBe(shown);
    }
    expect(toSendingDomainView(domain()).failureReason).toBeNull();
  });
});
