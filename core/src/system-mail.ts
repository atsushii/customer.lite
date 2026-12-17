// SPDX-License-Identifier: AGPL-3.0-only
import type { SystemMail, SystemMailer } from "./ports";

// How system mail reads (ADR 0029's amendment of 2026-12-02): each mail is written as plain text
// in the service's own voice, and every one ends with the same sign-off. The HTML part is rendered
// here from that text, so the two parts always say the same thing: each paragraph as written,
// every character escaped, and a URL that stands alone on its line as a link. A URL inside a
// sentence or a quoted line stays text, so this markup never makes a link a workflow's author
// wrote into one (a mail client may still link a bare URL itself, as it does in plain text).

/** The name the sign-off gives, and the logo's alternative text. */
export const SYSTEM_MAIL_SENDER_NAME = "Customer.lite";

const CLOSING = "Thanks,";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time to the minute, in UTC, as the mails give it: "8 Nov 2026, 09:30 UTC". */
export function systemMailTime(t: number): string {
  const d = new Date(t);
  const month = MONTHS[d.getUTCMonth()]!;
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${d.toISOString().slice(11, 16)} UTC`;
}

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** A line that is one http(s) or mailto: URL (a contact link may be either) and nothing else. */
const LINK_LINE = /^(?:https?:\/\/|mailto:)\S+$/;

const PARAGRAPH_STYLE = "margin:0 0 16px;overflow-wrap:anywhere;";

const MONOSPACE = "ui-monospace,Menlo,Consolas,monospace";

/** A paragraph that is one line of digits alone, such as a sign-in code: the thing to read first. */
const CODE_LINE = /^\d{4,10}$/;
const CODE_STYLE = `margin:0 0 16px;font-family:${MONOSPACE};font-size:28px;font-weight:600;letter-spacing:4px;`;

/** A line quoted with `>`: content someone else wrote, such as a workflow's in an approval mail. */
const QUOTED_LINE = /^>(?: |$)/;
// A neutral rule and monospace, no fill, so quoted content reads as data in light and dark mode.
const QUOTED_STYLE = `${PARAGRAPH_STYLE}padding-left:12px;border-left:3px solid #8c8c8c;font-family:${MONOSPACE};font-size:13px;`;

/** A line's leading spaces as non-breaking ones, which every client keeps, Outlook's included. */
const indented = (html: string) => html.replace(/^ +/, (spaces) => "&nbsp;".repeat(spaces.length));

// Lines are joined with <br>, not kept by `white-space`, which Outlook's Word engine ignores.
function paragraphHtml(lines: readonly string[]): string {
  const inner = lines
    .map((line) =>
      LINK_LINE.test(line)
        ? `<a href="${escapeHtml(line)}">${escapeHtml(line)}</a>`
        : indented(escapeHtml(line)),
    )
    .join("<br>");
  if (lines.length === 1 && CODE_LINE.test(lines[0]!))
    return `<p style="${CODE_STYLE}">${inner}</p>`;
  const style = lines.some((line) => QUOTED_LINE.test(line)) ? QUOTED_STYLE : PARAGRAPH_STYLE;
  return `<p style="${style}">${inner}</p>`;
}

/** The sign-off's HTML: the closing, then the logo beside the name, or the name alone. */
function signOffHtml(logoUrl: string | null): string {
  const logo =
    logoUrl === null
      ? ""
      : `<td style="padding:0 10px 0 0;vertical-align:middle;"><img src="${escapeHtml(logoUrl)}" width="28" height="28" alt="${SYSTEM_MAIL_SENDER_NAME}" style="display:block;border:0;border-radius:6px;"></td>`;
  return (
    `<p style="margin:24px 0 8px;">${CLOSING}</p>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo}` +
    `<td style="vertical-align:middle;font-weight:600;">${SYSTEM_MAIL_SENDER_NAME}</td></tr></table>`
  );
}

/**
 * The mail with the sign-off at its end: in the text, the closing and the name; in the HTML part,
 * rendered from the text, the closing and the logo at `logoUrl` beside the name, or the name alone
 * when there is no logo. The mail's own `html`, if any, is replaced: system mail is written as text.
 */
export function signSystemMail(mail: SystemMail, logoUrl: string | null): SystemMail {
  const paragraphs = mail.text
    .replace(/\r\n?/g, "\n")
    .split(/\n(?:[ \t]*\n)+/)
    .map((block) => block.split("\n"))
    .filter((lines) => lines.some((line) => line.trim() !== ""));
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">' +
    `<title>${escapeHtml(mail.subject)}</title></head>` +
    "<body style=\"margin:0;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;\">" +
    '<div style="max-width:560px;">' +
    paragraphs.map(paragraphHtml).join("") +
    signOffHtml(logoUrl) +
    "</div></body></html>";
  return {
    to: mail.to,
    subject: mail.subject,
    text: `${mail.text}\n\n${CLOSING}\n${SYSTEM_MAIL_SENDER_NAME}`,
    html,
  };
}

/** A mailer that signs every mail (`signSystemMail`) before `mailer` sends it. */
export function signingSystemMailer(mailer: SystemMailer, logoUrl: string | null): SystemMailer {
  return { send: (mail) => mailer.send(signSystemMail(mail, logoUrl)) };
}
