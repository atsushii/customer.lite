// SPDX-License-Identifier: AGPL-3.0-only
import { createFakeSendingDomainsClient } from "../src/sending-domains/fake-sending-domains-client";
import type {
  DnsRecord,
  SendingDomainVerifyAnswer,
  SendingDomainDetail,
} from "../src/sending-domains/sending-domains-client";
import type { Role } from "../src/workspaces/workspaces-client";
import { stubWorkspaces, TEST_WORKSPACE } from "./render";

export const LIST = "/settings/sending-domains";
export const pageOf = (id: string) => `${LIST}/${id}`;
const HOUR = 3_600_000;

/** A record as the API shows it, unchecked unless `state` says otherwise. */
export function record(
  purpose: DnsRecord["purpose"],
  type: DnsRecord["type"],
  host: string,
  value: string,
  overrides: Partial<DnsRecord> = {},
  domain = "example.com",
): DnsRecord {
  return {
    purpose,
    type,
    name: host === "@" ? domain : `${host}.${domain}`,
    host,
    value,
    priority: type === "MX" ? 10 : null,
    required: purpose !== "dmarc",
    state: "unchecked",
    advice: "Not checked yet: publish this record; it is checked again shortly.",
    ...overrides,
  };
}

export const OWNERSHIP = record(
  "ownership",
  "TXT",
  "_customer-lite",
  "customer-lite-verification=dv_abc123",
);

/** The records of a domain the provider set up: three DKIM, the bounce MX and SPF, and DMARC. */
export function identityRecords(state: DnsRecord["state"] = "unchecked"): DnsRecord[] {
  const advice = state === "present" ? null : `advice for ${state}`;
  return [
    record("dkim", "CNAME", "k1._domainkey", "k1.dkim.example.test", { state, advice }),
    record("dkim", "CNAME", "k2._domainkey", "k2.dkim.example.test", { state, advice }),
    record("dkim", "CNAME", "k3._domainkey", "k3.dkim.example.test", { state, advice }),
    record("mail_from_mx", "MX", "bounce", "feedback-smtp.example.test", {
      state,
      advice,
    }),
    record("mail_from_spf", "TXT", "bounce", "v=spf1 include:example.test ~all", {
      state,
      advice,
    }),
    record("dmarc", "TXT", "_dmarc", "v=DMARC1; p=none;", { state, advice }),
  ];
}

/** A domain of the workspace waiting for its ownership record, unless `overrides` say otherwise. */
export function domain(overrides: Partial<SendingDomainDetail> = {}): SendingDomainDetail {
  return {
    id: "sdm_1",
    domain: "example.com",
    status: "pending_ownership",
    managedBy: "runtime",
    mailFromDomain: "bounce.example.com",
    waitingReason: null,
    failureReason: null,
    removalReason: null,
    expiresAt: Date.now() + 72 * HOUR,
    verifiedAt: null,
    lastCheckedAt: null,
    dnsWarningSince: null,
    records: [OWNERSHIP],
    ...overrides,
  };
}

/** The workspace actions where TEST_WORKSPACE is the user's, with `role`. */
export function workspaceAs(role: Role = "admin") {
  return stubWorkspaces({
    listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
  });
}

/** The fake sending domain actions, with TEST_WORKSPACE's `domains`, for a user with `role`. */
export function fakeDomains(
  domains: SendingDomainDetail[],
  { role = "admin", inUse = [] }: { role?: Role; inUse?: string[] } = {},
) {
  return createFakeSendingDomainsClient({
    roleOf: async (id) => (id === TEST_WORKSPACE.id ? role : null),
    domains: { [TEST_WORKSPACE.id]: domains },
    inUse,
  });
}

/** `sendingDomains.verify`'s answer when it queued a check: the domain as it was. */
export function queued(d: SendingDomainDetail): SendingDomainVerifyAnswer {
  return { ...d, check: { outcome: "queued", nextAllowedAt: null } };
}
