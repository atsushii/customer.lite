// SPDX-License-Identifier: AGPL-3.0-only
import type { ErrorCode } from "@customer-lite/api-client";
import type { Refusal } from "../project/project-client";
import type { Role } from "../workspaces/workspaces-client";
import type {
  DnsRecord,
  SendingDomain,
  SendingDomainDetail,
  SendingDomainsClient,
} from "./sending-domains-client";

/**
 * A refusal of the fake, with the code and the error envelope the API would answer, so the pages
 * read it by shape as they read the API client's.
 */
export class SendingDomainsError extends Error {
  readonly code: ErrorCode;
  readonly body: { error: Refusal };

  constructor(code: ErrorCode, message: string = code, issues?: Refusal["issues"]) {
    super(message);
    this.name = "SendingDomainsError";
    this.code = code;
    this.body = { error: { code, message, ...(issues === undefined ? {} : { issues }) } };
  }
}

/** Where the fake keeps each workspace's domains between reloads. */
export const FAKE_SENDING_DOMAINS_STORAGE_KEY = "customer-lite.fake-sending-domains";

type Stored = Record<string, SendingDomainDetail[]>;

function load(): Stored {
  try {
    return JSON.parse(sessionStorage.getItem(FAKE_SENDING_DOMAINS_STORAGE_KEY) ?? "{}") as Stored;
  } catch {
    return {};
  }
}

function store(domains: Stored): void {
  try {
    sessionStorage.setItem(FAKE_SENDING_DOMAINS_STORAGE_KEY, JSON.stringify(domains));
  } catch {
    // Storage is off: the domains last until the page is reloaded.
  }
}

const HOUR = 3_600_000;
const VERIFY_INTERVAL_MS = 60_000;

/** The domain of what was typed, read as the API reads it: an address or a URL gives its domain. */
function domainOfInput(input: string): string | null {
  let text = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      text = new URL(text).hostname;
    } catch {
      return null;
    }
  }
  text = text
    .slice(text.lastIndexOf("@") + 1)
    .replace(/\.$/, "")
    .toLowerCase();
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(text)
    ? text
    : null;
}

function record(
  domain: string,
  purpose: DnsRecord["purpose"],
  type: DnsRecord["type"],
  name: string,
  value: string,
  priority: number | null = null,
): DnsRecord {
  return {
    purpose,
    type,
    name,
    host: name === domain ? "@" : name.slice(0, -domain.length - 1),
    value,
    priority,
    required: purpose !== "dmarc",
    state: "unchecked",
    advice: "Not checked yet: publish this record; it is checked again shortly.",
  };
}

/** The records once the provider set the domain up: example values, not a provider's. */
function identityRecords(domain: SendingDomainDetail): DnsRecord[] {
  const d = domain.domain;
  const bounce = domain.mailFromDomain ?? `bounce.${d}`;
  const token = (n: number) => `${domain.id.slice(-6)}k${n}`;
  return [
    ...[1, 2, 3].map((n) =>
      record(d, "dkim", "CNAME", `${token(n)}._domainkey.${d}`, `${token(n)}.dkim.example.test`),
    ),
    record(d, "mail_from_mx", "MX", bounce, "feedback-smtp.example.test", 10),
    record(d, "mail_from_spf", "TXT", bounce, "v=spf1 include:example.test ~all"),
    record(d, "dmarc", "TXT", `_dmarc.${d}`, "v=DMARC1; p=none;"),
  ];
}

const seen = (r: DnsRecord): DnsRecord => ({ ...r, state: "present", advice: null });

function summary({ records: _records, ...domain }: SendingDomainDetail): SendingDomain {
  return domain;
}

/**
 * The `sendingDomains.*` actions with no server, for `vite` development and tests. They answer as
 * the API does (ADR 0039) for the workspaces `roleOf` names: any member reads, an admin writes.
 * A check moves a domain one step on, as if its records had been published: ownership proven
 * and set up, then verified. `inUse` names the domains still used to send, which remove refuses.
 */
export function createFakeSendingDomainsClient({
  roleOf,
  domains: seeded,
  inUse = [],
  now = () => Date.now(),
}: {
  roleOf: (workspaceId: string) => Promise<Role | null>;
  domains?: Stored;
  inUse?: readonly string[];
  now?: () => number;
}): SendingDomainsClient {
  const domains: Stored = seeded ?? load();
  const save = () => {
    if (seeded === undefined) store(domains);
  };
  let nextId = 1;

  async function of(workspaceId: string, write: boolean): Promise<SendingDomainDetail[]> {
    const role = await roleOf(workspaceId);
    if (role === null) throw new SendingDomainsError("not_found", "workspace not found");
    if (write && role !== "admin") {
      throw new SendingDomainsError("forbidden", "this action needs the admin role");
    }
    return (domains[workspaceId] ??= []);
  }

  function find(list: SendingDomainDetail[], id: string): SendingDomainDetail {
    const found = list.find((d) => d.id === id);
    if (found === undefined) throw new SendingDomainsError("not_found", "sending domain not found");
    return found;
  }

  function replace(list: SendingDomainDetail[], domain: SendingDomainDetail) {
    list.splice(
      list.findIndex((d) => d.id === domain.id),
      1,
      domain,
    );
    save();
  }

  return {
    async listSendingDomains(workspaceId) {
      return [...(await of(workspaceId, false))]
        .sort((a, b) => a.domain.localeCompare(b.domain))
        .map(summary);
    },
    async getSendingDomain(workspaceId, domainId) {
      return find(await of(workspaceId, false), domainId);
    },
    async addSendingDomain(workspaceId, input) {
      const list = await of(workspaceId, true);
      const name = domainOfInput(input);
      if (name === null) {
        throw new SendingDomainsError("validation_error", "invalid input", [
          {
            path: "domain",
            message:
              "must be a domain name such as example.com (an address or a URL is accepted and reduced to its domain)",
          },
        ]);
      }
      const existing = list.find((d) => d.domain === name);
      if (existing?.status === "removing") {
        throw new SendingDomainsError(
          "conflict",
          "this domain is being removed from the workspace: add it again once sendingDomains.list no longer shows it",
        );
      }
      if (existing !== undefined && existing.status !== "expired" && existing.status !== "failed") {
        return existing;
      }
      const at = now();
      const added: SendingDomainDetail = {
        id: `sdm_fake${at.toString(36)}${nextId++}`,
        domain: name,
        status: "pending_ownership",
        managedBy: "runtime",
        mailFromDomain: `bounce.${name}`,
        waitingReason: null,
        failureReason: null,
        removalReason: null,
        expiresAt: at + 72 * HOUR,
        verifiedAt: null,
        lastCheckedAt: null,
        dnsWarningSince: null,
        records: [
          record(
            name,
            "ownership",
            "TXT",
            `_customer-lite.${name}`,
            `customer-lite-verification=dv_${at.toString(36)}`,
          ),
        ],
      };
      if (existing === undefined) list.push(added);
      else replace(list, { ...added, id: existing.id });
      save();
      return existing === undefined ? added : find(list, existing.id);
    },
    async verifySendingDomain(workspaceId, domainId) {
      const list = await of(workspaceId, true);
      const domain = find(list, domainId);
      if (
        domain.status === "removing" ||
        domain.status === "expired" ||
        domain.status === "failed"
      ) {
        throw new SendingDomainsError(
          "conflict",
          `this domain is ${domain.status}, so it is not checked`,
        );
      }
      // Whether there is a DNS check to bring forward comes before the limit, as in the API. Unlike
      // the API, a provisioning domain is checked here too, so a local run can reach verified.
      // A verified domain's records are checked daily: there is nothing to bring forward.
      if (domain.status === "verified") {
        return { ...domain, check: { outcome: "on_schedule", nextAllowedAt: null } };
      }
      const at = now();
      if (domain.lastCheckedAt !== null && at - domain.lastCheckedAt < VERIFY_INTERVAL_MS) {
        return {
          ...domain,
          check: {
            outcome: "checked_recently",
            nextAllowedAt: domain.lastCheckedAt + VERIFY_INTERVAL_MS,
          },
        };
      }
      // The answer is the domain as it was; the check's result shows on the next read.
      let checked: SendingDomainDetail = { ...domain, lastCheckedAt: at };
      if (domain.status === "pending_ownership") {
        checked = { ...checked, status: "pending_dns", expiresAt: at + 72 * HOUR };
        checked.records = identityRecords(checked);
      } else if (domain.status === "pending_dns" || domain.status === "provisioning") {
        checked = {
          ...checked,
          status: "verified",
          verifiedAt: at,
          expiresAt: null,
          records: checked.records.map(seen),
        };
      } else {
        checked = { ...checked, dnsWarningSince: null, records: checked.records.map(seen) };
      }
      replace(list, checked);
      return { ...domain, check: { outcome: "queued", nextAllowedAt: null } };
    },
    async removeSendingDomain(workspaceId, domainId) {
      const list = await of(workspaceId, true);
      const domain = find(list, domainId);
      if (domain.managedBy !== "runtime") {
        throw new SendingDomainsError(
          "conflict",
          "this domain was set up by the installation's operator: ask them to remove it",
        );
      }
      if (domain.status === "verified" && inUse.includes(domain.id)) {
        throw new SendingDomainsError(
          "domain_in_use_by_sends",
          "this domain is still used to send: active workflows send from it: welcome (project prj_fake1). " +
            "Pause those workflows (workflows.pause) or the project's sending (sending.pause), or move their send steps to another verified domain and activate the new version; " +
            "messages already queued are sent first, or held by a pause and then skipped once the domain is gone. Then remove the domain",
        );
      }
      if (domain.status === "removing") return { outcome: "removing", sendingDomain: domain };
      if (
        domain.status === "verified" ||
        domain.status === "pending_dns" ||
        domain.status === "provisioning"
      ) {
        const removing: SendingDomainDetail = {
          ...domain,
          status: "removing",
          removalReason: "removed",
          records: [],
        };
        replace(list, removing);
        return { outcome: "removing", sendingDomain: removing };
      }
      list.splice(list.indexOf(domain), 1);
      save();
      return { outcome: "deleted", sendingDomain: null };
    },
  };
}
