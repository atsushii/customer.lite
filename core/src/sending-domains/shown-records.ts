// SPDX-License-Identifier: AGPL-3.0-only
import type {
  DnsRecordPurpose,
  DnsRecordState,
  DnsRecordType,
  ExpectedDnsRecord,
  ProvisionedDomain,
} from "../ports";
import { ownershipRecord, PROXIED_RECORD_ADVICE } from "./dns-records";
import { identityRecords } from "./provisioning/dns-check";

// The DNS records `sendingDomains.get` shows (ADR 0039, "Records shown to the user", and its
// amendment of 2026-11-29 on the actions): each as a DNS host asks for it, by its full name and by its host
// relative to the domain, with what our last check saw and what to do about it.

/** A record as the API and dashboard show it. */
export interface ShownDnsRecord {
  purpose: DnsRecordPurpose;
  type: Exclude<DnsRecordType, "A">;
  /** The full name, without the root's trailing dot. */
  name: string;
  /** The name relative to the domain (`_customer-lite`, `abc._domainkey`, `bounce`), `@` for the domain itself. */
  host: string;
  /** What to publish: TXT text without quotes, a CNAME's target, or an MX's mail server. */
  value: string;
  /** An MX record's priority; null for any other type. */
  priority: number | null;
  /** False only for DMARC, which is recommended and never gates verification. */
  required: boolean;
  state: DnsRecordState;
  /** What to do about the record in its state; null once it is seen as published. */
  advice: string | null;
}

/**
 * The records to publish for `domain` now: the ownership TXT while `pending_ownership`; the DKIM
 * CNAMEs, the MAIL FROM's MX and SPF, and DMARC once the provider set up the identity, while the
 * domain holds its claim; none for a domain the runner does not manage (an operator row) or one
 * that holds nothing (`expired`, `failed`), whose records are shown again once it is added again.
 */
export function shownRecords(domain: ProvisionedDomain, region: string | null): ShownDnsRecord[] {
  if (domain.managedBy !== "runtime") return [];
  let expected: ExpectedDnsRecord[];
  if (domain.status === "pending_ownership" && domain.ownershipToken !== null) {
    expected = [ownershipRecord(domain.domain, domain.ownershipToken)];
  } else if (
    (domain.status === "provisioning" ||
      domain.status === "pending_dns" ||
      domain.status === "verified") &&
    region !== null
  ) {
    expected = identityRecords(domain, region) ?? [];
  } else {
    expected = [];
  }
  return expected.map((record) => {
    const seen = domain.recordStates.find(
      (r) => r.purpose === record.purpose && r.name === record.name,
    );
    return shown(domain.domain, record, seen?.state ?? "unchecked");
  });
}

function shown(domain: string, record: ExpectedDnsRecord, state: DnsRecordState): ShownDnsRecord {
  const mx = record.type === "MX";
  const space = record.value.indexOf(" ");
  return {
    purpose: record.purpose,
    // The records shown are never address records; `A` is only looked up.
    type: record.type as ShownDnsRecord["type"],
    name: record.name,
    host: relativeHost(record.name, domain),
    value: mx ? record.value.slice(space + 1) : record.value,
    priority: mx ? Number(record.value.slice(0, space)) : null,
    required: record.purpose !== "dmarc",
    state,
    advice: adviceFor(record.purpose, state),
  };
}

/** `name` relative to `domain`, as DNS hosts ask for it; `@` for the domain itself. */
export function relativeHost(name: string, domain: string): string {
  if (name === domain) return "@";
  return name.endsWith(`.${domain}`) ? name.slice(0, -domain.length - 1) : name;
}

function adviceFor(purpose: DnsRecordPurpose, state: DnsRecordState): string | null {
  switch (state) {
    case "present":
      return null;
    case "unchecked":
      return "Not checked yet: publish this record; it is checked again shortly.";
    case "proxied":
      return `${PROXIED_RECORD_ADVICE} (grey cloud on Cloudflare): while it is proxied, the record is hidden and never verifies.`;
    case "missing":
      return purpose === "dmarc"
        ? "Recommended, not required: publish this record if the domain has no DMARC record."
        : "Publish this record. If you did, check that the host did not add the domain twice (bounce.example.com.example.com: enter the host part only), and allow a few minutes for DNS to update.";
    case "mismatch":
      switch (purpose) {
        case "ownership":
          return "A different TXT record is published here, or it is reached through a CNAME: publish this exact value as a TXT record at this name.";
        case "mail_from_mx":
          return "Another mail server is published here: keep only this MX record at this name.";
        case "mail_from_spf":
          return "Keep exactly one SPF record at this name, and include amazonses.com in it as shown.";
        case "dmarc":
          return "More than one DMARC record is published here: keep only one.";
        case "dkim":
          return "This name points elsewhere: change the CNAME to this target.";
      }
  }
}
