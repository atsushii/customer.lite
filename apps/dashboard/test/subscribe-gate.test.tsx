// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiBillingClient } from "../src/billing/api-billing-client";
import type { Billing, BillingClient, Subscription } from "../src/billing/billing-client";
import {
  BillingError,
  createFakeBillingClient,
  FAKE_CREDIT_PACK,
  FAKE_PLANS,
} from "../src/billing/fake-billing-client";
import { POLL_MS } from "../src/billing/SubscribeGate";
import { ACCEPT_INVITATION_PATH } from "../src/pages/invitations/paths";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import type {
  Organization,
  Workspace,
  WorkspacesClient,
} from "../src/workspaces/workspaces-client";
import { SOURCE_URL_META_NAME } from "../src/help-links-meta";
import {
  addPageMeta,
  deferred,
  leaveThenAnswer,
  removePageMeta,
  renderAt,
  stubBilling,
  stubWorkspaces,
  TEST_WORKSPACE,
} from "./render";
import { SERVER_BUSY_TEXT, serverBusy } from "./server-busy";

// The hard paywall (ADR 0068, the maintainer's decision of 2026-11-28): after sign-up and the
// first workspace, the admin of the workspace's organization subscribes before the dashboard
// opens. It opens for a user who is not that organization's admin, and where no subscription is
// sold.

afterEach(() => {
  removePageMeta();
  vi.useRealTimers();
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
const EXPIRES = Date.UTC(2026, 11, 1, 14);
const [SMALL, MEDIUM] = FAKE_PLANS;

const billingOf = (standing: Billing["standing"], organizationId = ORGANIZATION.id): Billing => ({
  organizationId,
  standing,
  workspaces: 1,
  pendingCheckout:
    standing === "checkout_pending" ? { expiresAt: EXPIRES, plan: { ...MEDIUM! } } : null,
  subscription: null,
  balance: null,
  creditPack: null,
});

/** The clients where the user administers the test workspace's organization, in `standing`. */
function asAdmin(
  standing: Billing["standing"] | BillingClient["getBilling"],
  overrides: Partial<BillingClient> = {},
  workspaces: Partial<WorkspacesClient> = {},
): { billing: BillingClient; workspaces: WorkspacesClient } {
  return {
    billing: stubBilling({
      getBilling:
        typeof standing === "function" ? standing : () => Promise.resolve(billingOf(standing)),
      listPlans: () => Promise.resolve([...FAKE_PLANS]),
      ...overrides,
    }),
    workspaces: stubWorkspaces({
      listOrganizations: () => Promise.resolve([ORGANIZATION]),
      ...workspaces,
    }),
  };
}

const overview = () => screen.findByRole("heading", { level: 1, name: "Overview" });
/** Where the processor's return address lands once the gate opens. */
const billingPage = () => screen.findByRole("heading", { level: 1, name: "Billing" });
const subscribe = () => screen.findByRole("heading", { level: 1, name: "Choose a plan" });
const WAITING = "Waiting for your payment to be confirmed";

describe("the subscribe gate", () => {
  it("opens the dashboard once the organization is subscribed", async () => {
    renderAt("/", asAdmin("subscribed"));
    expect(await overview()).toBeInTheDocument();
  });

  it("opens for a user who administers no organization of the workspace, as an invitee", async () => {
    const getBilling = vi.fn();
    renderAt("/", {
      billing: stubBilling({ getBilling }),
      workspaces: stubWorkspaces({ listOrganizations: () => Promise.resolve([]) }),
    });
    expect(await overview()).toBeInTheDocument();
    expect(getBilling).not.toHaveBeenCalled();
  });

  it("opens where the installation sells no subscription", async () => {
    renderAt(
      "/",
      asAdmin(() => Promise.reject(new BillingError("payments_unavailable"))),
    );
    expect(await overview()).toBeInTheDocument();
  });

  it("opens for a user who is no longer the organization's admin", async () => {
    renderAt(
      "/",
      asAdmin(() => Promise.reject(new BillingError("not_found"))),
    );
    expect(await overview()).toBeInTheDocument();
  });

  // The AGPL's section 13 offer (ADR 0027): the gate is outside the shell, and every new admin sees it.
  it("offers the source code where the installation names it", async () => {
    addPageMeta(SOURCE_URL_META_NAME, "https://example.test/source/");
    renderAt("/workflows", asAdmin("none"));
    await subscribe();
    expect(screen.getByRole("link", { name: /^Source code/ })).toHaveAttribute(
      "href",
      "https://example.test/source/",
    );
  });

  it("says Powered by Customer.lite (NOTICE, section 7(b))", async () => {
    renderAt("/workflows", asAdmin("none"));
    await subscribe();
    expect(screen.getByRole("link", { name: /^Powered by Customer\.lite/ })).toHaveAttribute(
      "href",
      "https://customerlite.io",
    );
  });

  it("shows only the plans, the account and the Terms until the organization subscribes", async () => {
    const terms = {
      version: "2026-12-01",
      termsUrl: "https://site.example.test/terms",
      privacyUrl: "https://site.example.test/privacy",
    };
    renderAt("/workflows", { ...asAdmin("none"), terms });
    await subscribe();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.getByText(/A plan covers/)).toHaveTextContent(
      "A plan covers Acme and every workspace you add to its organization. You can change it later.",
    );
    const radios = await screen.findAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
      "10,000 emails a month$10 a month",
      "20,000 emails a month$18 a month",
      "50,000 emails a month$40 a month",
    ]);
    expect(screen.getByRole("button", { name: "Continue to payment" })).toHaveAccessibleDescription(
      /renews monthly.*cancel.*billing portal.*refund plan fees only when required by law/i,
    );
    // The smallest is chosen to start with, and every plan can be chosen.
    expect(radios[0]).toBeChecked();
    for (const radio of radios) expect(radio).toBeEnabled();
    expect(screen.getByRole("button", { name: "Continue to payment" })).toHaveClass(
      "button-primary",
    );
    expect(screen.getByRole("link", { name: /Terms of Service/ })).toHaveAttribute(
      "href",
      terms.termsUrl,
    );
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(document.title).toContain("Choose a plan");
  });

  describe("after the subscription ended", () => {
    const ENDED_AT = Date.UTC(2026, 10, 28, 16, 7);
    const UNPAID =
      "One of its invoices is still unpaid. Paying it restores neither the subscription nor its emails: a new plan is a new subscription, paid on its own.";
    const ended = (
      unpaidInvoices: Subscription["unpaidInvoices"] = [],
      standing: Billing["standing"] = "none",
    ): Billing => ({
      ...billingOf(standing),
      subscription: {
        status: "ended",
        plan: { ...MEDIUM! },
        renewsAt: null,
        endsAtRenewal: false,
        endedAt: ENDED_AT,
        scheduledChange: null,
        awaitingPayment: false,
        failingRenewal: null,
        unpaidInvoices,
      },
    });
    const heading = () =>
      screen.findByRole("heading", { level: 1, name: "Your subscription has ended" });

    it("says when it ended and that a plan starts a new one, with no invoice to mention", async () => {
      renderAt(
        "/billing",
        asAdmin(() => Promise.resolve(ended())),
      );
      await heading();
      expect(screen.getByText(/so no emails can be sent from it/)).toHaveTextContent(
        `It ended on ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(ENDED_AT)}, so no emails can be sent from it. Choose a plan to start a new one: it covers Acme and every workspace you add to its organization.`,
      );
      expect(screen.queryByText(UNPAID)).toBeNull();
      await waitFor(() => expect(document.title).toContain("Your subscription has ended"));
      expect(await screen.findByRole("button", { name: "Continue to payment" })).toBeEnabled();
      // Nothing opens: the dashboard stays closed.
      expect(screen.queryByRole("navigation")).toBeNull();
    });

    it("says an invoice is still open, and that paying it restores nothing", async () => {
      renderAt(
        "/",
        asAdmin(() =>
          Promise.resolve(
            ended([
              { kind: "renewal", status: "open", paymentFailed: true, periodStart: ENDED_AT - 1 },
            ]),
          ),
        ),
      );
      await heading();
      expect(screen.getByText(UNPAID)).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /invoice/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /pay it|portal/i })).toBeNull();
    });

    it("says it ended when no date is recorded", async () => {
      const billing = ended();
      billing.subscription = { ...billing.subscription!, endedAt: null };
      renderAt(
        "/billing",
        asAdmin(() => Promise.resolve(billing)),
      );
      await heading();
      expect(screen.getByText(/No emails can be sent from it\. Choose a plan/)).toBeTruthy();
    });

    it("waits for a new plan's payment without saying the old one ended", async () => {
      renderAt(
        "/billing?organization=org_1&checkout=completed",
        asAdmin(() => Promise.resolve(ended([], "checkout_pending"))),
      );
      expect(await screen.findByText(WAITING)).toBeInTheDocument();
      expect(await subscribe()).toBeInTheDocument();
      expect(screen.queryByText(/has ended|It ended on/)).toBeNull();
    });
  });

  it("opens the Checkout of the chosen plan", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const startCheckout = vi.fn(() =>
      Promise.resolve({ url: "https://checkout.example.test/s/1", expiresAt: 1 }),
    );
    renderAt("/", asAdmin("none", { startCheckout }));
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /20,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(startCheckout).toHaveBeenCalledWith(ORGANIZATION.id, 20_000);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.example.test/s/1"));
  });

  it("does not open a Checkout that starts after the gate was left", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const started = deferred<{ url: string; expiresAt: number }>();
    const startCheckout = vi.fn(() => started.promise);
    const view = renderAt("/", asAdmin("none", { startCheckout }));
    const gate = await subscribe();
    await user.click(await screen.findByRole("radio", { name: /20,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(startCheckout).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      gate,
      () => view.navigate(ACCEPT_INVITATION_PATH),
      () => started.resolve({ url: "https://checkout.example.test/s/1", expiresAt: 1 }),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("offers every plan while a Checkout is open, its own to go back to it, and does not poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const getBilling = vi.fn(() => Promise.resolve(billingOf("checkout_pending")));
    renderAt("/", asAdmin("none", { getBilling }));
    await subscribe();
    const medium = await screen.findByRole("radio", { name: /20,000 emails a month/ });
    expect(medium).toBeChecked();
    expect(screen.getByRole("radio", { name: /10,000 emails a month/ })).toBeEnabled();
    const back = screen.getByRole("button", { name: "Back to checkout" });
    expect(back).toHaveClass("button-primary");
    expect(back).toHaveAccessibleDescription(
      /Your checkout for 20,000 emails a month stays open until .+\. Go back to it to pay, or choose another plan: that closes it first\./,
    );
    expect(screen.queryByText(WAITING)).toBeNull();
    const reads = getBilling.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3));
    expect(getBilling).toHaveBeenCalledTimes(reads);
  });

  it("starts another plan's Checkout after the user left the open one", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    const startCheckout = vi.fn(() =>
      Promise.resolve({ url: "https://checkout.example.test/s/2", expiresAt: 1 }),
    );
    renderAt(
      "/billing?organization=org_1&checkout=canceled",
      asAdmin("checkout_pending", { startCheckout }),
    );
    await subscribe();
    expect(await screen.findByRole("button", { name: "Back to checkout" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /10,000 emails a month/ }));
    const next = screen.getByRole("button", { name: "Continue to payment" });
    expect(next).toHaveClass("button-primary");
    expect(next).toHaveAccessibleDescription(/choose another plan: that closes it first\./);
    await user.click(next);
    expect(startCheckout).toHaveBeenCalledWith(ORGANIZATION.id, 10_000);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.example.test/s/2"));
  });

  it("waits for the payment when the open Checkout could not be closed, with Try again and when it closes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let standing: Billing["standing"] = "checkout_pending";
    const getBilling = vi.fn(() => Promise.resolve(billingOf(standing)));
    const startCheckout = vi.fn(() => Promise.reject(new BillingError("conflict")));
    renderAt("/", asAdmin("none", { getBilling, startCheckout }));
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Your open checkout could not be closed");
    expect(notice).toHaveTextContent(
      /If you paid it, this page opens the dashboard once the payment is confirmed\. If you did not, try again in a minute, or choose a plan after .+, when it closes by itself\./,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    // The plan chosen stays chosen, and Try again asks the server to close the open one again.
    expect(screen.getByRole("radio", { name: /10,000 emails a month/ })).toBeChecked();
    const again = screen.getByRole("button", { name: "Try again" });
    expect(again).not.toHaveClass("button-primary");
    await user.click(again);
    expect(startCheckout).toHaveBeenCalledTimes(2);
    expect(startCheckout).toHaveBeenLastCalledWith(ORGANIZATION.id, 10_000);
    // The gate polls until the payment lands.
    const reads = getBilling.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await waitFor(() => expect(getBilling.mock.calls.length).toBeGreaterThan(reads));
    standing = "subscribed";
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(await overview()).toBeInTheDocument();
  });

  it("leaves the wait once the open Checkout closed by itself, to choose a plan again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let standing: Billing["standing"] = "checkout_pending";
    const getBilling = vi.fn(() => Promise.resolve(billingOf(standing)));
    renderAt(
      "/",
      asAdmin("none", {
        getBilling,
        startCheckout: () => Promise.reject(new BillingError("conflict")),
      }),
    );
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByText("Your open checkout could not be closed");
    standing = "none";
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await waitFor(() =>
      expect(screen.queryByText("Your open checkout could not be closed")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Continue to payment" })).toHaveClass(
      "button-primary",
    );
  });

  it("says so when another admin opened a Checkout for a third plan meanwhile, and does not wait", async () => {
    const user = userEvent.setup();
    let billing = billingOf("checkout_pending");
    const getBilling = vi.fn(() => Promise.resolve(billing));
    renderAt(
      "/",
      asAdmin(getBilling, {
        startCheckout: () => {
          // The server closed the first Checkout, and another admin's took its place.
          billing = {
            ...billingOf("checkout_pending"),
            pendingCheckout: { expiresAt: EXPIRES + 60_000, plan: { ...FAKE_PLANS[2]! } },
          };
          return Promise.reject(new BillingError("conflict"));
        },
      }),
    );
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(
      await screen.findByText(
        "Another checkout was opened for this organization meanwhile, so no new one was started. Go back to it, or choose a plan again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Your open checkout could not be closed")).toBeNull();
    expect(screen.getByRole("radio", { name: /10,000 emails a month/ })).toBeChecked();
  });

  it("forgets the Checkout it could not close once that one closed, so a later one is not called another admin's", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let billing = billingOf("checkout_pending");
    const getBilling = vi.fn(() => Promise.resolve(billing));
    renderAt(
      "/",
      asAdmin(getBilling, { startCheckout: () => Promise.reject(new BillingError("conflict")) }),
    );
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByText("Your open checkout could not be closed");
    billing = billingOf("none");
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await waitFor(() =>
      expect(screen.queryByText("Your open checkout could not be closed")).toBeNull(),
    );
    // The admin's own next Checkout, read back as the page is shown again.
    billing = {
      ...billingOf("checkout_pending"),
      pendingCheckout: { expiresAt: EXPIRES + 60_000, plan: { ...SMALL! } },
    };
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(await screen.findByRole("button", { name: "Back to checkout" })).toBeInTheDocument();
    expect(screen.queryByText(/Another checkout was opened/)).toBeNull();
  });

  it("says nothing of another admin's Checkout in another organization's workspace", async () => {
    const user = userEvent.setup();
    const other: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Beta" };
    const beta: Organization = {
      id: "org_2",
      name: "Beta Labs",
      createdAt: 0,
      workspaces: [{ id: other.id, name: other.name, closed: false }],
    };
    renderAt(
      "/",
      asAdmin(
        (organizationId) => Promise.resolve(billingOf("checkout_pending", organizationId)),
        { startCheckout: () => Promise.reject(new BillingError("conflict")) },
        {
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, other]),
          listOrganizations: () => Promise.resolve([ORGANIZATION, beta]),
        },
      ),
    );
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByText("Your open checkout could not be closed");
    await user.click(screen.getByRole("button", { name: "Beta" }));
    await waitFor(() =>
      expect(screen.queryByText("Your open checkout could not be closed")).toBeNull(),
    );
    expect(await screen.findByRole("button", { name: "Back to checkout" })).toBeInTheDocument();
    expect(screen.queryByText(/Another checkout was opened/)).toBeNull();
  });

  it("says no new checkout started when closing the open one had no answer, and when it closes", async () => {
    const user = userEvent.setup();
    renderAt(
      "/",
      asAdmin("checkout_pending", {
        startCheckout: () => Promise.reject(new BillingError("payment_processor_failed")),
      }),
    );
    await subscribe();
    await user.click(await screen.findByRole("radio", { name: /10,000 emails a month/ }));
    await user.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Your open checkout could not be closed, so no new checkout was started\. Try again in a minute, or choose a plan after .+, when it closes by itself\./,
    );
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeEnabled();
  });

  it("reads the billing again after a refused Checkout, and says where it stands", async () => {
    const user = userEvent.setup();
    const answers = [billingOf("none"), billingOf("checkout_pending")];
    const getBilling = vi.fn(() =>
      Promise.resolve(answers.shift() ?? billingOf("checkout_pending")),
    );
    renderAt(
      "/",
      asAdmin("none", {
        getBilling,
        startCheckout: () => Promise.reject(new BillingError("conflict")),
      }),
    );
    await subscribe();
    await user.click(await screen.findByRole("button", { name: "Continue to payment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "this organization already has a checkout open or a plan in force. The page now shows where it stands.",
    );
    expect(await screen.findByRole("button", { name: "Back to checkout" })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /20,000 emails a month/ })).toBeChecked();
  });

  it("explains a payment processor that did not answer, and keeps the button", async () => {
    const user = userEvent.setup();
    renderAt(
      "/",
      asAdmin("none", {
        startCheckout: () => Promise.reject(new BillingError("payment_processor_failed")),
      }),
    );
    await subscribe();
    await user.click(await screen.findByRole("button", { name: "Continue to payment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The payment page could not be opened. Nothing was charged. Try again in a minute.",
    );
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeEnabled();
  });

  it("waits for the payment after a paid Checkout's return, and opens once it is confirmed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let standing: Billing["standing"] = "checkout_pending";
    const getBilling = vi.fn(() => Promise.resolve(billingOf(standing)));
    renderAt("/billing?organization=org_1&checkout=completed", asAdmin("none", { getBilling }));
    await subscribe();
    expect(await screen.findByRole("status")).toHaveTextContent(WAITING);
    // Back to checkout stays, for a payment left unfinished, but it is no longer the primary action.
    expect(await screen.findByRole("button", { name: "Back to checkout" })).not.toHaveClass(
      "button-primary",
    );
    const reads = getBilling.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(getBilling.mock.calls.length).toBeGreaterThan(reads);
    standing = "subscribed";
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    // The return page names /billing, so the Billing page opens.
    expect(await billingPage()).toBeInTheDocument();
  });

  it("keeps waiting through a failed read while a payment is awaited", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answers = [
      () => Promise.resolve(billingOf("checkout_pending")),
      () => Promise.reject(new Error("offline")),
      () => Promise.resolve(billingOf("subscribed")),
    ];
    const getBilling = vi.fn(() => (answers.shift() ?? answers.at(-1)!)());
    renderAt("/billing?organization=org_1&checkout=completed", asAdmin("none", { getBilling }));
    expect(await screen.findByText(WAITING)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(await billingPage()).toBeInTheDocument();
  });

  it("says a payment is not confirmed yet when none is on record, with Check again", async () => {
    const user = userEvent.setup();
    const getBilling = vi.fn(() => Promise.resolve(billingOf("none")));
    renderAt("/billing?organization=org_1&checkout=completed", asAdmin("none", { getBilling }));
    await subscribe();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your payment is not confirmed yet. If you paid, it can take a few minutes to arrive: check again before you pay again.",
    );
    const reads = getBilling.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(getBilling.mock.calls.length).toBeGreaterThan(reads));
  });

  it("says that nothing was charged after leaving the Checkout, and does not wait", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The server keeps the Checkout open after the user leaves it, until it expires.
    const getBilling = vi.fn(() => Promise.resolve(billingOf("checkout_pending")));
    renderAt("/billing?organization=org_1&checkout=canceled", asAdmin("none", { getBilling }));
    await subscribe();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "You left the checkout before paying. Nothing was charged.",
    );
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(await screen.findByRole("button", { name: "Back to checkout" })).toHaveClass(
      "button-primary",
    );
    const reads = getBilling.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3));
    expect(getBilling).toHaveBeenCalledTimes(reads);
  });

  it("says nothing of a return for another organization", async () => {
    renderAt("/billing?organization=org_other&checkout=completed", asAdmin("checkout_pending"));
    await subscribe();
    await screen.findByRole("button", { name: "Back to checkout" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reads the billing again when the browser restores the page from its back/forward cache", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign: vi.fn() });
    const getBilling = vi.fn(() => Promise.resolve(billingOf("none")));
    const startCheckout = vi.fn(() =>
      Promise.resolve({ url: "https://checkout.example.test/s/1", expiresAt: 1 }),
    );
    renderAt("/", asAdmin("none", { getBilling, startCheckout }));
    await subscribe();
    await user.click(await screen.findByRole("button", { name: "Continue to payment" }));
    expect(await screen.findByRole("button", { name: "Opening checkout…" })).toBeDisabled();
    const reads = getBilling.mock.calls.length;
    act(() => {
      const event = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(event, "persisted", { value: true });
      window.dispatchEvent(event);
    });
    expect(await screen.findByRole("button", { name: "Continue to payment" })).toBeEnabled();
    await waitFor(() => expect(getBilling.mock.calls.length).toBeGreaterThan(reads));
  });

  it("offers the user's other workspaces, and opens one whose organization is subscribed", async () => {
    const user = userEvent.setup();
    const other: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Beta" };
    const paid: Organization = {
      id: "org_2",
      name: "Beta Labs",
      createdAt: 0,
      workspaces: [{ id: other.id, name: other.name, closed: false }],
    };
    renderAt(
      "/",
      asAdmin(
        "none",
        {
          getBilling: (organizationId) =>
            Promise.resolve(
              billingOf(organizationId === paid.id ? "subscribed" : "none", organizationId),
            ),
        },
        {
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, other]),
          listOrganizations: () => Promise.resolve([ORGANIZATION, paid]),
        },
      ),
    );
    await subscribe();
    await user.click(screen.getByRole("button", { name: "Beta" }));
    expect(await overview()).toBeInTheDocument();
  });

  it("keeps the dashboard on screen while switching between paid workspaces", async () => {
    const user = userEvent.setup();
    const other: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Beta" };
    const second = deferred<Organization[]>();
    // Every read once the user picks Beta, the gate's for Beta among them, waits on `second`.
    const switching = { current: false };
    const listOrganizations = () =>
      switching.current ? second.promise : Promise.resolve([ORGANIZATION]);
    renderAt(
      "/",
      asAdmin(
        "subscribed",
        {},
        {
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, other]),
          listOrganizations,
        },
      ),
    );
    await overview();
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    switching.current = true;
    await user.click(screen.getByRole("button", { name: /Beta/ }));
    // Beta's organization is still being read: the dashboard stays, with no loading state.
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByText("Checking your plan…")).toBeNull();
    await act(async () => second.resolve([ORGANIZATION]));
    expect(await overview()).toBeInTheDocument();
  });

  it("polls the organization of the workspace on screen, never one read for a workspace left", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const other: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Beta" };
    const beta: Organization = {
      id: "org_2",
      name: "Beta Labs",
      createdAt: 0,
      workspaces: [{ id: other.id, name: other.name, closed: false }],
    };
    const getBilling = vi.fn((organizationId: string) =>
      Promise.resolve(billingOf("checkout_pending", organizationId)),
    );
    renderAt(
      "/billing?organization=org_2&checkout=completed",
      asAdmin(
        "none",
        { getBilling },
        {
          listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, other]),
          listOrganizations: () => Promise.resolve([ORGANIZATION, beta]),
        },
      ),
    );
    await subscribe();
    await user.click(screen.getByRole("button", { name: "Beta" }));
    expect(await screen.findByText(WAITING)).toBeInTheDocument();
    getBilling.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 2));
    expect(getBilling.mock.calls.length).toBeGreaterThan(0);
    for (const [organizationId] of getBilling.mock.calls) expect(organizationId).toBe("org_2");
  });

  it("says when the plan cannot be checked and why, with Try again and a way out", async () => {
    const user = userEvent.setup();
    const first = deferred<Organization[]>();
    const listOrganizations = vi
      .fn<WorkspacesClient["listOrganizations"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue([ORGANIZATION]);
    renderAt("/", asAdmin("subscribed", {}, { listOrganizations }));
    expect(await screen.findByText("Checking your plan…")).toBeInTheDocument();
    // The loading state shows before the gate's effect reads: reject only once it has asked, or
    // the rejection has no handler yet.
    await waitFor(() => expect(listOrganizations).toHaveBeenCalled());
    first.reject(new TypeError("offline"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not check your planThe dashboard could not reach the server.",
    );
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await overview()).toBeInTheDocument();
  });

  it("says the server is busy when the plan check finds it so", async () => {
    renderAt(
      "/",
      asAdmin(() => Promise.reject(serverBusy())),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Could not check your plan${SERVER_BUSY_TEXT}`,
    );
  });

  it("says a refused check was refused, to reload", async () => {
    renderAt(
      "/",
      asAdmin(() => Promise.reject(new BillingError("forbidden"))),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That was refused. Reload the page and try again.",
    );
  });

  it("says when the plans cannot be loaded, with Try again", async () => {
    const user = userEvent.setup();
    const listPlans = vi
      .fn<BillingClient["listPlans"]>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue([...FAKE_PLANS]);
    renderAt("/", asAdmin("none", { listPlans }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load the plansThe dashboard could not reach the server.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Continue to payment" })).toBeEnabled();
  });

  it("says when no plan is on offer", async () => {
    renderAt("/", asAdmin("none", { listPlans: () => Promise.resolve([]) }));
    expect(await screen.findByText("No plan is on offer yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue to payment" })).toBeNull();
  });
});

describe("a new workspace", () => {
  const SIDE: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Side project" };
  const OTHER: Organization = {
    id: "org_3",
    name: "Beta Labs",
    createdAt: 0,
    workspaces: [{ id: "ws_3", name: "Beta", closed: false }],
  };
  const choices = () =>
    within(within(screen.getByRole("main")).getByRole("group", { name: "Organization" }))
      .getAllByRole("radio")
      .map((radio) => radio.closest("label")?.textContent);
  const choose = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
    user.click(await screen.findByRole("radio", { name }));
  const create = async (user: ReturnType<typeof userEvent.setup>, name = "Side project") => {
    const field = await screen.findByLabelText("Workspace name");
    await user.clear(field);
    await user.type(field, name);
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
  };

  it("joins the organization of the current workspace by default, sharing its plan", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() => Promise.resolve(SIDE));
    renderAt("/workspaces/new", asAdmin("subscribed", {}, { createWorkspace }));
    const current = await screen.findByRole("radio", { name: "Acme Inc" });
    expect(current).toBeChecked();
    expect(current).toHaveAccessibleDescription(
      "Shares its plan, its emails each month, and its credits.",
    );
    expect(choices()).toEqual(["Acme Inc", "New organization"]);
    await create(user);
    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith("Side project", expect.any(String), "org_1"),
    );
  });

  it("lists a workspace created after the page was left, but neither opens nor shows it", async () => {
    const user = userEvent.setup();
    const made = deferred<Workspace>();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() => made.promise);
    const view = renderAt("/workspaces/new", asAdmin("subscribed", {}, { createWorkspace }));
    await create(user);
    expect(createWorkspace).toHaveBeenCalled();
    await leaveThenAnswer(
      view,
      screen.getByLabelText("Workspace name"),
      () => view.navigate("/events"),
      () => made.resolve(SIDE),
    );
    expect(view.location()).toBe("/events");
    // The page the person went to stays in the workspace they were in.
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    expect(await screen.findByRole("button", { name: "Side project" })).toBeInTheDocument();
    expect(localStorage.getItem("customer-lite.workspace")).not.toBe(SIDE.id);
  });

  it("starts a new organization when chosen, which must subscribe before its workspace opens", async () => {
    const user = userEvent.setup();
    const NEW: Organization = {
      id: "org_2",
      name: "Side project",
      createdAt: 0,
      workspaces: [{ id: SIDE.id, name: SIDE.name, closed: false }],
    };
    const made = { current: false };
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() => {
      made.current = true;
      return Promise.resolve(SIDE);
    });
    const getBilling = vi.fn((organizationId: string) =>
      Promise.resolve(billingOf(organizationId === NEW.id ? "none" : "subscribed", organizationId)),
    );
    renderAt(
      "/workspaces/new",
      asAdmin(
        getBilling,
        {},
        {
          createWorkspace,
          listWorkspaces: () =>
            Promise.resolve(made.current ? [TEST_WORKSPACE, SIDE] : [TEST_WORKSPACE]),
          listOrganizations: () =>
            Promise.resolve(made.current ? [ORGANIZATION, NEW] : [ORGANIZATION]),
        },
      ),
    );
    const fresh = await screen.findByRole("radio", { name: "New organization" });
    expect(fresh).toHaveAccessibleDescription(
      "Billed on its own: you choose a plan for it before you use the workspace. Your other organizations' plans and credits do not cover it.",
    );
    await choose(user, "New organization");
    await create(user);
    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith("Side project", expect.any(String), undefined),
    );
    expect(await subscribe()).toBeInTheDocument();
  });

  it("joins another organization the user administers when it is chosen", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() => Promise.resolve(SIDE));
    renderAt(
      "/workspaces/new",
      asAdmin(
        "subscribed",
        {},
        {
          createWorkspace,
          listOrganizations: () => Promise.resolve([ORGANIZATION, OTHER]),
        },
      ),
    );
    await screen.findByRole("radio", { name: "Acme Inc" });
    expect(choices()).toEqual(["Acme Inc", "Beta Labs", "New organization"]);
    await choose(user, "Beta Labs");
    await create(user);
    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith("Side project", expect.any(String), "org_3"),
    );
  });

  it("starts a new organization by default for a user who is not the current one's admin", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() => Promise.resolve(SIDE));
    const getBilling = vi.fn((organizationId: string) =>
      Promise.resolve(billingOf("subscribed", organizationId)),
    );
    renderAt(
      "/workspaces/new",
      asAdmin(
        getBilling,
        {},
        { createWorkspace, listOrganizations: () => Promise.resolve([OTHER]) },
      ),
    );
    const fresh = await screen.findByRole("radio", { name: "New organization" });
    expect(fresh).toBeChecked();
    // Whether plans are sold is read from the organization the user administers.
    expect(getBilling).toHaveBeenCalledWith("org_3");
    expect(fresh).toHaveAccessibleDescription(/you choose a plan for it/);
    expect(screen.getByRole("radio", { name: "Beta Labs" })).not.toBeChecked();
    await create(user);
    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith("Side project", expect.any(String), undefined),
    );
  });

  it("starts an organization of its own, with no choice, for a user who administers none", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() => Promise.resolve(SIDE));
    renderAt("/workspaces/new", { workspaces: stubWorkspaces({ createWorkspace }) });
    expect(await screen.findByText(/It starts/)).toHaveTextContent(
      "It starts a new organization, with you as its admin.",
    );
    expect(
      within(screen.getByRole("main")).queryByRole("group", { name: "Organization" }),
    ).toBeNull();
    await create(user);
    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith("Side project", expect.any(String), undefined),
    );
  });

  it("says nothing of plans where the installation sells none", async () => {
    renderAt(
      "/workspaces/new",
      asAdmin(() => Promise.reject(new BillingError("payments_unavailable"))),
    );
    expect(await screen.findByRole("radio", { name: "Acme Inc" })).toHaveAccessibleDescription(
      "Adds the workspace to this organization.",
    );
    expect(screen.getByRole("radio", { name: "New organization" })).toHaveAccessibleDescription(
      "Separate from your other organizations, with you as its admin.",
    );
  });

  it("keeps one idempotency key for each name in each organization", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>(() =>
      Promise.reject(new TypeError("offline")),
    );
    renderAt("/workspaces/new", asAdmin("subscribed", {}, { createWorkspace }));
    await create(user);
    await create(user);
    await choose(user, "New organization");
    await create(user);
    await choose(user, "Acme Inc");
    await create(user);
    await create(user, "Other");
    await create(user);
    await waitFor(() => expect(createWorkspace).toHaveBeenCalledTimes(6));
    const [first, again, other, back, renamed, last] = createWorkspace.mock.calls.map(
      ([, key]) => key,
    );
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    expect(back).toBe(first);
    expect(renamed).not.toBe(first);
    expect(last).toBe(first);
  });

  it("explains the workspace limit, whichever organization is chosen", async () => {
    const user = userEvent.setup();
    renderAt(
      "/workspaces/new",
      asAdmin(
        "subscribed",
        {},
        {
          createWorkspace: () => Promise.reject(new WorkspacesError("workspace_limit_reached")),
        },
      ),
    );
    await choose(user, "New organization");
    await create(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(/most workspaces/);
  });

  it("creates nothing until the organization is read, and offers Try again", async () => {
    const user = userEvent.setup();
    // The connection drops once the gate has read the plan, and comes back for Try again.
    const offline = { current: false };
    const listOrganizations = () =>
      offline.current ? Promise.reject(new TypeError("offline")) : Promise.resolve([ORGANIZATION]);
    const getBilling = () => {
      offline.current = true;
      return Promise.resolve(billingOf("subscribed"));
    };
    renderAt("/workspaces/new", asAdmin(getBilling, {}, { listOrganizations }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your organization");
    expect(screen.queryByLabelText("Workspace name")).toBeNull();
    offline.current = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radio", { name: "Acme Inc" })).toBeChecked();
  });

  it("creates nothing until it knows whether plans are sold, and offers Try again", async () => {
    const user = userEvent.setup();
    // The connection drops once the gate has read the plan, and comes back for Try again.
    const offline = { current: false };
    const getBilling = () => {
      if (offline.current) return Promise.reject(new TypeError("offline"));
      offline.current = true;
      return Promise.resolve(billingOf("subscribed"));
    };
    renderAt("/workspaces/new", asAdmin(getBilling));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load your organizationThe dashboard could not reach the server.",
    );
    expect(screen.queryByLabelText("Workspace name")).toBeNull();
    offline.current = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radio", { name: "Acme Inc" })).toBeChecked();
  });

  it("offers an organization whose workspaces are all closed", async () => {
    const CLOSED: Organization = {
      ...OTHER,
      workspaces: OTHER.workspaces.map((w) => ({ ...w, closed: true })),
    };
    renderAt(
      "/workspaces/new",
      asAdmin(
        "subscribed",
        {},
        { listOrganizations: () => Promise.resolve([ORGANIZATION, CLOSED]) },
      ),
    );
    expect(await screen.findByRole("radio", { name: "Beta Labs" })).not.toBeChecked();
  });

  it("says when the organization refuses the workspace", async () => {
    const user = userEvent.setup();
    renderAt(
      "/workspaces/new",
      asAdmin(
        "subscribed",
        {},
        {
          createWorkspace: () => Promise.reject(new WorkspacesError("not_found")),
        },
      ),
    );
    await create(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The workspace could not be added to this organization. Reload the page and try again.",
    );
  });
});

describe("the billing client on the API", () => {
  it("selects the organization by its header on every billing call", async () => {
    const requests: Request[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(new URL(String(input), "https://app.example.test"), init);
      requests.push(request);
      const body = request.url.endsWith("/plans")
        ? { plans: [] }
        : request.method === "POST"
          ? { url: "https://checkout.example.test/s/1", expiresAt: 1 }
          : { ...billingOf("none", "org_9") };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = createApiBillingClient({ fetch });
    await client.getBilling("org_9");
    await client.listPlans("org_9");
    await client.startCheckout("org_9", 10_000);
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.headers.get("Customer-Lite-Organization")).toBe("org_9");
    }
  });
});

describe("the fake billing", () => {
  it("starts a subscription once a Checkout's payment is reported", async () => {
    let now = 1_000;
    const fake = createFakeBillingClient({
      listOrganizations: () => Promise.resolve([ORGANIZATION]),
      paymentDelayMs: 500,
      now: () => now,
    });
    expect((await fake.getBilling(ORGANIZATION.id)).standing).toBe("none");
    const { url } = await fake.startCheckout(ORGANIZATION.id, SMALL!.emailsPerMonth);
    expect(url).toBe("/billing?organization=org_1&checkout=completed");
    expect(await fake.getBilling(ORGANIZATION.id)).toMatchObject({
      standing: "checkout_pending",
      pendingCheckout: { plan: SMALL },
    });
    // Its Checkout was paid as it opened, so another plan cannot close it, as the API answers.
    await expect(fake.startCheckout(ORGANIZATION.id, 20_000)).rejects.toMatchObject({
      code: "conflict",
    });
    now += 500;
    expect((await fake.getBilling(ORGANIZATION.id)).standing).toBe("subscribed");
  });

  it("answers a credit pack, as the API, only to a subscribed organization with an open workspace", async () => {
    let organization = ORGANIZATION;
    const fake = createFakeBillingClient({
      listOrganizations: () => Promise.resolve([organization]),
      paymentDelayMs: 0,
    });
    expect((await fake.getBilling(ORGANIZATION.id)).creditPack).toBeNull();
    await expect(fake.startCreditCheckout(ORGANIZATION.id, 1)).rejects.toMatchObject({
      code: "subscription_required",
    });
    await fake.startCheckout(ORGANIZATION.id, SMALL!.emailsPerMonth);
    expect((await fake.getBilling(ORGANIZATION.id)).creditPack).toEqual(FAKE_CREDIT_PACK);
    organization = {
      ...ORGANIZATION,
      workspaces: ORGANIZATION.workspaces.map((w) => ({ ...w, closed: true })),
    };
    expect((await fake.getBilling(ORGANIZATION.id)).creditPack).toBeNull();
    await expect(fake.startCreditCheckout(ORGANIZATION.id, 1)).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("answers payments_unavailable where no subscription is sold", async () => {
    const fake = createFakeBillingClient({
      listOrganizations: () => Promise.resolve([ORGANIZATION]),
      available: false,
    });
    await expect(fake.getBilling(ORGANIZATION.id)).rejects.toMatchObject({
      code: "payments_unavailable",
    });
  });
});

describe("the subscribe gate, after the fixes of its review", () => {
  it("opens once a slow read answers subscribed, never overtaken by the next poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const slow = deferred<Billing>();
    const getBilling = vi
      .fn<BillingClient["getBilling"]>()
      .mockResolvedValueOnce(billingOf("checkout_pending"))
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValue(billingOf("checkout_pending"));
    renderAt("/billing?organization=org_1&checkout=completed", asAdmin("none", { getBilling }));
    expect(await screen.findByText(WAITING)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3));
    // No read starts while the slow one is out.
    expect(getBilling).toHaveBeenCalledTimes(2);
    await act(async () => slow.resolve(billingOf("subscribed")));
    expect(await billingPage()).toBeInTheDocument();
  });

  it("makes paying again no longer the primary action while a payment is not confirmed", async () => {
    renderAt("/billing?organization=org_1&checkout=completed", asAdmin("none"));
    await screen.findByText(/Your payment is not confirmed yet/);
    expect(await screen.findByRole("button", { name: "Continue to payment" })).not.toHaveClass(
      "button-primary",
    );
  });

  it("offers every plan when an open Checkout's plan is no longer on offer", async () => {
    renderAt(
      "/",
      asAdmin("none", {
        getBilling: () =>
          Promise.resolve({
            ...billingOf("checkout_pending"),
            pendingCheckout: {
              expiresAt: EXPIRES,
              plan: { emailsPerMonth: 15_000, amountCents: 1_500, currency: "usd" },
            },
          }),
      }),
    );
    const radios = await screen.findAllByRole("radio");
    for (const radio of radios) expect(radio).toBeEnabled();
    expect(radios[0]).toBeChecked();
  });

  it("says a refused check left the user signed in, once the session check finds so", async () => {
    renderAt(
      "/",
      asAdmin(() => Promise.reject(new BillingError("unauthorized"))),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That was refused, but you are still signed in. Try again.",
    );
  });

  it("says why New workspace could not read the organization", async () => {
    // The server starts refusing once the gate has read the plan.
    const limited = { current: false };
    const listOrganizations = () =>
      limited.current
        ? Promise.reject(new WorkspacesError("rate_limited"))
        : Promise.resolve([ORGANIZATION]);
    const getBilling = () => {
      limited.current = true;
      return Promise.resolve(billingOf("subscribed"));
    };
    renderAt("/workspaces/new", asAdmin(getBilling, {}, { listOrganizations }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load your organizationThe server could not answer. Try again in a minute.",
    );
  });

  it("says the server is busy when New workspace finds it so", async () => {
    const busy = { current: false };
    const listOrganizations = () =>
      busy.current ? Promise.reject(serverBusy()) : Promise.resolve([ORGANIZATION]);
    const getBilling = () => {
      busy.current = true;
      return Promise.resolve(billingOf("subscribed"));
    };
    renderAt("/workspaces/new", asAdmin(getBilling, {}, { listOrganizations }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Could not load your organization${SERVER_BUSY_TEXT}`,
    );
  });
});
