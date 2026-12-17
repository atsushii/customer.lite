// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  signingSystemMailer,
  signSystemMail,
  systemMailTime,
  type SystemMail,
  type SystemMailResult,
} from "../src/index";

// Every system mail ends with the same sign-off (ADR 0029's amendment of 2026-12-02): the closing
// and the name in the text; in the HTML part, rendered from the text, the closing and the logo
// beside the name, or the name alone without a logo.

const LOGO = "https://app.example.test/mail-logo.png";

const mail: SystemMail = {
  to: "ada@example.test",
  subject: "Your <code>",
  text: [
    "Hi,",
    "",
    "Open this link:",
    "https://app.example.test/a?b=1&c=2",
    "",
    "> quoted https://evil.test/",
    "See https://inline.test/ in a sentence.",
    "- A record at _x",
    "  Its value is different.",
  ].join("\n"),
};

describe("signSystemMail", () => {
  it("ends the text with the closing and the name", () => {
    const signed = signSystemMail(mail, LOGO);
    expect(signed.text).toBe(`${mail.text}\n\nThanks,\nCustomer.lite`);
    expect({ to: signed.to, subject: signed.subject }).toEqual({
      to: mail.to,
      subject: mail.subject,
    });
  });

  it("signs the HTML part with the logo beside the name, the logo's alt text the name", () => {
    const html = signSystemMail(mail, LOGO).html!;
    expect(html).toContain(
      `<img src="${LOGO}" width="28" height="28" alt="Customer.lite" style="display:block;border:0;border-radius:6px;">`,
    );
    const end = html.slice(html.lastIndexOf("Thanks,"));
    expect(end.indexOf("<img")).toBeLessThan(end.indexOf(">Customer.lite</td>"));
  });

  it("signs with the name alone when there is no logo", () => {
    const html = signSystemMail(mail, null).html!;
    expect(html).not.toContain("<img");
    expect(html).toContain('<p style="margin:24px 0 8px;">Thanks,</p>');
    expect(html).toContain(">Customer.lite</td>");
  });

  it("renders each paragraph of the text escaped, linking only a URL alone on its line", () => {
    const html = signSystemMail(mail, LOGO).html!;
    expect(html).toContain("<title>Your &lt;code&gt;</title>");
    expect(html).toContain(
      'Open this link:<br><a href="https://app.example.test/a?b=1&amp;c=2">https://app.example.test/a?b=1&amp;c=2</a></p>',
    );
    expect(html).toContain("&gt; quoted https://evil.test/");
    expect(html).toContain("See https://inline.test/ in a sentence.");
    expect(html).not.toContain('href="https://evil.test/');
    expect(html).not.toContain('href="https://inline.test/');
    // Line breaks and indentation are kept in markup every client keeps, Outlook's included.
    expect(html).toContain("- A record at _x<br>&nbsp;&nbsp;Its value is different.");
    expect(html).not.toContain("white-space");
    const paragraphsAndClosing = html.match(/<p /g);
    expect(paragraphsAndClosing).toHaveLength(3 + 1);
  });

  it("splits paragraphs on any run of blank lines, CRLF or not, and drops empty ones", () => {
    const html = signSystemMail(
      { ...mail, text: "One\r\n\r\n\r\nhttps://a.test/x\r\n  \t\nTwo\n\n\n" },
      null,
    ).html!;
    expect(html).toContain(
      '>One</p><p style="margin:0 0 16px;overflow-wrap:anywhere;"><a href="https://a.test/x">',
    );
    expect(html).toContain(">Two</p>");
    expect(html.match(/<p /g)).toHaveLength(3 + 1);
  });

  it("links a mailto: contact address alone on its line, and no other scheme", () => {
    const html = signSystemMail(
      { ...mail, text: "Write to us:\nmailto:help@example.test\n\njavascript:alert(1)" },
      null,
    ).html!;
    expect(html).toContain('<a href="mailto:help@example.test">mailto:help@example.test</a>');
    expect(html).not.toContain('href="javascript:');
  });

  it("sets a code alone on its line large, and quoted lines apart, without colour", () => {
    const html = signSystemMail(
      {
        ...mail,
        text: "Your code:\n\n482913\n\n----- Start -----\n> Body: 123456\n>\n----- End -----",
      },
      null,
    ).html!;
    expect(html).toContain('font-size:28px;font-weight:600;letter-spacing:4px;">482913</p>');
    expect(html).toMatch(
      /border-left:3px solid #8c8c8c;[^"]*">----- Start -----<br>&gt; Body: 123456/,
    );
    // Digits inside a sentence or a quoted line are not a code.
    expect(html.match(/font-size:28px/g)).toHaveLength(1);
  });

  it("keeps the page usable in a dark colour scheme and on a narrow screen", () => {
    const html = signSystemMail(mail, LOGO).html!;
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    // No colour of its own, so a client's dark mode is not fought.
    for (const declaration of ["color:", "background:", "background-color:"]) {
      expect(html).not.toMatch(new RegExp(`[;"]${declaration}`));
    }
    expect(html).toContain("max-width:560px;");
  });

  it("replaces an HTML part given with one rendered from the text", () => {
    const html = signSystemMail({ ...mail, html: "<p>other</p>" }, LOGO).html!;
    expect(html).not.toContain("<p>other</p>");
    expect(html).toContain("Open this link:");
  });
});

describe("signingSystemMailer", () => {
  it("sends each mail signed, and returns the mailer's result", async () => {
    const sent: SystemMail[] = [];
    const result: SystemMailResult = { status: "accepted", providerMessageId: "m" };
    const mailer = signingSystemMailer(
      {
        send: async (m) => {
          sent.push(m);
          return result;
        },
      },
      LOGO,
    );
    expect(await mailer.send(mail)).toBe(result);
    expect(sent).toEqual([signSystemMail(mail, LOGO)]);
  });
});

describe("systemMailTime", () => {
  it("gives a time to the minute in UTC", () => {
    expect(systemMailTime(Date.UTC(2026, 10, 8, 9, 30, 59))).toBe("8 Nov 2026, 09:30 UTC");
    expect(systemMailTime(Date.UTC(2027, 0, 20, 23, 5))).toBe("20 Jan 2027, 23:05 UTC");
  });
});
