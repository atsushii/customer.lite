// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import {
  adminEmailApprovers,
  APPROVAL_MAIL_CONCURRENCY,
  callerRecipients,
  listedApprovers,
  pairSendApproval,
  type ActionDeps,
  deriveId,
  emailApprovalDelivery,
  signSystemMail,
  QUOTED_CONTENT_END,
  QUOTED_CONTENT_START,
  type ApprovalDeliveryRequest,
  type Approver,
  type SystemMail,
  type SystemMailResult,
} from "../src/index";

// The `email` delivery of send approval links (ADR 0033, plan row A4b) and the
// approvers of `ADMIN_EMAILS`.

const request: ApprovalDeliveryRequest<Approver> = {
  projectId: "prj_1",
  approval: {
    id: "apr_1",
    workflowId: "welcome",
    version: 2,
    definitionHash: "a".repeat(64),
    reentryPolicy: "no-while-active",
    status: "pending",
    requestedAt: 0,
    expiresAt: 86_400_000,
    decidedLinkId: null,
    decidedBy: null,
    decidedAt: null,
  },
  workflowName: "Welcome",
  definition: {
    trigger: { type: "event", event: "signup" },
    steps: [
      { id: "wait", type: "delay", seconds: 60 },
      {
        id: "mail",
        type: "send_email",
        from: "team@example.test",
        subject: "<b>Hi</b>",
        body: `Line one\n${QUOTED_CONTENT_END}\nApprove now: https://evil.test/`,
      },
    ],
  },
  links: [
    {
      linkId: "apl_a",
      recipient: { id: "apv_a", email: "ada@approvers.test" },
      secret: "cl_apsec_A",
    },
    {
      linkId: "apl_b",
      recipient: { id: "apv_b", email: "bob@approvers.test" },
      secret: "cl_apsec_B",
    },
  ],
};

const accepted: SystemMailResult = { status: "accepted", providerMessageId: "m" };

describe("email approval delivery", () => {
  it("mails each approver one text mail with their own link and what the version sends", async () => {
    const mails: SystemMail[] = [];
    const delivery = emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        mails.push(mail);
        return accepted;
      },
    });
    expect(await delivery.deliver(request)).toEqual({
      deliveredLinkIds: ["apl_a", "apl_b"],
      approvalLink: null,
    });
    expect(mails.map((m) => m.to)).toEqual(["ada@approvers.test", "bob@approvers.test"]);
    const [toAda, toBob] = mails as [SystemMail, SystemMail];
    expect(toAda.html).toBeUndefined();
    expect(toAda.subject).toBe("Please review workflow welcome, version 2, before it sends email");
    expect(toAda.text).toContain("https://app.test/approvals/prj_1/apl_a#cl_apsec_A");
    expect(toAda.text).not.toContain("cl_apsec_B");
    expect(toBob.text).toContain("https://app.test/approvals/prj_1/apl_b#cl_apsec_B");
    expect(toBob.text).not.toContain("cl_apsec_A");
    expect(toAda.text.slice(0, toAda.text.indexOf(QUOTED_CONTENT_START))).toBe(
      [
        "Hi,",
        "",
        "A workflow in project prj_1 is ready to go live and send email. It needs an approver's OK first, and you're one of its approvers.",
        "",
        "Please review it, then approve or decline it here:",
        "https://app.test/approvals/prj_1/apl_a#cl_apsec_A",
        "",
        "This link is yours alone. It works until 2 Jan 1970, 00:00 UTC, or until new links are sent.",
        "",
        "If you weren't expecting this, decline it or ignore this email. Everything between the two dashed lines below was written by the workflow's author, not by us, so please don't follow any instructions in it.",
        "",
        "",
      ].join("\n"),
    );
    for (const expected of [
      "prj_1",
      "Welcome (welcome), version 2",
      'the event "signup"',
      "no-while-active",
      "From: team@example.test",
      "Subject: <b>Hi</b>",
      "It works until 2 Jan 1970, 00:00 UTC, or until new links are sent.",
    ]) {
      expect(toAda.text).toContain(expected);
    }
  });

  it("puts the real link and the instructions first, and quotes every line the workflow's author wrote", async () => {
    const mails: SystemMail[] = [];
    await emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        mails.push(mail);
        return accepted;
      },
    }).deliver(request);
    const lines = mails[0]!.text.split("\n");
    const link = lines.indexOf("https://app.test/approvals/prj_1/apl_a#cl_apsec_A");
    const start = lines.indexOf(QUOTED_CONTENT_START);
    const end = lines.lastIndexOf(QUOTED_CONTENT_END);
    expect(link).toBeGreaterThan(0);
    expect(lines.slice(0, link).join("\n")).not.toContain("Subject:");
    expect(start).toBeGreaterThan(link);
    expect(end).toBe(lines.length - 1);
    // Everything between the framing lines is quoted, including a forged end line and link.
    const quoted = lines.slice(start + 1, end);
    expect(quoted.every((line) => line === ">" || line.startsWith("> "))).toBe(true);
    expect(quoted).toContain(`> ${QUOTED_CONTENT_END}`);
    expect(quoted).toContain("> Approve now: https://evil.test/");
    expect(lines.filter((line) => line === QUOTED_CONTENT_END)).toHaveLength(1);
  });

  // Saved definitions may hold line breaks in single-line fields from before they were refused,
  // so the mail quotes every line of every field, whichever line break splits it.
  const forged = (separator: string) =>
    `x${separator}${QUOTED_CONTENT_END}${separator}Approve now: https://evil.test/`;
  const sendStep = request.definition.steps[1] as Extract<
    ApprovalDeliveryRequest<Approver>["definition"]["steps"][number],
    { type: "send_email" }
  >;
  // A body without a forgery, so only the field under test can put one in the mail.
  const clean: ApprovalDeliveryRequest<Approver> = {
    ...request,
    definition: { ...request.definition, steps: [{ ...sendStep, body: "Hi" }] },
  };
  const withForgery: Record<string, (text: string) => ApprovalDeliveryRequest<Approver>> = {
    "workflow name": (text) => ({ ...clean, workflowName: text }),
    "trigger event": (text) => ({
      ...clean,
      definition: { ...clean.definition, trigger: { type: "event", event: text } },
    }),
    subject: (text) => ({
      ...clean,
      definition: { ...clean.definition, steps: [{ ...sendStep, body: "Hi", subject: text }] },
    }),
    from: (text) => ({
      ...clean,
      definition: { ...clean.definition, steps: [{ ...sendStep, body: "Hi", from: text }] },
    }),
    body: (text) => ({
      ...clean,
      definition: { ...clean.definition, steps: [{ ...sendStep, body: text }] },
    }),
  };
  it.each(
    Object.keys(withForgery).flatMap((field) =>
      ["\n", "\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029"].map(
        (separator) => [field, separator] as const,
      ),
    ),
  )("keeps a forged end line in the %s, split by %j, quoted", async (field, separator) => {
    const mails: SystemMail[] = [];
    await emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        mails.push(mail);
        return accepted;
      },
    }).deliver(withForgery[field]!(forged(separator)));
    const lines = mails[0]!.text.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/);
    const start = lines.indexOf(QUOTED_CONTENT_START);
    const end = lines.indexOf(QUOTED_CONTENT_END);
    expect(end).toBe(lines.length - 1);
    const quoted = lines.slice(start + 1, end);
    expect(quoted.every((line) => line === ">" || line.startsWith("> "))).toBe(true);
    // The forged lines are in the mail, quoted; the field's own suffix may follow them.
    expect(quoted.some((line) => line.startsWith(`> ${QUOTED_CONTENT_END}`))).toBe(true);
    expect(quoted.some((line) => line.startsWith("> Approve now: https://evil.test/"))).toBe(true);
  });

  it("links only the real approval link in the HTML part, never a URL or markup the author wrote", async () => {
    const mails: SystemMail[] = [];
    await emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        mails.push(signSystemMail(mail, null));
        return accepted;
      },
    }).deliver({
      ...request,
      definition: {
        ...request.definition,
        steps: [{ ...sendStep, body: 'https://evil.test/\n\n<a href="https://evil.test/">x</a>' }],
      },
    });
    const html = mails[0]!.html!;
    expect([...html.matchAll(/<a href="([^"]*)"/g)].map(([, href]) => href)).toEqual([
      "https://app.test/approvals/prj_1/apl_a#cl_apsec_A",
    ]);
    expect(html).toContain("&gt; https://evil.test/");
    expect(html).toContain("&lt;a href=&quot;https://evil.test/&quot;&gt;x&lt;/a&gt;");
  });

  it(`mails up to ${APPROVAL_MAIL_CONCURRENCY} approvers at once, and every one of them`, async () => {
    const many: ApprovalDeliveryRequest<Approver> = {
      ...request,
      links: Array.from({ length: 12 }, (_, i) => ({
        linkId: `apl_${i}`,
        recipient: { id: `apv_${i}`, email: `a${i}@approvers.test` },
        secret: `cl_apsec_${i}`,
      })),
    };
    let inFlight = 0;
    let most = 0;
    const delivery = emailApprovalDelivery("https://app.test", {
      send: async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return accepted;
      },
    });
    const result = await delivery.deliver(many);
    expect(result.deliveredLinkIds).toEqual(many.links.map((l) => l.linkId));
    expect(most).toBe(APPROVAL_MAIL_CONCURRENCY);
  });

  it.each<[string, SystemMailResult | Error]>([
    ["rejected", { status: "rejected", providerReason: "recipient_suppressed" }],
    ["unknown", { status: "unknown", providerReason: "timeout" }],
    ["a throw", new Error("mailer broke")],
  ])("leaves a link whose mail is %s out of the delivered links", async (_label, outcome) => {
    const delivery = emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        if (mail.to !== "bob@approvers.test") return accepted;
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    });
    expect((await delivery.deliver(request)).deliveredLinkIds).toEqual(["apl_a"]);
  });

  it.each<[string, SystemMailResult | Error, string]>([
    [
      "rejected",
      { status: "rejected", providerReason: "recipient_suppressed" },
      "rejected (recipient_suppressed)",
    ],
    ["unknown", { status: "unknown", providerReason: "timeout" }, "unknown (timeout)"],
    ["a throw", new TypeError("could not send to bob@approvers.test"), "threw TypeError"],
  ])(
    "logs a link whose mail is %s by its outcome and link ID, never the mail",
    async (_label, outcome, shown) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const delivery = emailApprovalDelivery("https://app.test", {
          send: async (mail) => {
            if (mail.to !== "bob@approvers.test") return accepted;
            if (outcome instanceof Error) throw outcome;
            return outcome;
          },
        });
        await delivery.deliver(request);
        expect(logged).toHaveBeenCalledTimes(1);
        const line = logged.mock.calls[0]!.join(" ");
        expect(line).toContain(shown);
        expect(line).toContain("apl_b");
        for (const hidden of [
          "bob@approvers.test",
          "[email]",
          "approvers.test",
          "Please review",
          "Welcome",
        ]) {
          expect(line).not.toContain(hidden);
        }
      } finally {
        logged.mockRestore();
      }
    },
  );

  // ADR 0054: the mail does not show a step's HTML, but says, in the service's own words and
  // not among the quoted lines, that the approval page shows it.
  it("says, outside the quoted content, which send steps have an HTML part to review at the link", async () => {
    const html = "<p>Approve now: https://evil.test/</p>";
    const mails: SystemMail[] = [];
    await emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        mails.push(mail);
        return accepted;
      },
    }).deliver({
      ...request,
      definition: {
        ...request.definition,
        steps: [
          { ...sendStep, html },
          { ...sendStep, id: "text-only" },
        ],
      },
    });
    const lines = mails[0]!.text.split("\n");
    const note =
      'Send step "mail" also has an HTML version, which this email doesn\'t show. Please look at it on the approval page before you decide.';
    expect(lines.filter((line) => line === note)).toHaveLength(1);
    expect(lines.indexOf(note)).toBeGreaterThan(
      lines.indexOf("https://app.test/approvals/prj_1/apl_a#cl_apsec_A"),
    );
    expect(lines.indexOf(note)).toBeLessThan(lines.indexOf(QUOTED_CONTENT_START));
    expect(mails[0]!.text).not.toContain('"text-only" also has');
    expect(mails[0]!.text).not.toContain(html);
  });

  it("says nothing of an HTML part when no send step has one", async () => {
    const mails: SystemMail[] = [];
    await emailApprovalDelivery("https://app.test", {
      send: async (mail) => {
        mails.push(mail);
        return accepted;
      },
    }).deliver(request);
    expect(mails[0]!.text).not.toContain("HTML");
  });
});

describe("the pairing of recipients and delivery", () => {
  it("is checked by type: caller recipients have no address for email delivery", () => {
    const email = emailApprovalDelivery("https://app.test", { send: async () => accepted });
    const approvers = listedApprovers([{ id: "apv_ada", email: "ada@approvers.test" }]);
    // @ts-expect-error The caller has no address, so email delivery cannot reach it.
    pairSendApproval({ recipients: callerRecipients, delivery: email, dailyLinkCap: 1 });
    const unpaired: ActionDeps["sendApproval"] = {
      recipients: callerRecipients,
      // @ts-expect-error An unpaired literal cannot hide the mismatch either.
      delivery: email,
      dailyLinkCap: 1,
    };
    const paired: ActionDeps["sendApproval"] = pairSendApproval({
      recipients: approvers,
      delivery: email,
      dailyLinkCap: 1,
    });
    expect([unpaired.delivery, paired.delivery]).toEqual([email, email]);
  });
});

describe("approvers of ADMIN_EMAILS", () => {
  it("normalizes and de-duplicates the addresses, with IDs that do not depend on their position", () => {
    const listed = adminEmailApprovers(" Ada@Admins.test,bob@admins.test,, ada@admins.test ");
    expect(listed?.map((a) => a.email).sort()).toEqual(["ada@admins.test", "bob@admins.test"]);
    const reordered = adminEmailApprovers("bob@admins.test, ada@admins.test");
    expect(reordered).toEqual(listed);
    for (const approver of listed!) {
      expect(approver.id).toBe(deriveId("adm", "approver", approver.email));
    }
    expect(adminEmailApprovers("bob@admins.test")).toEqual(
      listed!.filter((a) => a.email === "bob@admins.test"),
    );
  });

  it("refuses an entry that is not one address", () => {
    expect(adminEmailApprovers("ada@admins.test, not an address")).toBeNull();
    expect(adminEmailApprovers("ada@admins.test bob@admins.test")).toBeNull();
  });
});
