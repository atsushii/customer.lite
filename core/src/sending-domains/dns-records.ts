// SPDX-License-Identifier: AGPL-3.0-only
import type {
  DnsLookup,
  DnsRecordCheck,
  DnsRecordState,
  DnsResolver,
  ExpectedDnsRecord,
  ObservedDnsRecord,
} from "../ports";

// The DNS records a sending domain needs, and what our DNS check sees of each (ADR 0039,
// "Records shown to the user"). Names are built from a domain in the normal form of
// `normalizeSendingDomain`.

const OWNERSHIP_VALUE_PREFIX = "customer-lite-domain-verification=";

/** The TXT that proves this workspace controls the domain's DNS: its own token (ADR 0039). */
export function ownershipRecord(domain: string, ownershipToken: string): ExpectedDnsRecord {
  return {
    purpose: "ownership",
    type: "TXT",
    name: `_customer-lite.${domain}`,
    value: `${OWNERSHIP_VALUE_PREFIX}${ownershipToken}`,
  };
}

/**
 * The Easy DKIM CNAMEs, one per token, each to `<token>.<signingHostedZone>`. The hosted zone
 * comes from the provider, which sets it per Region and identity; it is never written in code.
 */
export function dkimRecords(
  domain: string,
  dkimTokens: readonly string[],
  signingHostedZone: string,
): ExpectedDnsRecord[] {
  return dkimTokens.map((token) => ({
    purpose: "dkim",
    type: "CNAME",
    name: `${token}._domainkey.${domain}`,
    value: `${token}.${signingHostedZone}`,
  }));
}

const DNS_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;
const AWS_REGION = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
const MAIL_FROM_MX_PREFERENCE = 10;
const MAIL_FROM_SPF = "v=spf1 include:amazonses.com ~all";

/**
 * The custom MAIL FROM records at `<label>.<domain>`: an MX to the Region's feedback endpoint,
 * which receives bounces and complaints, and the SPF TXT that lets the provider send for it, so
 * that SPF aligns for DMARC as DKIM does (ADR 0039, "Custom MAIL FROM: required"). The caller
 * passes the label recorded on the domain row (`MAIL_FROM_LABEL` at `add`, default `bounce`) and
 * the workspace's Region. A label that is not one DNS label, or a Region that is not a Region
 * name, throws a RangeError, since it would build a name or endpoint elsewhere.
 */
export function mailFromRecords(
  domain: string,
  label: string,
  region: string,
): ExpectedDnsRecord[] {
  if (!DNS_LABEL.test(label)) throw new RangeError("The MAIL FROM label must be one DNS label");
  if (!AWS_REGION.test(region)) throw new RangeError("The region must be a Region name");
  const name = `${label.toLowerCase()}.${domain}`;
  return [
    {
      purpose: "mail_from_mx",
      type: "MX",
      name,
      value: `${MAIL_FROM_MX_PREFERENCE} feedback-smtp.${region}.amazonses.com`,
    },
    { purpose: "mail_from_spf", type: "TXT", name, value: MAIL_FROM_SPF },
  ];
}

/** The DMARC record recommended when the domain has none; any existing one is kept as it is. */
export function dmarcRecord(domain: string): ExpectedDnsRecord {
  return { purpose: "dmarc", type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;" };
}

/** A DNS name compared as DNS compares it: in any case, the trailing root dot optional. */
export function dnsNameKey(name: string): string {
  const lower = name.toLowerCase();
  return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

/**
 * RFC 7489, sections 6.4 and 6.6.3: a DMARC record begins with `v=DMARC1`, the tag name in any
 * case and `DMARC1` exactly; receivers ignore any other TXT at `_dmarc`.
 */
const DMARC_RECORD = /^[vV]\s*=\s*DMARC1\s*(?:;|$)/;

/** RFC 7208, section 4.5: an SPF record is `v=spf1` alone or followed by a space, in any case. */
const SPF_RECORD = /^v=spf1(?: |$)/i;
/** The mechanism that lets the provider send for the MAIL FROM domain, with or without `+`. */
const SPF_PROVIDER_INCLUDE = /^\+?include:amazonses\.com$/i;
/** RFC 7208, section 5.1: mechanisms after `all` are never tested. */
const SPF_ALL = /^[+\-~?]?all$/i;

/**
 * The state of `record` given its lookup. The ownership TXT must be this workspace's exact value
 * among any others at the name, in a TXT owned by the name itself and not reached through a
 * CNAME; a DKIM CNAME must point to its target; every MAIL FROM MX must be the feedback endpoint,
 * or bounces go elsewhere; the MAIL FROM SPF must be one SPF record that includes the provider,
 * as two are a permanent error (RFC 7208); DMARC is present for any
 * one DMARC record, whatever its policy, and a mismatch for more than one, which receivers treat
 * as none.
 */
export function dnsRecordState(record: ExpectedDnsRecord, lookup: DnsLookup): DnsRecordState {
  if (lookup.outcome === "unavailable") return "unchecked";
  // A `found` with no values is no record, whatever the resolver called it.
  if (lookup.outcome === "none" || lookup.values.length === 0) return "missing";
  switch (record.purpose) {
    case "ownership":
      // Only a TXT owned by the name itself proves control: through a CNAME (a wildcard one
      // included) it is whoever controls the target's record (ADR 0039).
      if (lookup.throughCname) return "mismatch";
      return lookup.values.includes(record.value) ? "present" : "mismatch";
    case "dkim": {
      const target = dnsNameKey(record.value);
      return lookup.values.some((v) => dnsNameKey(v) === target) ? "present" : "mismatch";
    }
    case "mail_from_mx": {
      const exchange = dnsNameKey(record.value.slice(record.value.indexOf(" ") + 1));
      return lookup.values.every((v) => dnsNameKey(v) === exchange) ? "present" : "mismatch";
    }
    case "mail_from_spf": {
      const spf = lookup.values.filter((v) => SPF_RECORD.test(v));
      if (spf.length === 0) return "missing";
      if (spf.length > 1) return "mismatch";
      const terms = spf[0]!.split(" ").filter((t) => t !== "");
      const all = terms.findIndex((t) => SPF_ALL.test(t));
      const tested = all === -1 ? terms : terms.slice(0, all);
      return tested.some((t) => SPF_PROVIDER_INCLUDE.test(t)) ? "present" : "mismatch";
    }
    case "dmarc": {
      const records = lookup.values.filter((v) => DMARC_RECORD.test(v)).length;
      return records === 0 ? "missing" : records === 1 ? "present" : "mismatch";
    }
  }
}

/** How many lookups one DNS check runs at once, under the Workers limit on open connections. */
export const DNS_LOOKUP_CONCURRENCY = 4;

/** What the user is told to do with a record their DNS host proxies (ADR 0039's amendment of 2026-11-29). */
export const PROXIED_RECORD_ADVICE = "Set this record to DNS only";

/**
 * The records whose names a DNS host can proxy, where an address answer means just that: the DKIM
 * CNAMEs. A host proxies only address and CNAME records, so a TXT or MX name that answers addresses
 * has a wildcard or host record there, and the advice is to publish the record.
 */
const PROXYABLE = new Set<ExpectedDnsRecord["purpose"]>(["dkim"]);

async function lookupOrUnavailable(
  resolver: DnsResolver,
  name: string,
  type: ExpectedDnsRecord["type"],
): Promise<DnsLookup> {
  try {
    return await resolver.lookup(name, type);
  } catch {
    // The port never throws; one that does has given no answer.
    return { outcome: "unavailable" };
  }
}

/**
 * The DNS check over `resolver`: one lookup per record, and for a missing record whose name a DNS
 * host can proxy, one lookup of its addresses, which make it `proxied`; at most
 * DNS_LOOKUP_CONCURRENCY at once, the records answered in order.
 */
export function checkDnsRecordsWith(resolver: DnsResolver): DnsRecordCheck {
  return async (expected) => {
    const observed = new Array<ObservedDnsRecord>(expected.length);
    let next = 0;
    const observeNext = async (): Promise<void> => {
      while (next < expected.length) {
        const index = next;
        next += 1;
        const record = expected[index]!;
        let state = dnsRecordState(
          record,
          await lookupOrUnavailable(resolver, record.name, record.type),
        );
        if (state === "missing" && PROXYABLE.has(record.purpose)) {
          const addresses = await lookupOrUnavailable(resolver, record.name, "A");
          if (addresses.outcome === "found" && addresses.values.length > 0) state = "proxied";
        }
        observed[index] = { ...record, state };
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(DNS_LOOKUP_CONCURRENCY, expected.length) }, observeNext),
    );
    return observed;
  };
}
