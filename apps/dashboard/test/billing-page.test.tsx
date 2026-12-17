// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Billing,
  BillingClient,
  HistoryEntry,
  Subscription,
  UnpaidInvoice,
} from "../src/billing/billing-client";
import {
  BillingError,
  createFakeBillingClient,
  FAKE_PLANS,
} from "../src/billing/fake-billing-client";
import { createApiBillingClient } from "../src/billing/api-billing-client";
import type {
  Organization,
  Workspace,
  WorkspacesClient,
} from "../src/workspaces/workspaces-client";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import {
  deferred,
  leaveThenAnswer,
  renderAt,
  stubBilling,
  stubWorkspaces,
  TEST_WORKSPACE,
} from "./render";

// The Billing page (ADR 0068): an organization admin's plan, this period's emails and credits,
// plan changes, the customer portal, and the billing history. Anyone else is told who can.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const ORGANIZATION: Organization = {
  id: "org_1",
  name: "Acme Inc",
  createdAt: 0,
  workspaces: [{ id: TEST_WORKSPACE.id, name: TEST_WORKSPACE.name, closed: false }],
};
const [SMALL, MEDIUM, LARGE] = FAKE_PLANS as [
  (typeof FAKE_PLANS)[0],
  (typeof FAKE_PLANS)[0],
  (typeof FAKE_PLANS)[0],
];
// Around now, which the page reads, so no date here comes to pass.
const RENEWS = Date.now() + 19 * 86_400_000;
const START = RENEWS - 30 * 86_400_000;

const SUBSCRIPTION: Subscription = {
  status: "active",
  plan: { ...MEDIUM },
  renewsAt: RENEWS,
  endsAtRenewal: false,
  endedAt: null,
  scheduledChange: null,
  awaitingPayment: false,
  failingRenewal: null,
  unpaidInvoices: [],
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A renewal awaiting payment, an hour into its period. */
const renewal = (change: Partial<UnpaidInvoice> = {}): UnpaidInvoice => ({
  kind: "renewal",
  status: "draft",
  paymentFailed: false,
  periodStart: Date.now() - HOUR,
  ...change,
});

/** The balance while the period from `start` is paid or lent, until `end`. */
const balanceOf = (start: number, end = start + 30 * DAY): Billing["balance"] => ({
  allowance: { source: "paid", emails: 20_000, left: 15_000, start, end },
  creditsLeft: 0,
});

/** The credit pack the installation sells: example values, as the API answers them. */
const PACK = { credits: 10_000, maxPacks: 10, expiryDays: 180 };

const panelOf = () => screen.findByRole("region", { name: "A payment needs you" });

function billingWith(
  subscription: Partial<Subscription> = {},
  rest: Partial<Billing> = {},
): Billing {
  return {
    organizationId: ORGANIZATION.id,
    standing: "subscribed",
    workspaces: 1,
    pendingCheckout: null,
    subscription: { ...SUBSCRIPTION, ...subscription },
    balance: {
      allowance: { source: "paid", emails: 20_000, left: 15_000, start: START, end: RENEWS },
      creditsLeft: 300,
    },
    creditPack: PACK,
    ...rest,
  };
}

/** The clients where the user administers the test workspace's organization. */
function asAdmin(
  billing: Partial<BillingClient> = {},
  workspaces: Partial<WorkspacesClient> = {},
): { billing: BillingClient; workspaces: WorkspacesClient } {
  return {
    billing: stubBilling({
      getBilling: () => Promise.resolve(billingWith()),
      listPlans: () => Promise.resolve([...FAKE_PLANS]),
      listHistory: () => Promise.resolve([]),
      ...billing,
    }),
    workspaces: stubWorkspaces({
      listOrganizations: () => Promise.resolve([ORGANIZATION]),
      ...workspaces,
    }),
  };
}

/** The fake billing with the organization subscribed to `plan`, as after a paid Checkout. */
async function subscribedFake(plan = MEDIUM): Promise<BillingClient> {
  const fake = createFakeBillingClient({
    listOrganizations: () => Promise.resolve([ORGANIZATION]),
    paymentDelayMs: 0,
  });
  await fake.startCheckout(ORGANIZATION.id, plan.emailsPerMonth);
  await fake.getBilling(ORGANIZATION.id);
  return fake;
}

/** The page once its billing is read, and it listens for the way back to the tab. */
async function ready(): Promise<HTMLElement> {
  const plan = await screen.findByRole("list", { name: "Plan" });
  await act(async () => {});
  return plan;
}

const BETA_WORKSPACE: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Beta" };
/** An organization the user administers that does not hold the current workspace. */
const BETA: Organization = {
  id: "org_2",
  name: "Beta Labs",
  createdAt: 1,
  workspaces: [{ id: BETA_WORKSPACE.id, name: BETA_WORKSPACE.name, closed: false }],
};

const QUOTE = {
  quoteId: "quo_1",
  plan: { ...LARGE },
  amountDueCents: 1_100,
  currency: "usd" as const,
  emailsAdded: 15_000,
  effectiveAt: START,
  expiresAt: START + 30 * 60_000,
};

async function openQuote(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("radio", { name: /50,000 emails a month/ }));
  await userEvent.click(screen.getByRole("button", { name: "Preview the upgrade" }));
  return screen.findByRole("region", { name: "Upgrade to 50,000 emails a month" });
}

describe("the Billing page", () => {
  it("shows the plan, this period's emails, the credits and the history", async () => {
    renderAt("/billing", {
      ...asAdmin({
        listHistory: () =>
          Promise.resolve([
            {
              action: "checkout_started",
              at: START,
              by: { userId: "u_1", email: "owner@example.test" },
            },
            { action: "portal_opened", at: START + 1, by: null },
          ]),
      }),
    });
    const plan = await ready();
    expect(within(plan).getByText("20,000 emails a month, $18 a month")).toBeTruthy();
    expect(within(plan).getByText("Active")).toBeTruthy();
    // The header names the organization and the workspaces its plan covers.
    expect(screen.getByText(/Its plan covers/)).toHaveTextContent(
      "Organization Acme Inc. Its plan covers Acme.",
    );
    const period = screen.getByRole("list", { name: "This period" });
    expect(within(period).getByText("5,000 of 20,000")).toBeTruthy();
    expect(within(period).getByText("15,000")).toBeTruthy();
    expect(within(period).getByText("300")).toBeTruthy();
    const history = screen.getByRole("table", { name: "Billing history" });
    expect(within(history).getByText("Started a checkout")).toBeTruthy();
    expect(within(history).getByText("owner@example.test")).toBeTruthy();
    expect(within(history).getByText("A deleted user")).toBeTruthy();
  });

  it("reads plainly when the organization has its one workspace's name", async () => {
    renderAt(
      "/billing",
      asAdmin(
        {},
        { listOrganizations: () => Promise.resolve([{ ...ORGANIZATION, name: "Acme" }]) },
      ),
    );
    await ready();
    expect(screen.getByText(/Its plan covers/)).toHaveTextContent(
      "Organization Acme. Its plan covers Acme.",
    );
    expect(screen.queryByText(/pays for/)).toBeNull();
  });

  it("shows the organization the return address names, then drops the address's parameters", async () => {
    const getBilling = vi.fn((id: string) =>
      Promise.resolve(billingWith({}, { organizationId: id })),
    );
    const view = renderAt(
      "/billing?organization=org_2&checkout=completed",
      asAdmin({ getBilling }, { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) }),
    );
    await ready();
    expect(getBilling).toHaveBeenCalledWith("org_2");
    expect(screen.getByText(/Its plan covers/)).toHaveTextContent("Beta");
    expect(await screen.findByText("Your subscription is active. Thank you.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to the Overview" }).getAttribute("href")).toBe("/");
    await waitFor(() => expect(view.location()).toBe("/billing"));
  });

  it("says a completed return is not confirmed yet while the organization is not subscribed", async () => {
    let standing: Billing["standing"] = "none";
    const getBilling = vi.fn((id: string) =>
      Promise.resolve(
        id === "org_2"
          ? billingWith({}, { organizationId: id, standing, subscription: null })
          : billingWith(),
      ),
    );
    renderAt(
      "/billing?organization=org_2&checkout=completed",
      asAdmin({ getBilling }, { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) }),
    );
    expect(await screen.findByText(/Your payment is not confirmed yet/)).toBeTruthy();
    expect(screen.queryByText(/Your subscription is active/)).toBeNull();
    standing = "subscribed";
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Your subscription is active. Thank you.")).toBeTruthy();
  });

  it("says no return over a read that failed", async () => {
    renderAt(
      "/billing?organization=org_2&checkout=completed",
      asAdmin(
        {
          getBilling: (id) =>
            id === "org_2"
              ? Promise.reject(new TypeError("offline"))
              : Promise.resolve(billingWith()),
        },
        { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) },
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The dashboard could not reach the server.",
    );
    expect(screen.queryByText(/Your subscription is active/)).toBeNull();
  });

  it("says nothing was charged after a canceled credit checkout", async () => {
    renderAt("/billing?organization=org_1&credits=canceled", asAdmin());
    expect(
      await screen.findByText("You left the checkout before paying. Nothing was charged."),
    ).toBeTruthy();
  });

  it("opens an organization's billing address on the page, for that organization", async () => {
    const getBilling = vi.fn((id: string) =>
      Promise.resolve(billingWith({}, { organizationId: id })),
    );
    renderAt(
      "/organizations/org_2/billing",
      asAdmin({ getBilling }, { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) }),
    );
    await ready();
    expect(getBilling).toHaveBeenCalledWith("org_2");
  });

  it("keeps the organization of the workspace switched to, whatever the address named", async () => {
    const user = userEvent.setup();
    const getBilling = vi.fn((id: string) =>
      Promise.resolve(billingWith({}, { organizationId: id })),
    );
    renderAt(
      "/billing?organization=org_1",
      asAdmin(
        { getBilling },
        {
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, BETA_WORKSPACE]),
          listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]),
        },
      ),
    );
    await ready();
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: /Beta/ }));
    await waitFor(() => expect(screen.getByText(/Its plan covers/)).toHaveTextContent("Beta"));
    expect(getBilling).toHaveBeenLastCalledWith("org_2");
  });

  it("drops what an action answers once the workspace changed", async () => {
    const user = userEvent.setup();
    const confirm = deferred<{ paymentStatus: "paid"; paymentUrl: null }>();
    renderAt(
      "/billing",
      asAdmin(
        {
          getBilling: (id) => Promise.resolve(billingWith({}, { organizationId: id })),
          previewUpgrade: () => Promise.resolve(QUOTE),
          confirmUpgrade: () => confirm.promise,
        },
        {
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, BETA_WORKSPACE]),
          listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]),
        },
      ),
    );
    await ready();
    const quote = await openQuote();
    await user.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: /Beta/ }));
    await waitFor(() => expect(screen.getByText(/Its plan covers/)).toHaveTextContent("Beta"));
    await act(async () => confirm.resolve({ paymentStatus: "paid", paymentUrl: null }));
    expect(screen.queryByText(/The upgrade to .* is paid/)).toBeNull();
    expect(screen.getByText(/Its plan covers/)).toHaveTextContent("Beta");
  });

  it("tells a user who is not the organization's admin who manages its billing", async () => {
    const getBilling = vi.fn(() => Promise.resolve(billingWith()));
    renderAt("/billing", {
      billing: stubBilling({ getBilling }),
      workspaces: stubWorkspaces({ listOrganizations: () => Promise.resolve([]) }),
    });
    expect(await screen.findByText(/is managed by its admins/)).toBeTruthy();
    expect(getBilling).not.toHaveBeenCalled();
  });

  it("tells a user the address's organization is not theirs", async () => {
    renderAt("/billing?organization=org_9", asAdmin());
    expect(await screen.findByText(/You are not an admin of that organization/)).toBeTruthy();
  });

  it("takes a refused billing read for not being an admin", async () => {
    renderAt(
      "/billing?organization=org_2",
      asAdmin(
        {
          getBilling: (id) =>
            id === "org_2"
              ? Promise.reject(new BillingError("not_found"))
              : Promise.resolve(billingWith()),
        },
        { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) },
      ),
    );
    expect(await screen.findByText(/You are not an admin of that organization/)).toBeTruthy();
  });

  it("says when nothing is sold here", async () => {
    renderAt("/billing", {
      billing: stubBilling(),
      workspaces: stubWorkspaces({ listOrganizations: () => Promise.resolve([ORGANIZATION]) }),
    });
    expect(await screen.findByText(/This installation sells no plans/)).toBeTruthy();
  });

  it("offers Try again when the billing cannot be read", async () => {
    let fail = true;
    renderAt(
      "/billing?organization=org_2",
      asAdmin(
        {
          getBilling: (id) =>
            id === "org_2" && fail
              ? Promise.reject(new TypeError("offline"))
              : Promise.resolve(billingWith({}, { organizationId: id })),
        },
        { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) },
      ),
    );
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("The dashboard could not reach the server.")).toBeTruthy();
    fail = false;
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await ready()).toBeTruthy();
  });

  it("still shows the plan when the plans, the balance or the history cannot be read", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () => Promise.resolve(billingWith({}, { balance: null })),
        listPlans: () => Promise.reject(new BillingError("payment_processor_failed")),
        listHistory: () => Promise.reject(new TypeError("offline")),
      }),
    );
    await ready();
    expect(screen.getByText(/This period's emails could not be read/)).toBeTruthy();
    expect(screen.getByText(/The plans could not be read just now/)).toBeTruthy();
    expect(screen.getByText(/The history could not be read just now/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open the billing portal" })).toBeTruthy();
  });

  it("says an ended period is the last one", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              {},
              {
                balance: {
                  allowance: { source: "paid", emails: 20_000, left: 0, start: 0, end: 1 },
                  creditsLeft: 0,
                },
              },
            ),
          ),
      }),
    );
    await ready();
    const period = screen.getByRole("list", { name: "This period" });
    // An ended period counts nothing left, so its use is not said: only its dates.
    expect(within(period).getByText("Last period")).toBeTruthy();
    expect(within(period).queryByText("Used")).toBeNull();
    expect(within(period).queryByText("Left")).toBeNull();
  });

  it("says a period not yet begun is the next one", async () => {
    const later = Date.now() + 86_400_000;
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              {},
              {
                balance: {
                  allowance: {
                    source: "paid",
                    emails: 20_000,
                    left: 0,
                    start: later,
                    end: later + 1,
                  },
                  creditsLeft: 0,
                },
              },
            ),
          ),
      }),
    );
    await ready();
    const period = screen.getByRole("list", { name: "This period" });
    expect(within(period).getByText("Next period")).toBeTruthy();
    expect(within(period).queryByText("Used")).toBeNull();
  });

  it("says where to go for an organization with no subscription", async () => {
    renderAt(
      "/billing?organization=org_2",
      asAdmin(
        {
          getBilling: (id) =>
            Promise.resolve(
              id === "org_2"
                ? billingWith({}, { organizationId: id, standing: "none", subscription: null })
                : billingWith(),
            ),
        },
        { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) },
      ),
    );
    expect(
      await screen.findByText(/has no subscription\. Open one of its workspaces/),
    ).toBeTruthy();
  });

  it("says why a plan no longer on offer cannot change here", async () => {
    renderAt(
      "/billing",
      asAdmin({ getBilling: () => Promise.resolve(billingWith({ plan: null })) }),
    );
    await ready();
    expect(screen.getByText(/The current plan is no longer on offer/)).toBeTruthy();
  });

  it("puts a payment that waits on the admin first, with the portal", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith({
              status: "payment_due",
              awaitingPayment: true,
              failingRenewal: { lendingEndsAt: Date.now() + DAY },
              unpaidInvoices: [renewal({ status: "open", paymentFailed: true })],
            }),
          ),
      }),
    );
    const panel = await panelOf();
    expect(panel).toHaveTextContent(
      /The renewal's payment failed and is tried again\. You can send from the plan's emails until .+ at the latest\./,
    );
    // The portal's form to add a card speaks of future payments only, yet it paid the invoice.
    expect(panel).toHaveTextContent(
      "Pay the invoice in the billing portal, or add a card there: adding one can pay the open invoice right away, though the portal mentions only future payments.",
    );
    expect(within(panel).getByRole("button", { name: "Open the billing portal" })).toBeTruthy();
    expect(screen.getByText(/The plan can change once the payment due is made/)).toBeTruthy();
  });

  it("says a renewal in progress needs nothing, and that its emails can already be sent", async () => {
    const started = Date.now() - HOUR;
    for (const status of ["draft", "open"] as const) {
      const { unmount } = renderAt(
        "/billing",
        asAdmin({
          getBilling: () =>
            Promise.resolve(
              billingWith(
                {
                  awaitingPayment: true,
                  unpaidInvoices: [renewal({ status, periodStart: started })],
                },
                { balance: balanceOf(started) },
              ),
            ),
        }),
      );
      await ready();
      expect(screen.queryByRole("region", { name: "A payment needs you" })).toBeNull();
      expect(screen.getByText(/The renewal's payment is being collected/)).toHaveTextContent(
        "The renewal's payment is being collected, usually within a few hours. Its emails can already be sent. Nothing is needed from you unless your bank asks you to confirm the payment, in the billing portal.",
      );
      expect(screen.getByRole("button", { name: "Open the billing portal" })).toBeTruthy();
      expect(
        screen.getByText("The plan can change once the renewal's payment is confirmed."),
      ).toBeTruthy();
      unmount();
    }
  });

  it("does not say a renewal's emails can be sent when the budget holds only the period before", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              { awaitingPayment: true, unpaidInvoices: [renewal()] },
              { balance: balanceOf(Date.now() - 31 * DAY, Date.now() - HOUR) },
            ),
          ),
      }),
    );
    await ready();
    expect(screen.getByText(/The renewal's payment is being collected/)).not.toHaveTextContent(
      "can already be sent",
    );
  });

  it("asks for a renewal's payment that is not confirmed a day into its period", async () => {
    const started = Date.now() - DAY - 1;
    const show = (balance: Billing["balance"]) =>
      renderAt(
        "/billing",
        asAdmin({
          getBilling: () =>
            Promise.resolve(
              billingWith(
                {
                  awaitingPayment: true,
                  unpaidInvoices: [renewal({ status: "open", periodStart: started })],
                },
                { balance },
              ),
            ),
        }),
      );
    const { unmount } = show(balanceOf(started));
    expect(await panelOf()).toHaveTextContent(
      "The renewal's invoice is not paid yet: your bank may ask you to confirm the payment. Its emails can be sent meanwhile, for a limited time.",
    );
    unmount();
    show(balanceOf(started - 30 * DAY, started));
    expect(await panelOf()).toHaveTextContent(
      "The renewal's invoice is not paid yet: your bank may ask you to confirm the payment. The plan's emails are added once it is paid.",
    );
  });

  it("says sending has stopped once a failing renewal no longer lends, unless a paid period applies", async () => {
    const failing = {
      status: "unpaid" as const,
      awaitingPayment: true,
      failingRenewal: { lendingEndsAt: Date.now() - HOUR },
      unpaidInvoices: [renewal({ status: "open", paymentFailed: true })],
    };
    const ended = { balance: balanceOf(Date.now() - 18 * DAY, Date.now() - HOUR) };
    const { unmount } = renderAt(
      "/billing",
      asAdmin({ getBilling: () => Promise.resolve(billingWith(failing, ended)) }),
    );
    expect(await panelOf()).toHaveTextContent(
      "The renewal's payment failed and is not tried again by itself. Sending from the plan's emails has stopped until it is paid.",
    );
    expect(screen.getByText(/The last period has ended/)).toHaveTextContent(
      "The last period has ended; the plan's emails are added once the renewal is paid.",
    );
    unmount();
    renderAt("/billing", asAdmin({ getBilling: () => Promise.resolve(billingWith(failing)) }));
    expect(await panelOf()).not.toHaveTextContent("has stopped");
  });

  const failing = (change: Partial<Subscription> = {}, rest: Partial<Billing> = {}) =>
    billingWith(
      {
        status: "payment_due",
        awaitingPayment: true,
        failingRenewal: { lendingEndsAt: Date.now() - HOUR },
        unpaidInvoices: [renewal({ status: "open", paymentFailed: true })],
        ...change,
      },
      { balance: balanceOf(Date.now() - 18 * DAY, Date.now() - HOUR), ...rest },
    );
  it.each([
    [
      "lent nothing",
      failing({ failingRenewal: { lendingEndsAt: null } }),
      "The renewal's payment failed and is tried again. Sending from the plan's emails has stopped until it is paid.",
    ],
    [
      "paused, so nothing tries it again",
      failing({ status: "paused" }),
      "The renewal's payment failed. Sending from the plan's emails has stopped until it is paid.",
    ],
    [
      "a later renewal waits too, so paying this one may add nothing",
      failing({
        status: "unpaid",
        unpaidInvoices: [
          renewal({ status: "open", paymentFailed: true, periodStart: Date.now() - 31 * DAY }),
          renewal(),
        ],
      }),
      "is not tried again by itself. Sending from the plan's emails has stopped. Pay the invoice",
    ],
    [
      "the balance was not read, so nothing is said of it",
      failing({}, { balance: null }),
      "The renewal's payment failed and is tried again. Pay the invoice",
    ],
  ])("says of a failing renewal: %s", async (_, billing, text) => {
    renderAt("/billing", asAdmin({ getBilling: () => Promise.resolve(billing) }));
    expect(await panelOf()).toHaveTextContent(text);
  });

  it("says nothing of a renewal's emails when the balance was not read", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              {
                awaitingPayment: true,
                unpaidInvoices: [renewal({ status: "open", periodStart: Date.now() - 2 * DAY })],
              },
              { balance: null },
            ),
          ),
      }),
    );
    expect(await panelOf()).toHaveTextContent(
      "your bank may ask you to confirm the payment. Pay the invoice in the billing portal.",
    );
  });

  it("asks for no payment of a renewal's invoice that is not issued, however late", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              {
                awaitingPayment: true,
                unpaidInvoices: [renewal({ periodStart: Date.now() - 2 * DAY })],
              },
              { balance: balanceOf(Date.now() - 2 * DAY) },
            ),
          ),
      }),
    );
    await ready();
    expect(screen.queryByRole("region", { name: "A payment needs you" })).toBeNull();
    expect(screen.getByText(/not issued yet/)).toHaveTextContent(
      "The renewal's invoice is not issued yet, so there is nothing to pay. Its emails can already be sent.",
    );
  });

  it("says an invoice of another kind waits, and to pay only one that is issued", async () => {
    const other = (status: UnpaidInvoice["status"]) =>
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith({
              awaitingPayment: true,
              unpaidInvoices: [renewal({ kind: "other", status, periodStart: null })],
            }),
          ),
      });
    const { unmount } = renderAt("/billing", other("open"));
    expect(await panelOf()).toHaveTextContent(
      "An invoice waits for payment. Pay the invoice in the billing portal.",
    );
    unmount();
    renderAt("/billing", other("draft"));
    expect(await panelOf()).not.toHaveTextContent("Pay the invoice");
  });

  it("says an upgrade's unpaid invoice leaves the plan as it is, and a first invoice starts it", async () => {
    const { unmount } = renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith({
              awaitingPayment: true,
              unpaidInvoices: [renewal({ kind: "upgrade", status: "open" })],
            }),
          ),
      }),
    );
    expect(await panelOf()).toHaveTextContent(
      "The upgrade's invoice waits for payment. The plan stays as it is until it is paid, and the upgrade's emails are added then. Pay the invoice in the billing portal.",
    );
    unmount();
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith({
              status: "incomplete",
              awaitingPayment: true,
              unpaidInvoices: [renewal({ kind: "first", status: "open" })],
            }),
          ),
      }),
    );
    expect(await panelOf()).toHaveTextContent(
      "The first payment is not confirmed. The plan's emails are added once it is.",
    );
  });

  it("does not open the customer portal once the page was left", async () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const opened = deferred<{ url: string }>();
    const openPortal = vi.fn(() => opened.promise);
    const view = renderAt("/billing", asAdmin({ openPortal }));
    const plan = await ready();
    await userEvent.click(screen.getByRole("button", { name: "Open the billing portal" }));
    expect(openPortal).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      plan,
      () => view.navigate("/events"),
      () => opened.resolve({ url: "https://portal.example.test/p/1" }),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("opens the customer portal", async () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const openPortal = vi.fn(() => Promise.resolve({ url: "https://portal.example.test/p/1" }));
    renderAt("/billing", asAdmin({ openPortal }));
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Open the billing portal" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://portal.example.test/p/1"));
    expect(openPortal).toHaveBeenCalledWith("org_1");
  });

  it("says the subscription ends when it was cancelled in the portal", async () => {
    renderAt(
      "/billing",
      asAdmin({ getBilling: () => Promise.resolve(billingWith({ endsAtRenewal: true })) }),
    );
    await ready();
    expect(await screen.findByText(/cancelled, so it ends on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview the upgrade" })).toBeNull();
  });

  it("says a paused subscription is resumed in the portal", async () => {
    renderAt(
      "/billing",
      asAdmin({ getBilling: () => Promise.resolve(billingWith({ status: "paused" })) }),
    );
    await ready();
    expect(
      screen.getByText(/The subscription is paused\. Resume it in the billing portal/),
    ).toBeTruthy();
    expect(screen.queryAllByRole("radio", { name: /emails a month/ })).toHaveLength(0);
  });

  it("offers no portal for an ended subscription", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () => Promise.resolve(billingWith({ status: "ended", endedAt: RENEWS })),
      }),
    );
    await ready();
    expect(screen.getByText(/The subscription has ended/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open the billing portal" })).toBeNull();
    expect(screen.queryByText(/still unpaid/)).toBeNull();
  });

  it("says an ended subscription's open invoice exists, and that paying it restores nothing", async () => {
    const endedAt = Date.now() - DAY;
    const ended = billingWith(
      {
        status: "ended",
        renewsAt: null,
        endedAt,
        unpaidInvoices: [renewal({ status: "open", paymentFailed: true })],
      },
      {
        organizationId: "org_2",
        standing: "none",
        balance: balanceOf(endedAt - 12 * DAY, endedAt),
      },
    );
    renderAt(
      "/billing?organization=org_2",
      asAdmin(
        { getBilling: (id) => Promise.resolve(id === "org_2" ? ended : billingWith()) },
        { listOrganizations: () => Promise.resolve([ORGANIZATION, BETA]) },
      ),
    );
    await ready();
    expect(screen.queryByRole("region", { name: "A payment needs you" })).toBeNull();
    expect(
      screen.getByText(
        "One of its invoices is still unpaid. Paying it restores neither the subscription nor its emails: a new plan is a new subscription, paid on its own.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/The last period has ended\./)).toHaveTextContent(
      "The last period has ended. Sends use credits, while there are any.",
    );
  });

  it("says an ended subscription's sends use an allowance that is valid, then credits", async () => {
    const now = Date.now();
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              { status: "ended", endedAt: now - DAY },
              {
                balance: {
                  allowance: {
                    source: "operator",
                    emails: 100,
                    left: 40,
                    start: now - DAY,
                    end: now + DAY,
                  },
                  creditsLeft: 0,
                },
              },
            ),
          ),
      }),
    );
    await ready();
    expect(screen.getByText(/Used counts the emails/)).toHaveTextContent(
      "Used counts the emails sent and those being sent. Sends use the period's emails first, then credits.",
    );
    expect(screen.queryByText(/Sends use credits, while/)).toBeNull();
  });

  it("keeps the plans and the history when only they fail to be read on the way back to the tab", async () => {
    const entry: HistoryEntry = { action: "portal_opened", at: Date.now() - DAY, by: null };
    const getBilling = vi.fn(() => Promise.resolve(billingWith()));
    const listPlans = vi.fn(() => Promise.resolve([...FAKE_PLANS]));
    const listHistory = vi.fn(() => Promise.resolve([entry]));
    renderAt("/billing", asAdmin({ getBilling, listPlans, listHistory }));
    await ready();
    const reads = getBilling.mock.calls.length;
    const planReads = listPlans.mock.calls.length;
    listHistory.mockRejectedValue(new TypeError("network"));
    const settled = deferred<Billing>();
    getBilling.mockReturnValueOnce(settled.promise);
    fireEvent.focus(window);
    await waitFor(() => expect(getBilling).toHaveBeenCalledTimes(reads + 1));
    await act(async () => {
      settled.resolve(billingWith({ endsAtRenewal: true }));
      await settled.promise;
    });
    expect(await screen.findByText(/cancelled, so it ends on/)).toBeTruthy();
    expect(screen.getByText("Opened the billing portal")).toBeTruthy();
    // The plans are the processor's price list, which no payment changes: not read again.
    expect(listPlans).toHaveBeenCalledTimes(planReads);
  });

  it("reads the billing again when the browser's Back shows the page from its cache", async () => {
    const getBilling = vi.fn(() => Promise.resolve(billingWith()));
    renderAt("/billing", asAdmin({ getBilling }));
    await ready();
    const reads = getBilling.mock.calls.length;
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: false }));
    expect(getBilling).toHaveBeenCalledTimes(reads);
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    await waitFor(() => expect(getBilling).toHaveBeenCalledTimes(reads + 1));
  });

  it("reads the billing again on the way back to the tab, and keeps the page when that fails", async () => {
    const waiting = billingWith({
      awaitingPayment: true,
      unpaidInvoices: [renewal({ kind: "upgrade", status: "open" })],
    });
    let answer = () => Promise.resolve(waiting);
    const getBilling = vi.fn(() => answer());
    renderAt("/billing", asAdmin({ getBilling }));
    await panelOf();
    const reads = getBilling.mock.calls.length;
    answer = () => Promise.reject(new TypeError("network"));
    fireEvent.focus(window);
    await waitFor(() => expect(getBilling).toHaveBeenCalledTimes(reads + 1));
    // The failed read has settled once a later one starts.
    answer = () => Promise.resolve(billingWith());
    await waitFor(() => {
      fireEvent.focus(window);
      expect(getBilling.mock.calls.length).toBeGreaterThan(reads + 1);
    });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "A payment needs you" })).toBeNull(),
    );
    expect(await ready()).toBeTruthy();
  });

  it("starts no read on the way back to the tab while one is in flight", async () => {
    const slow = deferred<Billing>();
    let answer = () => Promise.resolve(billingWith());
    const getBilling = vi.fn(() => answer());
    renderAt("/billing", asAdmin({ getBilling }));
    await ready();
    const reads = getBilling.mock.calls.length;
    answer = () => slow.promise;
    fireEvent.focus(window);
    await waitFor(() => expect(getBilling).toHaveBeenCalledTimes(reads + 1));
    fireEvent.focus(window);
    fireEvent.focus(window);
    await act(async () => slow.resolve(billingWith()));
    expect(getBilling).toHaveBeenCalledTimes(reads + 1);
  });
});

describe("changing the plan", () => {
  it("previews an upgrade, confirms it, and shows the plan once the payment is reported", async () => {
    const billing = await subscribedFake(SMALL);
    renderAt("/billing", {
      billing,
      workspaces: stubWorkspaces({ listOrganizations: () => Promise.resolve([ORGANIZATION]) }),
    });
    await ready();
    const quote = await openQuote();
    expect(within(quote).getByText(/charged .* now/)).toBeTruthy();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    // The processor has reported it by the next read, so the notice no longer waits for it.
    const notice = await screen.findByText("The plan changed to 50,000 emails a month.");
    await waitFor(() => expect(document.activeElement).toBe(notice));
    const plan = screen.getByRole("list", { name: "Plan" });
    expect(await within(plan).findByText(/^50,000 emails a month/)).toBeTruthy();
    const history = screen.getByRole("table", { name: "Billing history" });
    expect(await within(history).findByText("Confirmed an upgrade")).toBeTruthy();
    // The form starts again: the plan now in force is no change.
    expect(screen.getByRole("button", { name: "Change the plan" })).toBeDisabled();
  });

  it("keeps the plan when the admin steps back from the quote", async () => {
    const confirmUpgrade = vi.fn();
    renderAt("/billing", asAdmin({ confirmUpgrade, previewUpgrade: () => Promise.resolve(QUOTE) }));
    await ready();
    const quote = await openQuote();
    expect(within(quote).getByText(/\$11/)).toBeTruthy();
    expect(within(quote).getByText(/15,000 emails are added/)).toBeTruthy();
    await userEvent.click(within(quote).getByRole("button", { name: "Keep the current plan" }));
    expect(screen.queryByRole("region", { name: /Upgrade to/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("The plan stays as it is."));
    expect(confirmUpgrade).not.toHaveBeenCalled();
  });

  it("confirms the same quote again after an unknown outcome", async () => {
    const confirmUpgrade = vi
      .fn<BillingClient["confirmUpgrade"]>()
      .mockRejectedValueOnce(new BillingError("payment_processor_failed"))
      .mockResolvedValueOnce({ paymentStatus: "paid", paymentUrl: null });
    renderAt("/billing", asAdmin({ confirmUpgrade, previewUpgrade: () => Promise.resolve(QUOTE) }));
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    expect(await within(quote).findByText(/may or may not have gone through/)).toBeTruthy();
    // Only the same quote: stepping back would let a second quote meet the first one's claim.
    expect(within(quote).queryByRole("button", { name: "Keep the current plan" })).toBeNull();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm again" }));
    expect(await screen.findByText(/is paid/)).toBeTruthy();
    expect(confirmUpgrade.mock.calls).toEqual([
      ["org_1", "quo_1"],
      ["org_1", "quo_1"],
    ]);
  });

  it("takes a confirmation with no answer for an unknown outcome", async () => {
    renderAt(
      "/billing",
      asAdmin({
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () => Promise.reject(new TypeError("network")),
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    expect(await within(quote).findByText(/may or may not have gone through/)).toBeTruthy();
    expect(within(quote).getByRole("button", { name: "Confirm again" })).toBeTruthy();
    expect(within(quote).queryByRole("button", { name: "Keep the current plan" })).toBeNull();
  });

  it("keeps the quote's payment link when the read after it finds a payment due", async () => {
    let due = false;
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              due
                ? {
                    awaitingPayment: true,
                    unpaidInvoices: [renewal({ kind: "upgrade", status: "open" })],
                  }
                : {},
            ),
          ),
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: async () => {
          due = true;
          return { paymentStatus: "pending", paymentUrl: "https://pay.example.test/i/1" };
        },
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    expect(await screen.findByRole("link", { name: /Complete the payment/ })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText(/The plan can change once the payment due is made/)).toBeTruthy(),
    );
    // The quote is the one boxed panel: the payment panel waits until it is closed.
    expect(screen.getByRole("link", { name: /Complete the payment/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "A payment needs you" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("region", { name: "A payment needs you" })).toBeTruthy();
  });

  it("closes the quote that waits for a payment once the plan is in force", async () => {
    let paid = false;
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () => Promise.resolve(billingWith(paid ? { plan: { ...LARGE } } : {})),
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () =>
          Promise.resolve({ paymentStatus: "pending", paymentUrl: "https://pay.example.test/i/1" }),
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    await screen.findByRole("link", { name: /Complete the payment/ });
    // Paid in the other tab.
    paid = true;
    fireEvent.focus(window);
    const notice = await screen.findByText("The plan changed to 50,000 emails a month.");
    expect(screen.queryByRole("link", { name: /Complete the payment/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(notice));
  });

  it("says an upgrade submitted is in force once it is, and keeps saying it", async () => {
    let plan = MEDIUM;
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () => Promise.resolve(billingWith({ plan: { ...plan } })),
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () => Promise.resolve({ paymentStatus: "pending", paymentUrl: null }),
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    await screen.findByText(/The upgrade to .+ is submitted\./);
    plan = LARGE;
    fireEvent.focus(window);
    await screen.findByText("The plan changed to 50,000 emails a month.");
    // The plan may change again before the next action: the notice says what happened.
    plan = MEDIUM;
    await act(async () => {});
    fireEvent.focus(window);
    const shown = screen.getByRole("list", { name: "Plan" });
    expect(await within(shown).findByText(/^20,000 emails a month/)).toBeTruthy();
    expect(screen.getByText("The plan changed to 50,000 emails a month.")).toBeTruthy();
  });

  it("asks for no payment of an upgrade just paid while its report is on the way", async () => {
    let confirmed = false;
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith(
              confirmed
                ? {
                    awaitingPayment: true,
                    unpaidInvoices: [renewal({ kind: "upgrade", status: "open" })],
                  }
                : {},
            ),
          ),
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: async () => {
          confirmed = true;
          return { paymentStatus: "paid", paymentUrl: null };
        },
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    await screen.findByText(/is being confirmed by the payment processor/);
    expect(screen.queryByRole("region", { name: "A payment needs you" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open the billing portal" })).toBeTruthy();
  });

  it("keeps a quote with no answer open though the plan is in force, as only it can be confirmed again", async () => {
    let moved = false;
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () => Promise.resolve(billingWith(moved ? { plan: { ...LARGE } } : {})),
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () => {
          moved = true;
          return Promise.reject(new TypeError("network"));
        },
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    const plan = screen.getByRole("list", { name: "Plan" });
    expect(await within(plan).findByText(/^50,000 emails a month/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm again" })).toBeTruthy();
  });

  it("holds the plan change while a paid upgrade waits for the processor's report", async () => {
    renderAt(
      "/billing",
      asAdmin({
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () => Promise.resolve({ paymentStatus: "paid", paymentUrl: null }),
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    expect(await screen.findByText(/is being confirmed by the payment processor/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview the upgrade" })).toBeNull();
    // Should the report come late, the page can be read again from here.
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("never says the plan stays after a try with no answer", async () => {
    const confirmUpgrade = vi
      .fn<BillingClient["confirmUpgrade"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockRejectedValueOnce(new BillingError("conflict"));
    renderAt("/billing", asAdmin({ confirmUpgrade, previewUpgrade: () => Promise.resolve(QUOTE) }));
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    await userEvent.click(await within(quote).findByRole("button", { name: "Confirm again" }));
    expect(await within(quote).findByText(/may already be submitted/)).toBeTruthy();
    await userEvent.click(within(quote).getByRole("button", { name: "Close" }));
    expect(screen.queryByText("The plan stays as it is.")).toBeNull();
  });

  it("closes a refused quote and reads the billing again", async () => {
    const getBilling = vi.fn(() => Promise.resolve(billingWith()));
    renderAt(
      "/billing",
      asAdmin({
        getBilling,
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () => Promise.reject(new BillingError("conflict")),
      }),
    );
    await ready();
    const quote = await openQuote();
    const before = getBilling.mock.calls.length;
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    expect(await within(quote).findByText(/another upgrade is being confirmed/)).toBeTruthy();
    expect(within(quote).queryByRole("button", { name: /Confirm/ })).toBeNull();
    await waitFor(() => expect(getBilling.mock.calls.length).toBeGreaterThan(before));
    await userEvent.click(within(quote).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: /Upgrade to/ })).toBeNull();
  });

  it("links to a payment that needs the admin after an upgrade", async () => {
    renderAt(
      "/billing",
      asAdmin({
        previewUpgrade: () => Promise.resolve(QUOTE),
        confirmUpgrade: () =>
          Promise.resolve({ paymentStatus: "pending", paymentUrl: "https://pay.example.test/i/1" }),
      }),
    );
    await ready();
    const quote = await openQuote();
    await userEvent.click(within(quote).getByRole("button", { name: "Confirm the upgrade" }));
    const link = await screen.findByRole("link", { name: /Complete the payment/ });
    expect(link.getAttribute("href")).toBe("https://pay.example.test/i/1");
    expect(document.activeElement).toBe(link);
  });

  it("explains a refused preview and reads the billing again", async () => {
    const getBilling = vi.fn(() => Promise.resolve(billingWith()));
    renderAt(
      "/billing",
      asAdmin({ getBilling, previewUpgrade: () => Promise.reject(new BillingError("conflict")) }),
    );
    await ready();
    const before = getBilling.mock.calls.length;
    await userEvent.click(screen.getByRole("radio", { name: /50,000 emails a month/ }));
    await userEvent.click(screen.getByRole("button", { name: "Preview the upgrade" }));
    expect(await screen.findByText(/The upgrade cannot be previewed now/)).toBeTruthy();
    await waitFor(() => expect(getBilling.mock.calls.length).toBeGreaterThan(before));
  });

  it("holds an upgrade while a smaller plan is scheduled, and marks that plan", async () => {
    const previewUpgrade = vi.fn();
    renderAt(
      "/billing",
      asAdmin({
        previewUpgrade,
        getBilling: () =>
          Promise.resolve(billingWith({ scheduledChange: { plan: { ...SMALL }, at: RENEWS } })),
      }),
    );
    await ready();
    expect(screen.getByRole("radio", { name: /10,000 emails a month/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("radio", { name: /50,000 emails a month/ }));
    expect(screen.getByText(/A plan change is scheduled\. Cancel it/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preview the upgrade" })).toBeDisabled();
    expect(previewUpgrade).not.toHaveBeenCalled();
  });

  it("schedules a plan with fewer emails for the renewal, and cancels it", async () => {
    const billing = await subscribedFake(LARGE);
    renderAt("/billing", {
      billing,
      workspaces: stubWorkspaces({ listOrganizations: () => Promise.resolve([ORGANIZATION]) }),
    });
    await ready();
    await userEvent.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await userEvent.click(screen.getByRole("button", { name: "Switch at renewal" }));
    const plan = screen.getByRole("list", { name: "Plan" });
    expect(
      await within(plan).findByText(/^10,000 emails a month, \$10 a month, from/),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Cancel the change" }));
    await waitFor(() => expect(within(plan).queryByText(/from/)).toBeNull());
    expect(await screen.findByText("The plan change is cancelled.")).toBeTruthy();
  });

  it("says beside a scheduled change that cancelling the subscription drops it", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(billingWith({ scheduledChange: { plan: { ...SMALL }, at: RENEWS } })),
      }),
    );
    const plan = await ready();
    expect(
      within(plan).getByText(
        "Cancelling the subscription drops this change, and keeping it later does not bring the change back.",
      ),
    ).toBeTruthy();
  });

  describe("a scheduled change that is gone", () => {
    const GONE = /The plan change scheduled on .+ no longer shows as scheduled/;
    const entry = (action: HistoryEntry["action"], at: number): HistoryEntry => ({
      action,
      at,
      by: null,
    });
    const now = Date.now();
    const current = { balance: balanceOf(now - 10 * DAY) };

    async function show(
      history: HistoryEntry[] | null,
      subscription: Partial<Subscription> = {},
      rest: Partial<Billing> = current,
    ) {
      const view = renderAt(
        "/billing",
        asAdmin({
          getBilling: () => Promise.resolve(billingWith(subscription, rest)),
          listHistory: () =>
            history === null ? Promise.reject(new Error("no")) : Promise.resolve(history),
        }),
      );
      await ready();
      return view;
    }

    it("says so, and that keeping the subscription does not bring it back", async () => {
      await show([
        entry("portal_opened", now - DAY),
        entry("plan_change_scheduled", now - 2 * DAY),
      ]);
      expect(screen.getByText(GONE)).toHaveTextContent(
        /as scheduled\. Cancelling the subscription in the billing portal drops a scheduled change, and keeping it later does not bring the change back\. To make the change, schedule it again\.$/,
      );
    });

    it("says so while the subscription is cancelled to end at renewal", async () => {
      await show([entry("plan_change_scheduled", now - 2 * DAY)], { endsAtRenewal: true });
      expect(screen.getByText(GONE)).toHaveTextContent(
        /as scheduled\. Cancelling the subscription drops a scheduled change\. If you keep the subscription, schedule the change again\.$/,
      );
    });

    it("says so without pointing to a plan form while the plan cannot change", async () => {
      await show([entry("plan_change_scheduled", now - 2 * DAY)], { status: "paused" });
      expect(screen.getByText(GONE)).toHaveTextContent(/schedule it again\.$/);
      expect(screen.queryByRole("button", { name: /Schedule|Preview/ })).toBeNull();
    });

    it("says nothing while one is scheduled", async () => {
      await show([entry("plan_change_scheduled", now - 2 * DAY)], {
        scheduledChange: { plan: { ...SMALL }, at: RENEWS },
      });
      expect(screen.queryByText(GONE)).toBeNull();
    });

    it("says nothing when the history could not be read", async () => {
      await show(null);
      expect(screen.queryByText(GONE)).toBeNull();
    });
  });

  it("says when there was no change to cancel", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(billingWith({ scheduledChange: { plan: { ...SMALL }, at: RENEWS } })),
        cancelPlanChange: () => Promise.resolve({ cancelled: false }),
      }),
    );
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Cancel the change" }));
    expect(await screen.findByText("No plan change was scheduled.")).toBeTruthy();
  });

  it("marks the current plan and offers no change to it", async () => {
    renderAt("/billing", asAdmin());
    await ready();
    const current = screen.getByRole("radio", { name: /20,000 emails a month/ });
    expect(current).toBeDisabled();
    expect(current).toBeChecked();
    expect(screen.getByText("Current plan")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change the plan" })).toBeDisabled();
  });
});

describe("buying credits", () => {
  const credits = () => screen.findByRole("region", { name: "Buy credits" });

  it("points from the plan to Buy credits, which the link scrolls to and focuses", async () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      renderAt("/billing", asAdmin());
      const plan = await screen.findByRole("region", { name: "Plan" });
      expect(plan).toHaveTextContent(
        "Need more emails this period? Buy credits without changing the plan.",
      );
      await userEvent.click(within(plan).getByRole("link", { name: "Buy credits" }));
      expect(await screen.findByRole("heading", { name: "Buy credits" })).toHaveFocus();
      expect(scrolled).toContain(await credits());
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("does not point to Buy credits where no pack is answered", async () => {
    renderAt(
      "/billing",
      asAdmin({ getBilling: () => Promise.resolve(billingWith({}, { creditPack: null })) }),
    );
    const plan = await screen.findByRole("region", { name: "Plan" });
    expect(within(plan).queryByRole("link", { name: "Buy credits" })).toBeNull();
    expect(plan).not.toHaveTextContent("Need more emails");
  });

  it("offers the packs the API sells, with their credits, expiry and refund terms", async () => {
    renderAt(
      "/billing",
      asAdmin({
        getBilling: () =>
          Promise.resolve(
            billingWith({}, { creditPack: { ...PACK, credits: 5_000, maxPacks: 4 } }),
          ),
      }),
    );
    const section = await credits();
    const packs = within(section).getByRole("combobox", { name: "Packs" });
    expect(
      within(packs)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "1 pack: 5,000 credits",
      "2 packs: 10,000 credits",
      "3 packs: 15,000 credits",
      "4 packs: 20,000 credits",
    ]);
    expect(packs).toHaveValue("1");
    expect(packs).toHaveAccessibleDescription(
      "The checkout shows the price before you pay. Credits expire 180 days after payment and are non-refundable, except where the law requires.",
    );
  });

  it("opens the checkout for the packs chosen", async () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const startCreditCheckout = vi.fn(() =>
      Promise.resolve({ url: "https://checkout.example.test/c/1", packs: 3, credits: 30_000 }),
    );
    renderAt("/billing", asAdmin({ startCreditCheckout }));
    const section = await credits();
    await userEvent.selectOptions(within(section).getByRole("combobox", { name: "Packs" }), "3");
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.example.test/c/1"));
    expect(startCreditCheckout).toHaveBeenCalledWith("org_1", 3);
    expect(within(section).getByRole("button", { name: "Opening the checkout…" })).toBeDisabled();
  });

  it("does not open a checkout that starts after the page was left", async () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const started = deferred<{ url: string; packs: number; credits: number }>();
    const startCreditCheckout = vi.fn(() => started.promise);
    const view = renderAt("/billing", asAdmin({ startCreditCheckout }));
    const section = await credits();
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    expect(startCreditCheckout).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      section,
      () => view.navigate("/events"),
      () =>
        started.resolve({ url: "https://checkout.example.test/c/1", packs: 1, credits: 10_000 }),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("is not offered where the installation sells no pack", async () => {
    renderAt(
      "/billing",
      asAdmin({ getBilling: () => Promise.resolve(billingWith({}, { creditPack: null })) }),
    );
    await ready();
    expect(screen.queryByRole("region", { name: "Buy credits" })).toBeNull();
  });

  it("is offered whenever the API answers a pack, which it does exactly when the checkout would sell one", async () => {
    // A first payment still pending, with every workspace closed: rules the server, not the page, applies.
    const closed = {
      ...ORGANIZATION,
      workspaces: [{ ...ORGANIZATION.workspaces[0]!, closed: true }],
    };
    renderAt(
      "/billing?organization=org_1",
      asAdmin(
        { getBilling: () => Promise.resolve(billingWith({ status: "incomplete" })) },
        { listOrganizations: () => Promise.resolve([closed]) },
      ),
    );
    expect(await credits()).toBeTruthy();
  });

  it.each([
    ["payments_unavailable", "Credits are not sold here."],
    [
      "subscription_required",
      "Credits are sold only while the plan is paid for. Once its payment is confirmed, reload the page to buy them.",
    ],
    [
      "conflict",
      "The organization has no open workspace, so it can buy no credits. Nothing was charged.",
    ],
  ] as const)(
    "says why when the checkout answers %s, and drops the form once the billing read again answers no pack",
    async (code, said) => {
      const getBilling = vi.fn(() => Promise.resolve(billingWith()));
      const startCreditCheckout = () => Promise.reject(new BillingError(code));
      renderAt("/billing", asAdmin({ getBilling, startCreditCheckout }));
      const section = await credits();
      getBilling.mockImplementation(() => Promise.resolve(billingWith({}, { creditPack: null })));
      await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
      await waitFor(() => expect(screen.queryByRole("region", { name: "Buy credits" })).toBeNull());
      const notice = screen.getByText(said);
      expect(notice).toHaveAttribute("role", "status");
      // A refusal is said neutrally: the success colour says only what was done.
      expect(notice).toHaveClass("subscribe-notice");
      expect(notice).not.toHaveClass("notice");
    },
  );

  it("lowers the choice to the new maximum when the re-read after validation_error sells fewer packs", async () => {
    let maxPacks = 10;
    const getBilling = vi.fn(() =>
      Promise.resolve(billingWith({}, { creditPack: { ...PACK, maxPacks } })),
    );
    const startCreditCheckout = vi.fn((_: string, packs: number) =>
      packs > maxPacks
        ? Promise.reject(new BillingError("validation_error"))
        : Promise.resolve({
            url: "https://checkout.example.test/c",
            packs,
            credits: packs * PACK.credits,
          }),
    );
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign: vi.fn() });
    renderAt("/billing", asAdmin({ getBilling, startCreditCheckout }));
    const section = await credits();
    await userEvent.selectOptions(within(section).getByRole("combobox", { name: "Packs" }), "8");
    maxPacks = 5;
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    await waitFor(() => expect(within(section).getAllByRole("option")).toHaveLength(5));
    expect(within(section).getByRole("combobox", { name: "Packs" })).toHaveValue("5");
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    await waitFor(() => expect(startCreditCheckout).toHaveBeenLastCalledWith("org_1", 5));
  });

  it("says the packs changed, and reads the billing again, when the checkout answers validation_error", async () => {
    const getBilling = vi.fn(() => Promise.resolve(billingWith()));
    const startCreditCheckout = () => Promise.reject(new BillingError("validation_error"));
    renderAt("/billing", asAdmin({ getBilling, startCreditCheckout }));
    const section = await credits();
    getBilling.mockClear();
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "That number of packs is not sold. The page now shows the packs on sale.",
    );
    await waitFor(() => expect(getBilling).toHaveBeenCalled());
  });

  it("works again after the browser's Back brings the page from its cache", async () => {
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign: vi.fn() });
    const startCreditCheckout = () =>
      Promise.resolve({ url: "https://checkout.example.test/c/1", packs: 1, credits: 10_000 });
    renderAt("/billing", asAdmin({ startCreditCheckout }));
    const section = await credits();
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    const busy = await within(section).findByRole("button", { name: "Opening the checkout…" });
    expect(busy).toBeDisabled();
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(within(section).getByRole("button", { name: "Continue to checkout" })).toBeEnabled();
  });

  it("asks to try again when the payment processor did not answer, and keeps the choice", async () => {
    const startCreditCheckout = vi
      .fn()
      .mockRejectedValueOnce(new BillingError("payment_processor_failed"))
      .mockResolvedValueOnce({
        url: "https://checkout.example.test/c/2",
        packs: 2,
        credits: 20_000,
      });
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    renderAt("/billing", asAdmin({ startCreditCheckout }));
    const section = await credits();
    await userEvent.selectOptions(within(section).getByRole("combobox", { name: "Packs" }), "2");
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "The checkout could not be opened. The payment processor did not answer. Try again in a minute.",
    );
    expect(within(section).getByRole("combobox", { name: "Packs" })).toHaveValue("2");
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.example.test/c/2"));
  });

  it("keeps the form, with the reason, when the checkout fails on the server", async () => {
    const startCreditCheckout = () => Promise.reject(new Error("internal error"));
    renderAt("/billing", asAdmin({ startCreditCheckout }));
    const section = await credits();
    await userEvent.click(within(section).getByRole("button", { name: "Continue to checkout" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "The checkout could not be opened. Try again.",
    );
    expect(within(section).getByRole("button", { name: "Continue to checkout" })).toBeTruthy();
  });

  it("thanks the buyer back from a paid credit checkout", async () => {
    renderAt("/billing?organization=org_1&credits=purchased", asAdmin());
    expect(
      await screen.findByText("Thank you. The credits are added once the payment is confirmed."),
    ).toBeTruthy();
  });
});

describe("renaming the organization", () => {
  /** The section with the name's form, once the billing is read. */
  async function nameSection(): Promise<HTMLElement> {
    await ready();
    return screen.getByRole("region", { name: "Organization name" });
  }

  async function rename(name: string): Promise<void> {
    const section = await nameSection();
    const field = within(section).getByLabelText("Name");
    await userEvent.clear(field);
    if (name !== "") await userEvent.type(field, name);
    await userEvent.click(within(section).getByRole("button", { name: "Save" }));
  }

  it("shows the name, renames it, says so, and shows the new name", async () => {
    let name = ORGANIZATION.name;
    const renameOrganization = vi.fn<WorkspacesClient["renameOrganization"]>(async (id, next) => {
      name = next;
      return { id, name: next };
    });
    renderAt(
      "/billing",
      asAdmin(
        {},
        {
          listOrganizations: async () => [{ ...ORGANIZATION, name }],
          renameOrganization,
        },
      ),
    );
    const section = await nameSection();
    expect(within(section).getByLabelText("Name")).toHaveValue("Acme Inc");
    // The page's primary action is elsewhere: Save is a secondary button.
    expect(within(section).getByRole("button", { name: "Save" })).not.toHaveClass("button-primary");

    await rename("  Acme Labs ");
    expect(renameOrganization).toHaveBeenCalledWith("org_1", "Acme Labs");
    const status = await screen.findByText("Renamed to Acme Labs.");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveFocus();
    // The organization is read again, so the header names it anew.
    await waitFor(() =>
      expect(screen.getByText(/Its plan covers/)).toHaveTextContent(
        "Organization Acme Labs. Its plan covers Acme.",
      ),
    );
    expect(within(section).getByLabelText("Name")).toHaveValue("Acme Labs");
  });

  it("shows the name the organization is read with, also when it changed elsewhere", async () => {
    // Another admin renames it between this rename and the read after it.
    const renamed = { current: false };
    renderAt(
      "/billing",
      asAdmin(
        {},
        {
          listOrganizations: async () => [
            { ...ORGANIZATION, name: renamed.current ? "Acme Corp" : ORGANIZATION.name },
          ],
          renameOrganization: async (id, name) => {
            renamed.current = true;
            return { id, name };
          },
        },
      ),
    );
    await rename("Acme Labs");
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Acme Corp"));
  });

  it("asks for a name without calling the API", async () => {
    const renameOrganization = vi.fn<WorkspacesClient["renameOrganization"]>();
    renderAt("/billing", asAdmin({}, { renameOrganization }));
    await rename("   ");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Give the organization a name of up to 100 characters, with no tabs, line breaks or invisible characters.",
    );
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(
      /Give the organization a name/,
    );
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    expect(renameOrganization).not.toHaveBeenCalled();
  });

  it.each([
    [
      "validation_error",
      new WorkspacesError("validation_error"),
      "Give the organization a name of up to 100 characters, with no tabs, line breaks or invisible characters.",
      true,
    ],
    [
      "forbidden",
      new WorkspacesError("forbidden"),
      "Only the organization's admins can rename it.",
      false,
    ],
    [
      "not_found",
      new WorkspacesError("not_found"),
      "You are no longer an admin of this organization, or it is gone. Reload the page.",
      false,
    ],
    // The session check that follows finds the session still valid, and says so.
    [
      "unauthorized",
      new WorkspacesError("unauthorized"),
      "That was refused, but you are still signed in. Try again.",
      false,
    ],
    [
      "no answer",
      new TypeError("offline"),
      "The name may have been saved. Save it again: saving the same name twice is safe.",
      false,
    ],
    [
      "an unexpected answer",
      Object.assign(new Error("boom"), { code: "internal_error" }),
      "The name may have been saved. Save it again: saving the same name twice is safe.",
      false,
    ],
  ])("says what to do after %s", async (_, error, message, invalid) => {
    renderAt("/billing", asAdmin({}, { renameOrganization: () => Promise.reject(error) }));
    await rename("Acme Labs");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    // Only a name the API refuses marks the field.
    if (invalid) expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    else expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(/Renamed to/)).toBeNull();
  });
});

describe("the billing client's plan changes and credit checkout on the API", () => {
  it("names each action, selects the organization, and answers what the page reads", async () => {
    const requests: Request[] = [];
    const answers: Record<string, unknown> = {
      "/api/organization/billing/upgrade/preview": QUOTE,
      "/api/organization/billing/upgrade/confirm": {
        status: "submitted",
        paymentStatus: "paid",
        paymentUrl: null,
      },
      "/api/organization/billing/plan-change": {
        scheduledChange: { plan: { ...SMALL }, at: RENEWS },
      },
      "/api/organization/billing/plan-change/cancel": { cancelled: true },
      "/api/organization/billing/portal": { url: "https://portal.example.test/p/1" },
      "/api/organization/billing/history": { entries: [] },
      "/api/organization/credits/checkout": {
        url: "https://checkout.example.test/c/1",
        packs: 2,
        credits: 20_000,
      },
    };
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(new URL(String(input), "https://app.example.test"), init);
      requests.push(request);
      return new Response(JSON.stringify(answers[new URL(request.url).pathname]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = createApiBillingClient({ fetch });
    expect(await client.previewUpgrade("org_9", 50_000)).toEqual(QUOTE);
    expect(await client.confirmUpgrade("org_9", "quo_1")).toMatchObject({ paymentStatus: "paid" });
    await client.schedulePlanChange("org_9", 10_000);
    expect(await client.cancelPlanChange("org_9")).toEqual({ cancelled: true });
    expect(await client.openPortal("org_9")).toEqual({ url: "https://portal.example.test/p/1" });
    expect(await client.listHistory("org_9")).toEqual([]);
    expect(await client.startCreditCheckout("org_9", 2)).toEqual({
      url: "https://checkout.example.test/c/1",
      packs: 2,
      credits: 20_000,
    });
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(Object.keys(answers));
    expect(await requests[1]!.json()).toEqual({ quoteId: "quo_1" });
    expect(await requests[6]!.json()).toEqual({ packs: 2 });
    for (const request of requests) {
      expect(request.headers.get("Customer-Lite-Organization")).toBe("org_9");
    }
  });
});
