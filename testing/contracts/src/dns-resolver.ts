// SPDX-License-Identifier: AGPL-3.0-only
import {
  dnsNameKey,
  type DnsLookup,
  type DnsRecordType,
  type DnsResolver,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";

// The DnsResolver contract (ADR 0039), run against the in-memory resolver and the DoH adapter
// over recorded answers: one query per lookup; TXT values with a record's strings joined and
// only the TXT records of the answer, not a CNAME it followed, marked when reached through one;
// MX values as exchange names, without the preference; A values as addresses; NXDOMAIN and NODATA as `none`; a
// resolver failure as `unavailable`, never a throw.

/** One lookup and what the resolver must answer for it. */
export interface ContractDnsScenario {
  name: string;
  type: DnsRecordType;
  answer: DnsLookup;
}

const SPLIT_KEY = `${"A".repeat(237)}${"B".repeat(142)}`;

/** The lookups each adapter's harness arranges, keyed by what they show. */
export const CONTRACT_DNS_SCENARIOS = {
  /** Several TXT records at one name. */
  txt_records: {
    name: "_customer-lite.example.test",
    type: "TXT",
    answer: {
      outcome: "found",
      values: [
        "customer-lite-domain-verification=tok_other",
        "customer-lite-domain-verification=tok_mine",
      ],
      throughCname: false,
    },
  },
  /** One TXT record longer than 255 octets, published as two strings. */
  txt_split: {
    name: "s1._domainkey.example.test",
    type: "TXT",
    answer: {
      outcome: "found",
      values: [`v=DKIM1; k=rsa; p=${SPLIT_KEY}`],
      throughCname: false,
    },
  },
  /** A TXT lookup of a name that is a CNAME: the target's TXT records, marked as reached through it. */
  txt_via_cname: {
    name: "www.example.test",
    type: "TXT",
    answer: {
      outcome: "found",
      values: ["v=spf1 -all", "site-verification=abc"],
      throughCname: true,
    },
  },
  /** A DKIM CNAME. */
  cname: {
    name: "t1._domainkey.example.test",
    type: "CNAME",
    answer: { outcome: "found", values: ["t1.dkim.provider.test."], throughCname: false },
  },
  /** A custom MAIL FROM's MX, its exchange without the preference. */
  mx: {
    name: "mail.example.test",
    type: "MX",
    answer: {
      outcome: "found",
      values: ["feedback-smtp.us-east-1.amazonses.com."],
      throughCname: false,
    },
  },
  /**
   * The addresses of a name a DNS host proxies (Cloudflare's orange cloud), which answers them
   * in place of the record the user published.
   */
  a: {
    name: "t2._domainkey.example.test",
    type: "A",
    answer: { outcome: "found", values: ["192.0.2.10", "192.0.2.11"], throughCname: false },
  },
  /** A name that exists without a record of the type. */
  nodata: { name: "example.test", type: "CNAME", answer: { outcome: "none" } },
  /** A name that does not exist. */
  nxdomain: { name: "_dmarc.missing.test", type: "TXT", answer: { outcome: "none" } },
  /** The resolver could not answer (SERVFAIL). */
  servfail: { name: "_dmarc.broken.test", type: "TXT", answer: { outcome: "unavailable" } },
} as const satisfies Record<string, ContractDnsScenario>;

export type ContractDnsScenarioName = keyof typeof CONTRACT_DNS_SCENARIOS;

export interface DnsResolverUnderTest {
  resolver: DnsResolver;
  /** Queries that reached the resolver beneath the adapter so far. */
  queries(): number;
}

/** Builds the resolver so that the lookup of `scenario` meets its recorded answer. */
export type DnsResolverHarness = (scenario: ContractDnsScenarioName) => DnsResolverUnderTest;

/** CNAME and MX targets compare as names; TXT values exactly. */
function comparable(type: DnsRecordType, lookup: DnsLookup): DnsLookup {
  if (lookup.outcome !== "found" || type === "TXT") return lookup;
  return { ...lookup, values: lookup.values.map(dnsNameKey) };
}

export function describeDnsResolver(runtime: string, harness: DnsResolverHarness): void {
  describe(`DnsResolver contract on ${runtime}`, () => {
    for (const [scenario, { name, type, answer }] of Object.entries(CONTRACT_DNS_SCENARIOS)) {
      it(`answers ${scenario} as ${answer.outcome} after exactly one query`, async () => {
        const t = harness(scenario as ContractDnsScenarioName);
        const lookup = await t.resolver.lookup(name, type);
        expect(comparable(type, lookup)).toEqual(comparable(type, answer));
        expect(t.queries()).toBe(1);
      });
    }
  });
}
