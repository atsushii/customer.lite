// SPDX-License-Identifier: AGPL-3.0-only
import type {
  DnsRecordState,
  ExpectedDnsRecord,
  ObservedDnsRecord,
  ProvisionedDomain,
  RecordedDnsState,
} from "../../ports";
import { dkimRecords, dmarcRecord, mailFromRecords } from "../dns-records";
import { mailFromLabelOf } from "./schedule";

/** What the domain row keeps of a check: each record's purpose, name, and state. */
export function recordedStates(observed: readonly ObservedDnsRecord[]): RecordedDnsState[] {
  return observed.map(({ purpose, name, state }) => ({ purpose, name, state }));
}

/**
 * The records of an identity the provider set up (ADR 0039): the three DKIM CNAMEs and the MAIL
 * FROM's MX and SPF, all required, and DMARC, recommended. Null before the DKIM is recorded.
 */
export function identityRecords(
  domain: ProvisionedDomain,
  region: string,
): ExpectedDnsRecord[] | null {
  if (domain.dkim === null || domain.mailFromDomain === null) return null;
  return [
    ...dkimRecords(domain.domain, domain.dkim.tokens, domain.dkim.signingHostedZone),
    ...mailFromRecords(
      domain.domain,
      mailFromLabelOf(domain.domain, domain.mailFromDomain),
      region,
    ),
    dmarcRecord(domain.domain),
  ];
}

const BAD: readonly DnsRecordState[] = ["missing", "mismatch", "proxied"];

/** Whether every required record (all but DMARC) was seen as published. */
export function requiredPresent(observed: readonly ObservedDnsRecord[]): boolean {
  return observed.every((r) => r.purpose === "dmarc" || r.state === "present");
}

/** Whether our check saw a required record of `purposes` missing, mismatched, or proxied. */
export function requiredBad(
  observed: readonly ObservedDnsRecord[],
  purposes: readonly ExpectedDnsRecord["purpose"][] = ["dkim", "mail_from_mx", "mail_from_spf"],
): boolean {
  return observed.some((r) => purposes.includes(r.purpose) && BAD.includes(r.state));
}

/** Whether every record of `purposes` was seen as published. */
export function allPresent(
  observed: readonly ObservedDnsRecord[],
  purposes: readonly ExpectedDnsRecord["purpose"][],
): boolean {
  return observed.filter((r) => purposes.includes(r.purpose)).every((r) => r.state === "present");
}
