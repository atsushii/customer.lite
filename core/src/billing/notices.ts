// SPDX-License-Identifier: AGPL-3.0-only
import { renewalLendingBy, type SubscriptionAllowanceFacts } from "../budget/allowance";
import { controlPlaneAlert, raiseControlPlaneAlert } from "../extensions/control-plane-alerts";
import type { BillingNotices, OrganizationBillingStore } from "../extensions/organization-billing";
import { logError } from "../log";
import type { NoWorkspaceMailStore, SystemMail } from "../ports";
import { systemMailTime } from "../system-mail";

// The organization's billing mail (ADR 0068): while a renewal's payment is failing, every admin
// of the organization is told, once per invoice, that it failed and when sending from the
// allowance stops at the latest, and again once lending on it ends; and closing an organization's
// last workspace tells them its subscription continues. Mail goes through `SystemMailer` to the
// admins' verified addresses, which appear nowhere else; logs and alerts carry IDs only (ADR 0032).

/** The two mails about one renewal invoice, each marked once per invoice in the billing store. */
export type InvoiceMail = "payment_failed" | "lending_ended";

/** A mail one renewal invoice needs now. */
export interface RenewalNotice {
  mail: InvoiceMail;
  invoiceId: string;
  /** When lending on the invoice ends at the latest (`payment_failed`) or ended (`lending_ended`). */
  lendingEndsAt: number;
  /** When the subscription had ended by then; null while it is in force. */
  subscriptionEndedAt: number | null;
}

/** The marks that send each renewal mail once per invoice. */
export type InvoiceMarks = Pick<OrganizationBillingStore, "markInvoiceMail" | "releaseInvoiceMail">;

/** The organization's billing page, where an admin manages its subscription and payment method. */
export function billingPageUrl(appOrigin: string, organizationId: string): string {
  return `${appOrigin}/organizations/${encodeURIComponent(organizationId)}/billing`;
}

/**
 * The mail the latest renewal lending at or before `at` (`renewalLendingBy`) needs, if any: while
 * it lends awaiting payment and one of `failedOpenInvoiceIds` (open, with a failed attempt, as last
 * read from the processor), that its payment failed; once lending on it ended unpaid, that it
 * ended, whether or not an attempt was read, also when read at or after its period's end. Only
 * that one invoice is considered, so an older invoice is never mailed late; a first invoice, which
 * never lends, is never mailed.
 */
export function renewalNoticeAt(
  subscription: SubscriptionAllowanceFacts | null,
  at: number,
  failedOpenInvoiceIds: ReadonlySet<string>,
): RenewalNotice | null {
  const lending = subscription === null ? null : renewalLendingBy(subscription, at);
  if (lending === null || lending.paid) return null;
  const notice = {
    invoiceId: lending.invoiceId,
    lendingEndsAt: lending.end,
    subscriptionEndedAt: subscription?.endedAt ?? null,
  };
  if (lending.end <= at) return { mail: "lending_ended", ...notice };
  return failedOpenInvoiceIds.has(lending.invoiceId) ? { mail: "payment_failed", ...notice } : null;
}

const FOOTER = "Every admin of the organization gets this email.";

/** The mail of a renewal notice, without its recipient. */
export function renewalNoticeMail(
  notice: RenewalNotice,
  organizationId: string,
  appOrigin: string,
): Omit<SystemMail, "to"> {
  const billing = billingPageUrl(appOrigin, organizationId);
  if (notice.mail === "payment_failed") {
    return {
      subject: "Your Customer.lite renewal payment didn't go through",
      text: [
        "Hi,",
        "",
        `We couldn't take the payment for your organization's subscription renewal (${organizationId}). Our payment processor will try again.`,
        "",
        `Until it's paid, you can keep sending from your plan's allowance. That stops when the payment processor's retries end, and on ${systemMailTime(notice.lendingEndsAt)} at the latest.`,
        "",
        "To pay it, update your payment method in the customer portal. You'll find the portal on the billing page:",
        billing,
        "",
        // Seen in the portal's update of a failed payment's method (ADR 0068).
        "Adding a card there can pay this invoice right away, even though the portal only mentions future payments.",
        "",
        FOOTER,
      ].join("\n"),
    };
  }
  return {
    subject: "Sending from your plan's allowance has stopped",
    text: [
      "Hi,",
      "",
      `The renewal invoice for your organization's subscription (${organizationId}) wasn't paid by ${systemMailTime(notice.lendingEndsAt)}, so sending from your plan's allowance stopped then.`,
      "",
      "Until a paid allowance applies again, mail that needs it waits, or fails if it's transactional, unless credits or another allowance cover it.",
      "",
      // An ended subscription has no portal, and its billing page offers a new one instead.
      ...(notice.subscriptionEndedAt === null
        ? [
            "To see the invoice, and pay it if it can still be paid, open the customer portal from the billing page:",
            billing,
            "",
            "If the subscription has ended by the time you get there, the page will say so and show you how to start a new one.",
          ]
        : [
            `The subscription ended on ${systemMailTime(notice.subscriptionEndedAt)}. Paying this invoice now won't bring back the subscription or its emails.`,
            "",
            "To send from a plan again, start a new subscription from the billing page:",
            billing,
          ]),
      "",
      FOOTER,
    ].join("\n"),
  };
}

/** The mail of an organization whose last open workspace was closed, without its recipient. */
export function noWorkspaceMail(organizationId: string, appOrigin: string): Omit<SystemMail, "to"> {
  return {
    subject: "Your organization has no workspaces left, but its subscription continues",
    text: [
      "Hi,",
      "",
      `The last open workspace in your organization (${organizationId}) has been closed.`,
      "",
      "Closing a workspace doesn't cancel the subscription. It keeps renewing and charging until an organization admin cancels it, even though no workspace is using its allowance.",
      "",
      "To cancel it, or to see what it covers, open the billing page:",
      billingPageUrl(appOrigin, organizationId),
      "",
      FOOTER,
    ].join("\n"),
  };
}

/** How the organization's admins were mailed. */
export interface AdminMailOutcome {
  accepted: number;
  unknown: number;
  rejected: number;
}

/**
 * The verified addresses of the organization's admins, or null, after logging it and alerting the
 * operator, who can reach them otherwise, when it has none. Throws only when they cannot be read.
 */
export async function organizationAdminsToMail(
  notices: BillingNotices,
  organizationId: string,
  at: number,
): Promise<readonly string[] | null> {
  const addresses = await notices.controlStore.organizationAdminAddressesOf(organizationId);
  if (addresses.length > 0) return addresses;
  logError(`organization ${organizationId} has no admin to receive its billing mail`);
  await raiseControlPlaneAlert(
    notices.alerts,
    controlPlaneAlert("billing_mail_no_admin", at, organizationId),
  );
  return null;
}

/**
 * Mails each of `addresses`, the organization's admins. A mail that is refused or throws counts as
 * rejected and is logged by outcome and reason code only, never by address; any rejected alerts
 * the operator. Never throws.
 */
export async function mailOrganizationAdmins(
  notices: BillingNotices,
  organizationId: string,
  mail: Omit<SystemMail, "to">,
  at: number,
  addresses: readonly string[],
): Promise<AdminMailOutcome> {
  const results = await Promise.all(
    addresses.map(async (address): Promise<keyof AdminMailOutcome> => {
      try {
        const result = await notices.mailer.send({ ...mail, to: address });
        if (result.status === "accepted") return "accepted";
        logError(
          `billing mail of organization ${organizationId} ${result.status} (${result.providerReason})`,
        );
        return result.status;
      } catch (error) {
        // The port never throws; only the error's name is logged: its text may carry the address.
        logError(
          `billing mail of organization ${organizationId} threw ${error instanceof Error ? error.name : typeof error}`,
        );
        return "rejected";
      }
    }),
  );
  const count = (status: keyof AdminMailOutcome) => results.filter((r) => r === status).length;
  const outcome = {
    accepted: count("accepted"),
    unknown: count("unknown"),
    rejected: count("rejected"),
  };
  if (outcome.rejected > 0) {
    await raiseControlPlaneAlert(
      notices.alerts,
      controlPlaneAlert("billing_mail_failed", at, organizationId),
    );
  }
  return outcome;
}

/**
 * What one call did: `sent` to every admin; `not_marked`, as it was marked before or the invoice
 * is not the organization's, so nothing was sent; `no_admin`; `not_delivered`, reaching no admin, so the mark was given back
 * for a later read; `partly_delivered`, some admin did not get it while another did or may have,
 * so it is not sent again; `failed`, the directory or the marks failed.
 */
export type RenewalNoticeOutcome =
  "sent" | "not_marked" | "no_admin" | "not_delivered" | "partly_delivered" | "failed";

/**
 * Sends the mail the renewal at `at` needs, once per invoice to every admin (ADR 0068); null when
 * none is due. The mark is taken before the mail, so of two reads at once only one mails; a mail
 * that reached no admin gives it back, so a later verified event sends it (the minute job sends
 * only `lending_ended`, and only at the push it is due at), while
 * one that reached any admin, or may have, is not sent again. A mail lost between the mark and
 * the send is not retried. Never throws: the caller's reconciliation, push, or close goes on.
 */
export async function notifyRenewal(
  notices: BillingNotices,
  marks: InvoiceMarks,
  organizationId: string,
  subscription: SubscriptionAllowanceFacts | null,
  at: number,
  failedOpenInvoiceIds: ReadonlySet<string>,
): Promise<RenewalNoticeOutcome | null> {
  const notice = renewalNoticeAt(subscription, at, failedOpenInvoiceIds);
  if (notice === null) return null;
  const what = `the ${notice.mail} mail of invoice ${notice.invoiceId} of organization ${organizationId}`;
  try {
    if (!(await marks.markInvoiceMail(organizationId, notice.invoiceId, notice.mail, at))) {
      return "not_marked";
    }
    // With no admin to mail, or none read, the mark is given back, so a later read sends it; a
    // mail already sent never alerts for want of an admin.
    const release = () =>
      marks.releaseInvoiceMail(organizationId, notice.invoiceId, notice.mail, at);
    const addresses = await organizationAdminsToMail(notices, organizationId, at).catch(
      async (error: unknown) => {
        await release();
        throw error;
      },
    );
    if (addresses === null) {
      await release();
      return "no_admin";
    }
    const mail = renewalNoticeMail(notice, organizationId, notices.appOrigin);
    const outcome = await mailOrganizationAdmins(notices, organizationId, mail, at, addresses);
    if (outcome.accepted + outcome.unknown === 0) {
      await marks.releaseInvoiceMail(organizationId, notice.invoiceId, notice.mail, at);
      return "not_delivered";
    }
    return outcome.rejected === 0 ? "sent" : "partly_delivered";
  } catch (error) {
    // Only the error's name: a store's or directory's text may carry an address.
    logError(`${what} failed: ${error instanceof Error ? error.name : typeof error}`);
    return "failed";
  }
}

/** What tells an organization's admins that its last open workspace was closed (ADR 0068). */
export interface NoWorkspaceNoticeDeps {
  notices: BillingNotices;
  subscriptions: Pick<OrganizationBillingStore, "subscriptionOf">;
  noWorkspaceMail: NoWorkspaceMailStore;
}

/**
 * How the organization's admins were told it has no open workspace left: how its admins' mails
 * went; `no_admin` when it has none to mail (the operator is alerted); or `not_sent` when its
 * admins, subscription, or mark could not be read or written.
 */
export type NoWorkspaceNoticeOutcome = AdminMailOutcome | "no_admin" | "not_sent";

/**
 * Mails the organization's admins, when the closed workspace was its last open one and it has a
 * subscription in force, that the subscription continues until they cancel it; null when none is
 * due, or the closure is already marked. Marked per organization for its workspaces' latest
 * closure, so a repeated close, or two closes of its last workspaces at once, mail once; a mail
 * that reached no admin gives the mark back, so a repeat close sends it, while one that reached
 * any admin, or may have, is not sent again. Never throws, so the close goes on.
 */
export async function notifyNoOpenWorkspace(
  deps: NoWorkspaceNoticeDeps,
  workspaceId: string,
  at: number,
): Promise<NoWorkspaceNoticeOutcome | null> {
  try {
    const organizationId = await deps.noWorkspaceMail.organizationWithNoOpenWorkspace(workspaceId);
    if (organizationId === null) return null;
    if ((await deps.subscriptions.subscriptionOf(organizationId)) === null) return null;
    const mark = await deps.noWorkspaceMail.claimNoWorkspaceMail(organizationId);
    if (mark === null) return null;
    const release = () => deps.noWorkspaceMail.releaseNoWorkspaceMail(organizationId, mark);
    const addresses = await organizationAdminsToMail(deps.notices, organizationId, at).catch(
      async (error: unknown) => {
        await release();
        throw error;
      },
    );
    if (addresses === null) {
      await release();
      return "no_admin";
    }
    const mail = noWorkspaceMail(organizationId, deps.notices.appOrigin);
    const outcome = await mailOrganizationAdmins(deps.notices, organizationId, mail, at, addresses);
    if (outcome.accepted + outcome.unknown === 0) await release();
    return outcome;
  } catch (error) {
    // Only the error's name: its text may carry an address.
    logError(
      `the organization mail of workspace ${workspaceId}'s closure failed: ${error instanceof Error ? error.name : typeof error}`,
    );
    return "not_sent";
  }
}
