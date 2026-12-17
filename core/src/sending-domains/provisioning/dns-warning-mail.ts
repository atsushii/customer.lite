// SPDX-License-Identifier: AGPL-3.0-only
import { logError } from "../../log";
import type { DnsRecordState, ObservedDnsRecord, ProvisionedDomain, SystemMail } from "../../ports";
import { PROXIED_RECORD_ADVICE } from "../dns-records";
import type { StepContext } from "./context";

// The one mail to a workspace's admins when our daily check stops finding a verified domain's
// records (ADR 0039's amendment of 2026-11-29). Sending goes on: only the provider's own status
// stops it. The mail is claimed on the domain row first, so each warning mails once; a mail every
// admin's send definitely rejected is released, and the next daily check mails again. One whose
// outcome is unknown is not, since it may have arrived.

/** The line under a record's name: what is wrong, and what to publish. */
const STATE_TEXT: Partial<Record<DnsRecordState, (value: string) => string>> = {
  missing: (value) => `Not found. Publish it with this value: ${value}`,
  mismatch: (value) => `Its value is different. Change it to: ${value}`,
  proxied: () => `Proxied by your DNS host. ${PROXIED_RECORD_ADVICE}.`,
};

const RECORD_TEXT: Record<ObservedDnsRecord["purpose"], string> = {
  ownership: "Ownership TXT",
  dkim: "DKIM CNAME",
  mail_from_mx: "MAIL FROM MX",
  mail_from_spf: "MAIL FROM SPF TXT",
  dmarc: "DMARC TXT",
};

/**
 * The warning mail about `domain`, without its recipient; null when no record it lists needs
 * fixing (DMARC, which the provider does not need, and unchecked records are left out).
 */
export function dnsWarningMail(
  domain: string,
  observed: readonly ObservedDnsRecord[],
): Omit<SystemMail, "to"> | null {
  const listed = observed.flatMap((r) => {
    const state = STATE_TEXT[r.state];
    return r.purpose === "dmarc" || state === undefined
      ? []
      : [`- ${RECORD_TEXT[r.purpose]} at ${r.name}`, `  ${state(r.value)}`];
  });
  const count = listed.length / 2;
  if (count === 0) return null;
  return {
    subject: `Some DNS records for ${domain} need fixing`,
    text: [
      "Hi,",
      "",
      `Our daily DNS check of ${domain} found ${count === 1 ? "1 record that needs" : `${count} records that need`} fixing. Mail from ${domain} is still going out for now.`,
      "",
      "Please fix these at your DNS host:",
      "",
      ...listed,
      "",
      `If the email provider stops finding these records too, it will stop sending from ${domain}. We'll check again every day, and this warning clears once every record is found.`,
      "",
      "Only the workspace's admins get this email.",
    ].join("\n"),
  };
}

/** Mails the workspace's admins once per warning; never throws, and logs only IDs and outcomes. */
export async function mailDnsWarning(
  context: StepContext,
  domain: ProvisionedDomain,
  observed: readonly ObservedDnsRecord[],
): Promise<void> {
  const { deps, job, now } = context;
  if (deps.adminMail === null) return;
  const { controlStore, mailer } = deps.adminMail;
  try {
    // Built before the claim: a warning with nothing to list mails nobody and claims nothing.
    const mail = dnsWarningMail(domain.domain, observed);
    if (mail === null) return;
    // Read before the claim: a read that fails sends nothing and leaves the mail to the next day.
    const addresses = await controlStore.adminAddressesOf(job.workspaceId);
    if (!(await deps.store.claimDnsWarningMail(job.workspaceId, domain.id, now))) return;
    const results = await Promise.all(
      addresses.map(async (to) => {
        try {
          const result = await mailer.send({ ...mail, to });
          if (result.status !== "accepted") {
            logError(
              `dns warning mail for ${domain.id} ${result.status} (${result.providerReason})`,
            );
          }
          return result.status;
        } catch (error) {
          // Only the error's kind: a mailer's message can hold the address.
          logError(
            `dns warning mail for ${domain.id} threw ${error instanceof Error ? error.name : typeof error}`,
          );
          // It may have reached the admin, as an unknown outcome may.
          return "unknown";
        }
      }),
    );
    // Sent again the next day only when no admin can have it: every send definitely rejected
    // (ADR 0007, no resend after an unknown outcome).
    if (results.every((status) => status === "rejected")) {
      await deps.store.releaseDnsWarningMail(job.workspaceId, domain.id, now);
    }
  } catch (error) {
    logError(
      `dns warning mail for ${domain.id} was not sent: ${error instanceof Error ? error.name : typeof error}`,
    );
  }
}
