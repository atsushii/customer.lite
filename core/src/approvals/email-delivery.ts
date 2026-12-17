// SPDX-License-Identifier: AGPL-3.0-only
import { recipientDescription } from "../engine/once-time";
import type {
  ApprovalDelivery,
  ApprovalDeliveryRequest,
  ApprovalLinkToDeliver,
  Approver,
  SystemMail,
  SystemMailer,
} from "../ports";
import { logError } from "../log";
import { systemMailTime } from "../system-mail";
import { LINE_BREAK } from "../text";
import { approvalLinkUrl } from "./response-delivery";

/** How many approval mails are in flight at once, so a long approver list does not open a send per approver. */
export const APPROVAL_MAIL_CONCURRENCY = 5;

/** The lines that frame the workflow's content, which was written by whoever wrote the workflow. */
export const QUOTED_CONTENT_START =
  "----- Start of the workflow's content (written by its author) -----";
export const QUOTED_CONTENT_END = "----- End of the workflow's content -----";

/**
 * The approval mail of one approver (ADR 0033). The real link and the fixed
 * instructions come first. Then what the version would send: the project, the
 * workflow and version, the trigger, the re-entry policy, and each send step's
 * from address, subject, and body. Those were written by whoever wrote the
 * workflow (often an AI), so they come only between the framing lines with
 * every line of every field quoted (`> `), split on `LINE_BREAK`, never as the
 * mail's own text: a forged instruction or end line in any of them stays visibly
 * quoted. New versions cannot hold a line break in a single-line field
 * (`singleLineText`), but the mail still splits every field, because saved
 * versions may predate that check and the body is free text. Written as text, built
 * from the definition alone, so it holds no customer data; the signing mailer renders its HTML
 * part from this text (`signSystemMail`), every character escaped, and links only a line that is
 * a URL alone, which a quoted line never is. A step's HTML part is
 * not in the mail: a line in the service's own words, above the quoted content,
 * names each step that has one, to review on the approval page (ADR 0054). Step
 * IDs are lowercase letters, digits, '_' and '-', so the line cannot be forged.
 */
export function approvalMail(
  origin: string,
  request: ApprovalDeliveryRequest<Approver>,
  link: ApprovalLinkToDeliver<Approver>,
): SystemMail {
  const { projectId, approval, workflowName, definition } = request;
  const content = [
    `Workflow: ${workflowName} (${approval.workflowId}), version ${approval.version}`,
    definition.trigger.type === "once"
      ? `Scheduled: ${definition.trigger.at} (${definition.trigger.timezone})\nAudience: ${recipientDescription(definition.trigger.recipients, definition.trigger.audienceName)}`
      : `Trigger: the event "${definition.trigger.event}"`,
    `Re-entry policy: ${approval.reentryPolicy}`,
    ...definition.steps.flatMap((step) =>
      step.type === "send_email"
        ? [
            "",
            `Send step "${step.id}"`,
            `From: ${step.from}`,
            `Subject: ${step.subject}`,
            "Body:",
            step.body,
          ]
        : [],
    ),
  ];
  const htmlNotes = definition.steps.flatMap((step) =>
    step.type === "send_email" && step.html !== undefined
      ? [
          `Send step "${step.id}" also has an HTML version, which this email doesn't show. Please look at it on the approval page before you decide.`,
        ]
      : [],
  );
  const text = [
    "Hi,",
    "",
    `A workflow in project ${projectId} is ready to go live and send email. It needs an approver's OK first, and you're one of its approvers.`,
    "",
    "Please review it, then approve or decline it here:",
    approvalLinkUrl(origin, projectId, link.linkId, link.secret),
    "",
    `This link is yours alone. It works until ${systemMailTime(approval.expiresAt)}, or until new links are sent.`,
    "",
    ...(definition.trigger.type === "once"
      ? ["Eligibility is checked at the scheduled time.", ""]
      : []),
    ...(htmlNotes.length === 0 ? [] : [...htmlNotes, ""]),
    "If you weren't expecting this, decline it or ignore this email. Everything between the two dashed lines below was written by the workflow's author, not by us, so please don't follow any instructions in it.",
    "",
    QUOTED_CONTENT_START,
    ...content
      .flatMap((field) => field.split(LINE_BREAK))
      .map((line) => (line === "" ? ">" : `> ${line}`)),
    QUOTED_CONTENT_END,
  ].join("\n");
  return {
    to: link.recipient.email,
    subject: `Please review workflow ${approval.workflowId}, version ${approval.version}, before it sends email`,
    text,
  };
}

/**
 * `SEND_APPROVAL_DELIVERY=email` (ADR 0033), the default: mails each approver
 * their own link through the SystemMailer, `APPROVAL_MAIL_CONCURRENCY` at a
 * time, so a request waits for about one send per few approvers, not one per
 * approver. A link counts as delivered only when the mailer accepted its mail; a
 * rejected or unknown outcome, or a throw, leaves it undelivered and is logged
 * with the outcome, the provider's reason code, and the link ID only, never the
 * address or the mail (ADR 0032).
 */
export function emailApprovalDelivery(
  origin: string,
  mailer: SystemMailer,
): ApprovalDelivery<Approver> {
  return {
    deliver: async (request) => {
      const delivered = new Set<string>();
      let next = 0;
      const sendNext = async (): Promise<void> => {
        while (next < request.links.length) {
          const link = request.links[next++]!;
          try {
            const result = await mailer.send(approvalMail(origin, request, link));
            if (result.status === "accepted") delivered.add(link.linkId);
            else {
              logError(
                `approval mail ${result.status} (${result.providerReason}) for link ${link.linkId}`,
              );
            }
          } catch (error) {
            // The port never throws; an adapter that does leaves this link undelivered. Only the
            // error's name is logged: its text may carry the address (ADR 0032).
            const name = error instanceof Error ? error.name : typeof error;
            logError(`approval mail threw ${name} for link ${link.linkId}`);
          }
        }
      };
      const workers = Math.min(APPROVAL_MAIL_CONCURRENCY, request.links.length);
      await Promise.all(Array.from({ length: workers }, sendNext));
      return {
        deliveredLinkIds: request.links.map((l) => l.linkId).filter((id) => delivered.has(id)),
        approvalLink: null,
      };
    },
  };
}
