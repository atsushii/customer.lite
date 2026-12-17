// SPDX-License-Identifier: AGPL-3.0-only
import type { SystemMail, SystemMailer } from "../ports";
import type { WorkspaceRole } from "../records";
import { systemMailTime } from "../system-mail";

/** The dashboard page an invitation's link opens. */
export const INVITATION_ACCEPT_PATH = "/invitations/accept";

/** `https://<app>/invitations/accept#token=<token>`: the token is in the fragment, which browsers never send. */
export function invitationLinkUrl(origin: string, token: string): string {
  return `${origin}${INVITATION_ACCEPT_PATH}#token=${token}`;
}

/** One invitation to hand to its invitee, with its token, which only this carries. */
export interface InvitationToDeliver {
  /** The invited address, in `normalizeEmail`'s form. */
  to: string;
  token: string;
  role: WorkspaceRole;
  /** The name the workspace's admins gave it. */
  workspaceName: string;
  /** The inviting admin's address. */
  inviterEmail: string;
  expiresAt: number;
}

/**
 * How an invitation reached its invitee: mailed, a mail that may not have arrived, or the link
 * itself for the inviting admin to pass on, on an installation without system mail.
 */
export type InvitationDeliveryResult =
  | { method: "email"; mailed: true }
  | { method: "email"; mailed: false; outcome: "rejected" | "unknown"; providerReason: string }
  | { method: "link"; link: string };

/**
 * Hands an invitation's link to its invitee (ADR 0070): by system mail, or, on a self-hosted
 * installation without system mail, back to the inviting admin. Never throws for a failed mail.
 */
export interface InvitationDelivery {
  deliver(invitation: InvitationToDeliver): Promise<InvitationDeliveryResult>;
}

const roleWithArticle = (role: WorkspaceRole) => (role === "admin" ? "an admin" : "a member");

/**
 * The invitation mail. Its only text a user chose is the workspace's name, which
 * `workspaces.create` keeps to one line of at most 100 characters; it is quoted and said to be
 * the admins' choice, so it cannot read as this service's words. The subject holds nothing a user chose.
 */
export function invitationMail(origin: string, invitation: InvitationToDeliver): SystemMail {
  const text = [
    "Hi,",
    "",
    `${invitation.inviterEmail} has invited you to join a workspace on Customer.lite as ${roleWithArticle(invitation.role)}.`,
    `The workspace is called "${invitation.workspaceName}" (that is the name its admins gave it).`,
    "",
    `To accept, open this link and sign in as ${invitation.to}:`,
    invitationLinkUrl(origin, invitation.token),
    "",
    `Only ${invitation.to} can accept it. The link works once, until ${systemMailTime(invitation.expiresAt)}.`,
    "",
    "If you weren't expecting this, just ignore this email. Nothing happens unless you accept.",
  ].join("\n");
  return { to: invitation.to, subject: "You're invited to a workspace on Customer.lite", text };
}

/** Mails each invitation through the system mailer (ADR 0029), never a workspace's sending path. */
export function emailInvitationDelivery(origin: string, mailer: SystemMailer): InvitationDelivery {
  return {
    async deliver(invitation) {
      const result = await mailer.send(invitationMail(origin, invitation));
      return result.status === "accepted"
        ? { method: "email", mailed: true }
        : {
            method: "email",
            mailed: false,
            outcome: result.status,
            providerReason: result.providerReason,
          };
    },
  };
}

/**
 * For a self-hosted installation without system mail (ADR 0070): nothing is mailed, and the
 * inviting admin gets the link to pass on. The cloud mode never uses it.
 */
export function linkInvitationDelivery(origin: string): InvitationDelivery {
  return {
    deliver: async (invitation) => ({
      method: "link",
      link: invitationLinkUrl(origin, invitation.token),
    }),
  };
}
