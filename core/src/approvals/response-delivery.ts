// SPDX-License-Identifier: AGPL-3.0-only
import type { ApprovalDelivery, ApprovalRecipients } from "../ports";

/** The single pseudo-approver of `response` delivery: whoever called `workflows.activate`. */
export const CALLER_APPROVER = "caller";

/** The recipients of `response` delivery: only the caller, who has no address. */
export const callerRecipients: ApprovalRecipients = async () => [{ id: CALLER_APPROVER }];

/** `https://<app>/approvals/<projectId>/<linkId>#<secret>`: the secret is in the fragment, which browsers never send. */
export function approvalLinkUrl(
  origin: string,
  projectId: string,
  linkId: string,
  secret: string,
): string {
  return `${origin}/approvals/${encodeURIComponent(projectId)}/${encodeURIComponent(linkId)}#${secret}`;
}

/**
 * `SEND_APPROVAL_DELIVERY=response` (ADR 0033): mails nothing and returns the
 * caller's link in the API response. For self-hosted installations, local
 * development, and tests only; the cloud mode refuses it.
 */
export function responseApprovalDelivery(origin: string): ApprovalDelivery {
  return {
    deliver: async ({ projectId, links }) => {
      const link = links.find((l) => l.recipient.id === CALLER_APPROVER);
      if (link === undefined) return { deliveredLinkIds: [], approvalLink: null };
      return {
        deliveredLinkIds: [link.linkId],
        approvalLink: approvalLinkUrl(origin, projectId, link.linkId, link.secret),
      };
    },
  };
}
