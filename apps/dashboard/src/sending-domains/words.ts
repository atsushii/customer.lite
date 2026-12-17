// SPDX-License-Identifier: AGPL-3.0-only
import type { StatusTone } from "../ui/Status";
import type {
  DnsRecord,
  SendingDomain,
  SendingDomainDetail,
  SendingDomainStatus,
} from "./sending-domains-client";

// How the dashboard says a sending domain's state (DESIGN.md, Sending domains): plain words beside
// the API's own word, so a person and their AI assistant read the same thing. A record's state is
// the API's word itself, which the docs list.

const STATUS_WORDS: Record<SendingDomainStatus, string> = {
  pending_ownership: "Waiting for the ownership record",
  provisioning: "Setting up",
  pending_dns: "Waiting for DNS records",
  verified: "Verified",
  removing: "Being removed",
  expired: "Expired",
  failed: "Failed",
};

const WAITING_WORDS: Record<NonNullable<SendingDomain["waitingReason"]>, string> = {
  no_plan: "TXT record found, waiting for a plan",
  sending_held: "TXT record found, waiting for the operator",
  domain_limit: "TXT record found, waiting for the domain limit",
};

/** A domain's status in words: a found TXT record that waits on something says what it waits on. */
export function statusWords(domain: Pick<SendingDomain, "status" | "waitingReason">): string {
  if (domain.status === "pending_ownership" && domain.waitingReason !== null) {
    return WAITING_WORDS[domain.waitingReason];
  }
  return STATUS_WORDS[domain.status];
}

/** Green for verified alone, which is what mail may be sent from; a ring while it waits. */
export function statusTone(status: SendingDomainStatus): StatusTone {
  switch (status) {
    case "verified":
      return "success";
    case "failed":
      return "danger";
    case "removing":
    case "expired":
      return "filled";
    default:
      return "hollow";
  }
}

const RECORD_STATE_WORDS: Record<DnsRecord["state"], string> = {
  present: "Present",
  missing: "Missing",
  mismatch: "Mismatch",
  proxied: "Proxied",
  unchecked: "Unchecked",
};

export function recordStateWords(state: DnsRecord["state"]): string {
  return RECORD_STATE_WORDS[state];
}

export function recordStateTone(state: DnsRecord["state"]): StatusTone {
  if (state === "present") return "filled";
  return state === "unchecked" ? "hollow" : "danger";
}

/** The groups of records the page shows, each a step of the setup, in the order they are done. */
export const RECORD_GROUPS = [
  { key: "ownership", title: "Ownership", purposes: ["ownership"] },
  { key: "dkim", title: "DKIM", purposes: ["dkim"] },
  {
    key: "mail_from",
    title: "Bounce domain (MAIL FROM)",
    purposes: ["mail_from_mx", "mail_from_spf"],
  },
  { key: "dmarc", title: "DMARC (recommended)", purposes: ["dmarc"] },
] as const satisfies readonly {
  key: string;
  title: string;
  purposes: readonly DnsRecord["purpose"][];
}[];

export type RecordGroup = (typeof RECORD_GROUPS)[number];

export function recordsOf(domain: SendingDomainDetail, group: RecordGroup): DnsRecord[] {
  return domain.records.filter((r) => (group.purposes as readonly string[]).includes(r.purpose));
}

/** A step of the setup in words, with its mark. */
export interface StepState {
  words: string;
  tone: StatusTone;
}

/** Where the ownership step is: waiting for the TXT record, or proven once the domain is claimed. */
export function ownershipStep(domain: SendingDomain): StepState | null {
  switch (domain.status) {
    case "pending_ownership":
      return domain.waitingReason === null
        ? { words: "Waiting for the TXT record", tone: "hollow" }
        : { words: "TXT record found", tone: "filled" };
    case "provisioning":
    case "pending_dns":
    case "verified":
      return { words: "Proven", tone: "filled" };
    default:
      return null;
  }
}

/**
 * Where a step of required records (DKIM, the bounce domain) is: not yet asked for, waiting for
 * them, published and waiting for the provider, or verified, perhaps with one missing since.
 */
export function recordsStep(domain: SendingDomainDetail, group: RecordGroup): StepState | null {
  const records = recordsOf(domain, group);
  const allPresent = records.every((r) => r.state === "present");
  switch (domain.status) {
    case "pending_ownership":
      return { words: "After ownership is proven", tone: "hollow" };
    case "provisioning":
      return { words: "Records follow within minutes", tone: "hollow" };
    case "pending_dns":
      return records.length > 0 && allPresent
        ? { words: "Published, waiting for the provider", tone: "filled" }
        : { words: "Waiting for these records", tone: "hollow" };
    case "verified":
      // The API's daily check warns (dnsWarningSince) on a record missing, changed or proxied;
      // a record it could not check is no warning.
      return domain.dnsWarningSince !== null &&
        records.some((r) => r.state !== "present" && r.state !== "unchecked")
        ? { words: "Verified, a record needs attention", tone: "danger" }
        : { words: "Verified", tone: "success" };
    default:
      return null;
  }
}

const REMOVAL_WORDS: Record<NonNullable<SendingDomain["removalReason"]>, string> = {
  removed: "removed by an admin",
  expired: "it expired",
  failed: "it failed",
  revoked: "revoked by the email provider",
};

/** Whether the daily check warns on this domain: a verified one with a record to fix since (dnsWarningSince). */
export function hasDnsWarning<T extends Pick<SendingDomain, "status" | "dnsWarningSince">>(
  domain: T,
): domain is T & { dnsWarningSince: number } {
  return domain.status === "verified" && domain.dnsWarningSince !== null;
}

/** Whether a check can be asked for: a domain of the workspace's own, still being set up or verified. */
export function isCheckable(domain: SendingDomain): boolean {
  return (
    domain.managedBy === "runtime" &&
    (domain.status === "pending_ownership" ||
      domain.status === "provisioning" ||
      domain.status === "pending_dns" ||
      domain.status === "verified")
  );
}

/** The group of records with this key. */
export function recordGroup(key: RecordGroup["key"]): RecordGroup {
  return RECORD_GROUPS.find((group) => group.key === key)!;
}

export function removalWords(reason: SendingDomain["removalReason"]): string | null {
  return reason === null ? null : REMOVAL_WORDS[reason];
}

// domain_in_use has its own sentence, which names who settles it.
const FAILURE_WORDS: Record<
  Exclude<NonNullable<SendingDomain["failureReason"]>, "domain_in_use">,
  string
> = {
  revoked: "revoked by the email provider",
  setup_failed: "its setup for sending did not complete",
};

/** Why a domain failed, in words; a reason this build does not know as the API gives it. */
export function failureWords(reason: SendingDomain["failureReason"]): string {
  if (reason === null) return "no reason recorded";
  return Object.hasOwn(FAILURE_WORDS, reason)
    ? FAILURE_WORDS[reason as keyof typeof FAILURE_WORDS]
    : reason;
}
