// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  billingPageUrl,
  noWorkspaceMail,
  notifyNoOpenWorkspace,
  notifyRenewal,
  renewalNoticeAt,
  type AllowanceInvoice,
  type BillingNotices,
  type ControlPlaneAlert,
  type InvoiceMarks,
  type SubscriptionAllowanceFacts,
  type SystemMail,
  type SystemMailResult,
} from "../src/index";

// The mails about a renewal whose payment fails (ADR 0068, "While a renewal's payment is failing,
// the organization's admins are told"): every admin of the organization is mailed once per
// invoice, at the first failed attempt read while it lends, with the date lending stops at the
// latest, and once when lending on it ends. A mark is taken before the mail, so concurrent reads
// mail once; a mail that reached no admin gives the mark back for a later read. Nothing here
// throws into reconciliation or the minute job, and no log carries an address.

const DAY = 86_400_000;
const JAN = { start: Date.UTC(2027, 0, 20, 9), end: Date.UTC(2027, 1, 20, 9) };
const FEB = { start: JAN.end, end: Date.UTC(2027, 2, 20, 9) };
const WINDOW_END = FEB.start + 17 * DAY;
const ORIGIN = "https://app.example.test";

const invoice = (id: string, change: Partial<AllowanceInvoice> = {}): AllowanceInvoice => ({
  invoiceId: id,
  paidAt: null,
  failedAt: null,
  reversedAt: null,
  lendingWindowEnd: null,
  haltedAt: null,
  plan: { emailsPerMonth: 20_000, interval: "month" },
  subscriptionLine: null,
  upgrade: null,
  ...change,
});

/** A paid January and a February renewal awaiting payment, lending until `WINDOW_END`. */
const facts = (renewal: Partial<AllowanceInvoice> = {}): SubscriptionAllowanceFacts => ({
  billingCycleAnchor: JAN.start,
  endedAt: null,
  invoices: [
    invoice("in_jan", { paidAt: JAN.start, subscriptionLine: JAN }),
    invoice("in_feb", { subscriptionLine: FEB, lendingWindowEnd: WINDOW_END, ...renewal }),
  ],
});

const failed = new Set(["in_feb"]);

describe("which mail a renewal needs", () => {
  it("mails that its payment failed while it lends and an attempt failed, with the date lending stops", () => {
    expect(renewalNoticeAt(facts(), FEB.start + DAY, failed)).toEqual({
      mail: "payment_failed",
      invoiceId: "in_feb",
      lendingEndsAt: WINDOW_END,
      subscriptionEndedAt: null,
    });
    expect(renewalNoticeAt(facts(), FEB.start + DAY, new Set())).toBeNull();
  });

  it("mails that lending ended once it has, whatever the attempts, and nothing once it is paid", () => {
    const ended = {
      mail: "lending_ended",
      invoiceId: "in_feb",
      lendingEndsAt: WINDOW_END,
      subscriptionEndedAt: null,
    };
    expect(renewalNoticeAt(facts(), WINDOW_END, new Set())).toEqual(ended);
    expect(renewalNoticeAt(facts(), WINDOW_END + DAY, failed)).toEqual(ended);
    const voided = facts({ failedAt: FEB.start + 3 * DAY });
    expect(renewalNoticeAt(voided, FEB.start + 3 * DAY, failed)).toEqual({
      ...ended,
      lendingEndsAt: FEB.start + 3 * DAY,
    });
    expect(renewalNoticeAt(facts({ paidAt: FEB.start + DAY }), WINDOW_END, failed)).toBeNull();
  });

  it("mails that lending ended when it ended at its period's end, read at or after that end", () => {
    // A 28-day February with a 28-day window: lending ends where the period does, when the minute
    // job pushes and the period containing its time is already March.
    const feb = { start: Date.UTC(2027, 1, 1, 9), end: Date.UTC(2027, 2, 1, 9) };
    const short: SubscriptionAllowanceFacts = {
      billingCycleAnchor: Date.UTC(2027, 0, 1, 9),
      endedAt: null,
      invoices: [
        invoice("in_jan", {
          paidAt: Date.UTC(2027, 0, 1, 9),
          subscriptionLine: { start: Date.UTC(2027, 0, 1, 9), end: feb.start },
        }),
        invoice("in_feb", { subscriptionLine: feb, lendingWindowEnd: feb.start + 28 * DAY }),
      ],
    };
    const ended = {
      mail: "lending_ended",
      invoiceId: "in_feb",
      lendingEndsAt: feb.end,
      subscriptionEndedAt: null,
    };
    expect(renewalNoticeAt(short, feb.end, new Set())).toEqual(ended);
    expect(renewalNoticeAt(short, feb.end + DAY, failed)).toEqual(ended);
    // Also with March's invoice recorded, and never once it was paid late.
    const march = { start: feb.end, end: Date.UTC(2027, 3, 1, 9) };
    const withMarch = {
      ...short,
      invoices: [...short.invoices, invoice("in_mar", { subscriptionLine: march })],
    };
    expect(renewalNoticeAt(withMarch, feb.end, new Set())).toEqual(ended);
    // Not once March's renewal is paid: a paid allowance applies again.
    const paidMarch = {
      ...short,
      invoices: [
        ...short.invoices,
        invoice("in_mar", { subscriptionLine: march, paidAt: feb.end }),
      ],
    };
    expect(renewalNoticeAt(paidMarch, feb.end + DAY, new Set())).toBeNull();
    const paidLate = {
      ...short,
      invoices: [short.invoices[0]!, { ...short.invoices[1]!, paidAt: feb.end + DAY }],
    };
    expect(renewalNoticeAt(paidLate, feb.end + 2 * DAY, new Set())).toBeNull();
  });

  it("mails that lending ended when first read after its period, but not a whole window later", () => {
    const ended = {
      mail: "lending_ended",
      invoiceId: "in_feb",
      lendingEndsAt: WINDOW_END,
      subscriptionEndedAt: null,
    };
    expect(renewalNoticeAt(facts(), FEB.end + DAY, new Set())).toEqual(ended);
    expect(renewalNoticeAt(facts(), FEB.end + 28 * DAY, new Set())).toBeNull();
  });

  it("mails nothing about a first invoice, a paid period, or an organization with no subscription", () => {
    const first: SubscriptionAllowanceFacts = {
      billingCycleAnchor: JAN.start,
      endedAt: null,
      invoices: [invoice("in_jan", { subscriptionLine: JAN, lendingWindowEnd: JAN.end })],
    };
    expect(renewalNoticeAt(first, JAN.start + DAY, new Set(["in_jan"]))).toBeNull();
    expect(renewalNoticeAt(facts(), JAN.start + DAY, failed)).toBeNull();
    expect(renewalNoticeAt(null, FEB.start, failed)).toBeNull();
  });
});

/**
 * Notices over a directory of each organization's admins, a mailer that answers each address as
 * `answers` says (accepted by default; `throws` throws), marks kept like the store's, and the
 * alerts raised.
 */
function fixture(
  admins: Record<string, string[]>,
  answers: Record<string, SystemMailResult["status"] | "throws"> = {},
) {
  const mails: SystemMail[] = [];
  const alerts: ControlPlaneAlert[] = [];
  const marked = new Map<string, number>();
  const invoices: Record<string, string> = { in_feb: "org_x", in_other: "org_y" };
  const notices: BillingNotices = {
    controlStore: { organizationAdminAddressesOf: async (id) => admins[id] ?? [] },
    mailer: {
      async send(mail) {
        const answer = answers[mail.to] ?? "accepted";
        if (answer === "throws") throw new Error(`could not reach ${mail.to}`);
        // Only the mails that arrived, or may have.
        if (answer !== "rejected") mails.push(mail);
        return answer === "accepted"
          ? { status: "accepted", providerMessageId: "m" }
          : { status: answer, providerReason: "bad_request" };
      },
    },
    appOrigin: ORIGIN,
    alerts: { raise: async (alert) => void alerts.push(alert) },
  };
  const marks: InvoiceMarks = {
    async markInvoiceMail(organizationId, invoiceId, mail, at) {
      const key = `${invoiceId}:${mail}`;
      if (invoices[invoiceId] !== organizationId || marked.has(key)) return false;
      marked.set(key, at);
      return true;
    },
    async releaseInvoiceMail(organizationId, invoiceId, mail, at) {
      const key = `${invoiceId}:${mail}`;
      if (invoices[invoiceId] === organizationId && marked.get(key) === at) marked.delete(key);
    },
  };
  return { notices, marks, mails, alerts, marked };
}

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => vi.restoreAllMocks());

describe("mailing a renewal's notice", () => {
  const AT = FEB.start + DAY;

  it("mails every admin of the organization once per invoice, with the date and the billing page", async () => {
    const f = fixture({ org_x: ["ada@admins.test", "bob@admins.test"], org_y: ["eve@y.test"] });
    const send = () => notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, failed);
    await expect(send()).resolves.toBe("sent");
    await expect(send()).resolves.toBe("not_marked");
    expect(f.mails.map((m) => m.to)).toEqual(["ada@admins.test", "bob@admins.test"]);
    const [mail] = f.mails;
    expect(mail!.subject).toBe("Your Customer.lite renewal payment didn't go through");
    expect(mail!.text).toBe(
      [
        "Hi,",
        "",
        "We couldn't take the payment for your organization's subscription renewal (org_x). Our payment processor will try again.",
        "",
        "Until it's paid, you can keep sending from your plan's allowance. That stops when the payment processor's retries end, and on 9 Mar 2027, 09:00 UTC at the latest.",
        "",
        "To pay it, update your payment method in the customer portal. You'll find the portal on the billing page:",
        `${ORIGIN}/organizations/org_x/billing`,
        "",
        "Adding a card there can pay this invoice right away, even though the portal only mentions future payments.",
        "",
        "Every admin of the organization gets this email.",
      ].join("\n"),
    );
    expect(f.alerts).toEqual([]);
  });

  it("mails the lending-ended notice once, apart from the failed-payment one", async () => {
    const f = fixture({ org_x: ["ada@admins.test"] });
    await notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, failed);
    await expect(
      notifyRenewal(f.notices, f.marks, "org_x", facts(), WINDOW_END, new Set()),
    ).resolves.toBe("sent");
    await expect(
      notifyRenewal(f.notices, f.marks, "org_x", facts(), WINDOW_END + DAY, failed),
    ).resolves.toBe("not_marked");
    expect(f.mails.map((m) => m.subject)).toEqual([
      "Your Customer.lite renewal payment didn't go through",
      "Sending from your plan's allowance has stopped",
    ]);
    expect(f.mails[1]!.text).toContain("wasn't paid by 9 Mar 2027, 09:00 UTC");
    expect(f.mails[1]!.text).toContain(`${ORIGIN}/organizations/org_x/billing`);
  });

  it("sends the admin to the portal while the subscription is in force, and says what the page shows if it ends", async () => {
    const f = fixture({ org_x: ["ada@admins.test"] });
    await notifyRenewal(f.notices, f.marks, "org_x", facts(), WINDOW_END, new Set());
    expect(f.mails[0]!.text).toBe(
      [
        "Hi,",
        "",
        "The renewal invoice for your organization's subscription (org_x) wasn't paid by 9 Mar 2027, 09:00 UTC, so sending from your plan's allowance stopped then.",
        "",
        "Until a paid allowance applies again, mail that needs it waits, or fails if it's transactional, unless credits or another allowance cover it.",
        "",
        "To see the invoice, and pay it if it can still be paid, open the customer portal from the billing page:",
        `${ORIGIN}/organizations/org_x/billing`,
        "",
        "If the subscription has ended by the time you get there, the page will say so and show you how to start a new one.",
        "",
        "Every admin of the organization gets this email.",
      ].join("\n"),
    );
  });

  it("says the subscription ended, and promises no invoice or payment that would bring it back", async () => {
    const f = fixture({ org_x: ["ada@admins.test"] });
    const endedAt = FEB.start + 12 * DAY;
    const ended = { ...facts(), endedAt };
    await notifyRenewal(f.notices, f.marks, "org_x", ended, endedAt + DAY, failed);
    const [mail] = f.mails;
    expect(mail!.subject).toBe("Sending from your plan's allowance has stopped");
    expect(mail!.text).toContain(
      [
        "The subscription ended on 4 Mar 2027, 09:00 UTC. Paying this invoice now won't bring back the subscription or its emails.",
        "",
        "To send from a plan again, start a new subscription from the billing page:",
        `${ORIGIN}/organizations/org_x/billing`,
      ].join("\n"),
    );
    expect(mail!.text).not.toContain("portal");
    expect(mail!.text).not.toContain("See the invoice");
  });

  it("never mails another organization's admins, nor marks another organization's invoice", async () => {
    const f = fixture({ org_x: ["ada@admins.test"], org_y: ["eve@y.test"] });
    // org_y's state names org_x's invoice: the store finds it is not org_y's, and nothing is sent.
    await expect(notifyRenewal(f.notices, f.marks, "org_y", facts(), AT, failed)).resolves.toBe(
      "not_marked",
    );
    expect(f.mails).toEqual([]);
    await notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, failed);
    expect(f.mails.map((m) => m.to)).toEqual(["ada@admins.test"]);
  });

  it("alerts the operator for an organization with no admin to mail, marking nothing", async () => {
    const f = fixture({ org_x: [] });
    await expect(notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, failed)).resolves.toBe(
      "no_admin",
    );
    expect(f.marked.size).toBe(0);
    expect(f.alerts).toEqual([
      expect.objectContaining({
        incident: expect.objectContaining({
          condition: "billing_mail_no_admin",
          organizationId: "org_x",
        }),
      }),
    ]);
  });

  it("gives the mark back when the mail reached no admin, so a later read sends it once", async () => {
    const log = quiet();
    const answers: Record<string, SystemMailResult["status"] | "throws"> = {
      "ada@admins.test": "rejected",
      "bob@admins.test": "throws",
    };
    const f = fixture({ org_x: ["ada@admins.test", "bob@admins.test"] }, answers);
    await expect(notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, failed)).resolves.toBe(
      "not_delivered",
    );
    expect(f.marked.size).toBe(0);
    expect(f.alerts.map((a) => a.incident.condition)).toEqual(["billing_mail_failed"]);
    delete answers["ada@admins.test"];
    delete answers["bob@admins.test"];
    await expect(notifyRenewal(f.notices, f.marks, "org_x", facts(), AT + 1, failed)).resolves.toBe(
      "sent",
    );
    await notifyRenewal(f.notices, f.marks, "org_x", facts(), AT + 2, failed);
    expect(f.mails.map((m) => m.to)).toEqual(["ada@admins.test", "bob@admins.test"]);
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/admins\.test/);
  });

  it("keeps the mark when a mail may have arrived or one admin got it, alerting for the others", async () => {
    quiet();
    const f = fixture(
      { org_x: ["ada@admins.test", "bob@admins.test"] },
      { "bob@admins.test": "rejected" },
    );
    await expect(notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, failed)).resolves.toBe(
      "partly_delivered",
    );
    expect(f.marked.size).toBe(1);
    expect(f.alerts.map((a) => a.incident.condition)).toEqual(["billing_mail_failed"]);
    const unknown = fixture({ org_x: ["ada@admins.test"] }, { "ada@admins.test": "unknown" });
    await notifyRenewal(unknown.notices, unknown.marks, "org_x", facts(), AT, failed);
    expect(unknown.marked.size).toBe(1);
  });

  it("marks, gives back, and alerts the lending-ended mail as it does the failed-payment one", async () => {
    quiet();
    const none = fixture({ org_x: [] });
    await expect(
      notifyRenewal(none.notices, none.marks, "org_x", facts(), WINDOW_END, new Set()),
    ).resolves.toBe("no_admin");
    expect(none.marked.size).toBe(0);
    const answers: Record<string, SystemMailResult["status"] | "throws"> = {
      "ada@admins.test": "rejected",
    };
    const lost = fixture({ org_x: ["ada@admins.test"] }, answers);
    await expect(
      notifyRenewal(lost.notices, lost.marks, "org_x", facts(), WINDOW_END, new Set()),
    ).resolves.toBe("not_delivered");
    expect(lost.marked.size).toBe(0);
    delete answers["ada@admins.test"];
    await expect(
      notifyRenewal(lost.notices, lost.marks, "org_x", facts(), WINDOW_END + 1, new Set()),
    ).resolves.toBe("sent");
    const partly = fixture(
      { org_x: ["ada@admins.test", "bob@admins.test"] },
      { "bob@admins.test": "rejected" },
    );
    await expect(
      notifyRenewal(partly.notices, partly.marks, "org_x", facts(), WINDOW_END, new Set()),
    ).resolves.toBe("partly_delivered");
    expect([...partly.marked.keys()]).toEqual(["in_feb:lending_ended"]);
    expect(partly.alerts.map((a) => a.incident.condition)).toEqual(["billing_mail_failed"]);
  });

  it("never throws: a directory, mark, or alert that fails is logged without an address", async () => {
    const log = quiet();
    const f = fixture({ org_x: ["ada@admins.test"] });
    const broken: BillingNotices = {
      ...f.notices,
      controlStore: {
        organizationAdminAddressesOf: async () => Promise.reject(new Error("ada@admins.test")),
      },
    };
    await expect(notifyRenewal(broken, f.marks, "org_x", facts(), AT, failed)).resolves.toBe(
      "failed",
    );
    // The mark taken before the directory failed is given back, so a later read sends it.
    expect(f.marked.size).toBe(0);
    const marks: InvoiceMarks = { ...f.marks, markInvoiceMail: async () => Promise.reject() };
    await expect(notifyRenewal(f.notices, marks, "org_x", facts(), AT, failed)).resolves.toBe(
      "failed",
    );
    const alerts: BillingNotices = {
      ...f.notices,
      controlStore: { organizationAdminAddressesOf: async () => [] },
      alerts: { raise: async () => Promise.reject(new Error("down")) },
    };
    await expect(notifyRenewal(alerts, f.marks, "org_x", facts(), AT, failed)).resolves.toBe(
      "no_admin",
    );
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/ada@/);
  });

  it("does nothing when no mail is due", async () => {
    const f = fixture({ org_x: ["ada@admins.test"] });
    await expect(
      notifyRenewal(f.notices, f.marks, "org_x", facts(), AT, new Set()),
    ).resolves.toBeNull();
    expect(f.mails).toEqual([]);
  });
});

describe("the mail of an organization left with no workspace", () => {
  it("says the subscription continues until an admin cancels it, and links the billing page", () => {
    const mail = noWorkspaceMail("org_x", ORIGIN);
    expect(mail).toEqual({
      subject: "Your organization has no workspaces left, but its subscription continues",
      text: [
        "Hi,",
        "",
        "The last open workspace in your organization (org_x) has been closed.",
        "",
        "Closing a workspace doesn't cancel the subscription. It keeps renewing and charging until an organization admin cancels it, even though no workspace is using its allowance.",
        "",
        "To cancel it, or to see what it covers, open the billing page:",
        `${ORIGIN}/organizations/org_x/billing`,
        "",
        "Every admin of the organization gets this email.",
      ].join("\n"),
    });
  });

  it("builds the billing page's address from the configured origin", () => {
    expect(billingPageUrl("https://dash.example.test", "org_a b")).toBe(
      "https://dash.example.test/organizations/org_a%20b/billing",
    );
  });
});

describe("telling an organization it has no open workspace", () => {
  /** An organization `org_x` left with no open workspace, its subscription in force, and its mark. */
  function noWorkspace(answer: SystemMailResult["status"]) {
    const f = fixture({ org_x: ["ada@admins.test"] }, { "ada@admins.test": answer });
    let mark: number | null = null;
    const deps = {
      notices: f.notices,
      subscriptions: {
        subscriptionOf: async () => ({
          organizationId: "org_x",
          customerId: "cus_x",
          subscriptionId: "sub_x",
        }),
      },
      noWorkspaceMail: {
        organizationWithNoOpenWorkspace: async () => "org_x",
        claimNoWorkspaceMail: async () => (mark === null ? (mark = 5) : null),
        releaseNoWorkspaceMail: async (_: string, m: number) => {
          if (mark === m) mark = null;
        },
      },
    };
    return { ...f, close: () => notifyNoOpenWorkspace(deps, "wsp_x", 7) };
  }

  /** As `noWorkspace`, with an admin directory that answers `directory()` on each read. */
  function noWorkspaceWithDirectory(directory: () => Promise<string[]>) {
    const t = noWorkspace("accepted");
    t.notices.controlStore = { organizationAdminAddressesOf: directory };
    return t;
  }

  it("gives the mark back when the organization has no admin, so a later close with one mails once", async () => {
    quiet();
    let admins: string[] = [];
    const t = noWorkspaceWithDirectory(async () => admins);
    await expect(t.close()).resolves.toBe("no_admin");
    admins = ["ada@admins.test"];
    await expect(t.close()).resolves.toEqual({ accepted: 1, unknown: 0, rejected: 0 });
    await expect(t.close()).resolves.toBeNull();
    expect(t.mails).toHaveLength(1);
  });

  it("gives the mark back when its admins cannot be read, so a later close mails once", async () => {
    quiet();
    let readable = false;
    const t = noWorkspaceWithDirectory(async () => {
      if (!readable) throw new Error("directory down");
      return ["ada@admins.test"];
    });
    await expect(t.close()).resolves.toBe("not_sent");
    readable = true;
    await expect(t.close()).resolves.toEqual({ accepted: 1, unknown: 0, rejected: 0 });
    await expect(t.close()).resolves.toBeNull();
    expect(t.mails).toHaveLength(1);
  });

  it("does not mail again after a mail that may have arrived, and does after one refused", async () => {
    quiet();
    const unknown = noWorkspace("unknown");
    await expect(unknown.close()).resolves.toEqual({ accepted: 0, unknown: 1, rejected: 0 });
    await expect(unknown.close()).resolves.toBeNull();
    expect(unknown.mails).toHaveLength(1);
    const refused = noWorkspace("rejected");
    await refused.close();
    await expect(refused.close()).resolves.toEqual({ accepted: 0, unknown: 0, rejected: 1 });
  });
});
