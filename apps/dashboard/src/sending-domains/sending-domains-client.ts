// SPDX-License-Identifier: AGPL-3.0-only
import type { ActionOutput } from "@customer-lite/api-client";

// What the dashboard needs of the `sendingDomains.*` actions (ADR 0039): a workspace's own sending
// domains, which any member reads and an admin adds, checks, and removes. Each method names the
// workspace, which the API client sends in the Customer-Lite-Workspace header.
// `createApiSendingDomainsClient()` implements it on surfaces/api-client; the fake implements it
// with no server, for `vite` development and tests.

/** A sending domain as `sendingDomains.list` shows it: its status, without its records. */
export type SendingDomain = ActionOutput<"sendingDomains.list">["sendingDomains"][number];
/** A sending domain with the DNS records to publish now (`sendingDomains.get`). */
export type SendingDomainDetail = ActionOutput<"sendingDomains.get">;
/** The domain as `sendingDomains.verify` found it, with what the call did about a new check. */
export type SendingDomainVerifyAnswer = ActionOutput<"sendingDomains.verify">;
/** One DNS record to publish, with what the last check saw of it and what to do about it. */
export type DnsRecord = SendingDomainDetail["records"][number];
export type SendingDomainStatus = SendingDomain["status"];
/** What `sendingDomains.remove` answers: removing, with the domain, or deleted. */
export type SendingDomainRemoval = ActionOutput<"sendingDomains.remove">;

export interface SendingDomainsClient {
  /** The workspace's sending domains, by name; any member may list them. */
  listSendingDomains(workspaceId: string): Promise<SendingDomain[]>;
  /** The domain with its records; not_found for an unknown ID and another workspace's. */
  getSendingDomain(workspaceId: string, domainId: string): Promise<SendingDomainDetail>;
  /**
   * Adds the domain, written as a domain, an address, or a URL, and answers it with its ownership
   * record; a domain the workspace already has is answered unchanged. Only an admin may.
   */
  addSendingDomain(workspaceId: string, domain: string): Promise<SendingDomainDetail>;
  /**
   * Asks for a check now; a queued check runs after the answer, which is the domain as it was. A
   * call within a minute of the last check asks for none, and nor does one with no DNS check to
   * bring forward; `check` says which. Only an admin may.
   */
  verifySendingDomain(workspaceId: string, domainId: string): Promise<SendingDomainVerifyAnswer>;
  /** Removes the domain, or starts removing it; refused while it is still used to send. */
  removeSendingDomain(workspaceId: string, domainId: string): Promise<SendingDomainRemoval>;
}
