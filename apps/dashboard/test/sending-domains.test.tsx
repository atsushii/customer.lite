// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import sending from "../../../docs/concepts/sending.md?raw";
import { CONTACT_URL_META_NAME, DOCS_URL_META_NAME } from "../src/help-links-meta";
import { SendingDomainsError } from "../src/sending-domains/fake-sending-domains-client";
import { formatDateTime } from "../src/ui/format";
import { removePageMeta, addPageMeta, renderAt } from "./render";
import {
  domain,
  fakeDomains,
  identityRecords,
  LIST,
  pageOf,
  workspaceAs,
} from "./sending-domain-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  removePageMeta();
  localStorage.clear();
  sessionStorage.clear();
});

async function table() {
  return within(await screen.findByRole("table", { name: "Sending domains" }));
}

function rowOf(name: string) {
  const link = screen.getByRole("link", { name });
  return within(link.closest("tr")!);
}

describe("the Sending domains page", () => {
  it("is in Settings under Sending, and explains why a domain is needed when there is none", async () => {
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fakeDomains([]) });
    expect(await screen.findByRole("heading", { level: 1, name: "Sending domains" })).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Sending domains" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(await screen.findByText("No sending domains yet")).toBeVisible();
    const main = screen.getByRole("main");
    expect(main).toHaveTextContent(
      "A workflow sends email only from a verified domain of this workspace: until the domain of its From address is verified, making the workflow live is refused with sender_not_verified.",
    );
    // One primary action: the empty state's.
    expect(within(main).getAllByRole("button", { name: "Add domain" })).toHaveLength(1);
  });

  it("lists each domain by name with its status in words and the API's word, and links to its page", async () => {
    const now = Date.now();
    renderAt(LIST, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({ id: "sdm_1", domain: "mail.example.com", lastCheckedAt: now - 60_000 }),
        domain({
          id: "sdm_2",
          domain: "example.org",
          status: "verified",
          verifiedAt: now,
          expiresAt: null,
          dnsWarningSince: now - 86_400_000,
          records: identityRecords("present"),
        }),
        domain({
          id: "sdm_3",
          domain: "example.net",
          status: "verified",
          managedBy: "operator",
          mailFromDomain: null,
          records: [],
        }),
        domain({
          id: "sdm_4",
          domain: "shop.example.net",
          status: "failed",
          failureReason: "domain_in_use",
          records: [],
        }),
      ]),
    });
    const rows = await table();
    expect(rows.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Domain",
      "Status",
      "Last checked",
    ]);
    expect(screen.getByRole("link", { name: "mail.example.com" })).toHaveAttribute(
      "href",
      pageOf("sdm_1"),
    );
    const pending = rowOf("mail.example.com");
    expect(pending.getByText("Waiting for the ownership record")).toBeVisible();
    expect(pending.getByText("pending_ownership")).toHaveClass("mono");
    expect(pending.getByText(formatDateTime(now - 60_000))).toBeVisible();

    const warned = rowOf("example.org");
    expect(warned.getByText("Verified")).toBeVisible();
    expect(
      warned.getByText(/^A record needs attention since .*\. Sending continues\.$/),
    ).toBeVisible();

    const operator = rowOf("example.net");
    expect(operator.getByText("Set up by your installation’s operator")).toBeVisible();
    expect(operator.getByText("Not yet")).toBeVisible();

    expect(rowOf("shop.example.net").getByText("Failed")).toBeVisible();
    // The page's one primary action is in its header, now that the list has domains.
    expect(screen.getByRole("button", { name: "Add domain" })).toHaveClass("button-primary");
  });

  it("adds a domain written as an address, and opens its page with the TXT record to publish", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([]);
    const add = vi.spyOn(fake, "addSendingDomain");
    const view = renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    const field = screen.getByRole("textbox", { name: "Domain" });
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(
      "Such as example.com. An address (jane@example.com) or a URL (https://example.com/pricing) is reduced to its domain. A subdomain such as mail.example.com is a domain of its own.",
    );
    await user.type(field, "Jane@Example.COM{Enter}");
    expect(add).toHaveBeenCalledWith("ws_1", "Jane@Example.COM");
    await waitFor(() => expect(view.location()).toMatch(/^\/settings\/sending-domains\/sdm_/));
    expect(await screen.findByRole("heading", { level: 1, name: "example.com" })).toBeVisible();
    expect(screen.getByRole("table", { name: "Ownership" })).toHaveTextContent("_customer-lite");
  });

  it("shows the API's reason, with its code, when a domain is refused, and keeps what was typed", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([]);
    vi.spyOn(fake, "addSendingDomain").mockRejectedValue(
      new SendingDomainsError(
        "sending_domain_refused",
        "co.uk is a public suffix, under which anyone can register a domain: add a domain you registered under it, such as yourcompany.co.uk",
      ),
    );
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    await user.type(screen.getByRole("textbox", { name: "Domain" }), "co.uk{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Not added: co.uk is a public suffix, under which anyone can register a domain: add a domain you registered under it, such as yourcompany.co.uk.",
    );
    expect(within(alert).getByText("sending_domain_refused")).toHaveClass("mono");
    expect(screen.getByRole("textbox", { name: "Domain" })).toHaveValue("co.uk");
  });

  it("puts an invalid domain's issue under the field", async () => {
    const user = userEvent.setup();
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fakeDomains([]) });
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    const field = screen.getByRole("textbox", { name: "Domain" });
    await user.type(field, "not a domain{Enter}");
    await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
    expect(field).toHaveAccessibleDescription(/^must be a domain name such as example\.com/);
  });

  it("says where the installation sets domains up by hand, and links its contact", async () => {
    addPageMeta(CONTACT_URL_META_NAME, "https://example.test/contact/");
    const user = userEvent.setup();
    const fake = fakeDomains([]);
    vi.spyOn(fake, "addSendingDomain").mockRejectedValue(
      new SendingDomainsError("provisioning_unavailable", "by hand"),
    );
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    await user.type(screen.getByRole("textbox", { name: "Domain" }), "example.com{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Not added: this installation sets up sending domains by hand. Ask its operator to add yours.",
    );
    expect(within(alert).getByRole("link", { name: /Contact support/ })).toHaveAttribute(
      "href",
      "https://example.test/contact/",
    );
  });

  it("lets a member read the domains but not add one", async () => {
    renderAt(LIST, {
      workspaces: workspaceAs("member"),
      sendingDomains: fakeDomains([domain()], { role: "member" }),
    });
    await table();
    expect(
      screen.getByText("Only admins can add, check, or remove a sending domain."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add domain" })).toBeNull();
  });

  it("tells a member with no domain to ask an admin, with no action", async () => {
    renderAt(LIST, {
      workspaces: workspaceAs("member"),
      sendingDomains: fakeDomains([], { role: "member" }),
    });
    expect(await screen.findByText("No sending domains yet")).toBeVisible();
    expect(screen.getByRole("main")).toHaveTextContent(
      "Ask an admin of this workspace to add one.",
    );
    expect(screen.queryByRole("button", { name: "Add domain" })).toBeNull();
  });

  it("says when the list cannot be read, with Try again", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    const list = vi
      .spyOn(fake, "listSendingDomains")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fake });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not read the sending domains");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await table();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("links how sending domains work in the docs, where the installation has docs", async () => {
    addPageMeta(DOCS_URL_META_NAME, "https://docs.example.test/");
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fakeDomains([]) });
    expect(await screen.findByRole("link", { name: /How sending domains work/ })).toHaveAttribute(
      "href",
      "https://docs.example.test/concepts/sending/#verified-sending-domains",
    );
  });

  it("links no docs where the installation has none", async () => {
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fakeDomains([]) });
    await screen.findByText("No sending domains yet");
    expect(screen.queryByText(/How sending domains work/)).toBeNull();
  });

  it("re-reads the list when an add was not answered, which may have added it", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([]);
    vi.spyOn(fake, "addSendingDomain").mockRejectedValue(new TypeError("Failed to fetch"));
    const list = vi.spyOn(fake, "listSendingDomains");
    renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    const reads = list.mock.calls.length;
    await user.type(screen.getByRole("textbox", { name: "Domain" }), "example.com{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^The domain may not have been added/,
    );
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(reads));
  });

  it("links a section the docs have", () => {
    expect(sending).toContain("\n## Verified sending domains\n");
  });
});
