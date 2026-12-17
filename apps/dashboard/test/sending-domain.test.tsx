// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeSendingDomainsClient,
  SendingDomainsError,
} from "../src/sending-domains/fake-sending-domains-client";
import { formatDateTime, formatTime } from "../src/ui/format";
import { renderAt } from "./render";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";
import {
  domain,
  fakeDomains,
  identityRecords,
  LIST,
  pageOf,
  queued,
  record,
  workspaceAs,
} from "./sending-domain-fixtures";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const PAGE = pageOf("sdm_1");

function summary() {
  return within(screen.getByRole("list", { name: "Summary" }));
}

/** The value of the summary item labelled `label`. */
function summaryValue(label: string) {
  const item = summary().getByText(label).closest("li")!;
  return item.querySelector(".summary-value")!;
}

describe("a sending domain's page", () => {
  it("shows the ownership record to publish, by its host relative to the domain, with copy buttons", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fakeDomains([domain()]) });
    expect(await screen.findByRole("heading", { level: 1, name: "example.com" })).toBeVisible();
    expect(summaryValue("Status")).toHaveTextContent("Waiting for the ownership record");
    expect(summaryValue("Ownership")).toHaveTextContent("Waiting for the TXT record");
    const panel = screen.getByRole("region", { name: "What to do now" });
    expect(panel).toHaveTextContent(
      /Publish the TXT record below at your DNS host\. We check for it about every 15 minutes, or now with Check now\. It must be seen by .+, or the domain expires\.$/,
    );
    const table = within(screen.getByRole("table", { name: "Ownership" }));
    expect(table.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Type",
      "Host",
      "Value",
      "State",
    ]);
    expect(table.getByText("_customer-lite")).toBeVisible();
    expect(table.getByText("_customer-lite.example.com")).toBeVisible();
    expect(table.getByText("Unchecked")).toBeVisible();
    await user.click(table.getByRole("button", { name: "Copy host _customer-lite" }));
    expect(await navigator.clipboard.readText()).toBe("_customer-lite");
    await user.click(table.getByRole("button", { name: "Copy value of TXT _customer-lite" }));
    expect(await navigator.clipboard.readText()).toBe("customer-lite-verification=dv_abc123");
    expect(table.getAllByRole("status").some((s) => s.textContent === "Copied.")).toBe(true);
  });

  it("says how a host is read under a parent zone, and that a record must be DNS only", async () => {
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fakeDomains([domain()]) });
    const records = await screen.findByRole("region", { name: "DNS records" });
    expect(records).toHaveTextContent(
      "Host is relative to example.com, as most DNS hosts ask for it; @ is the domain itself. If your DNS host manages a parent domain (example.com for mail.example.com), add the subdomain to each host (bounce.mail, and mail for @), or enter the full name.",
    );
    expect(records).toHaveTextContent(
      "On Cloudflare, set every record to DNS only (grey cloud), never Proxied (orange cloud); on any other DNS host that can proxy, turn proxying off. A proxied record never verifies.",
    );
  });

  it("groups the DKIM, bounce and DMARC records with each step's state, and gives a proxied record's advice", async () => {
    const records = identityRecords("present");
    records[1] = {
      ...records[1]!,
      state: "proxied",
      advice:
        "Set this record to DNS only (grey cloud on Cloudflare): while it is proxied, the record is hidden and never verifies.",
    };
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ status: "pending_dns", records })]),
    });
    await screen.findByRole("heading", { level: 1, name: "example.com" });
    expect(summaryValue("Ownership")).toHaveTextContent("Proven");
    expect(summaryValue("DKIM")).toHaveTextContent("Waiting for these records");
    expect(summaryValue("Bounce domain (MAIL FROM)")).toHaveTextContent(
      "Published, waiting for the provider",
    );
    const dkim = within(screen.getByRole("table", { name: "DKIM" }));
    const proxied = within(dkim.getByText("k2._domainkey").closest("tr")!);
    expect(proxied.getByText("Proxied")).toBeVisible();
    expect(
      proxied.getByText(
        "Set this record to DNS only (grey cloud on Cloudflare): while it is proxied, the record is hidden and never verifies.",
      ),
    ).toBeVisible();
    const bounce = within(screen.getByRole("table", { name: "Bounce domain (MAIL FROM)" }));
    expect(bounce.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Type",
      "Host",
      "Value",
      "Priority",
      "State",
    ]);
    expect(bounce.getByText("10")).toBeVisible();
    expect(screen.getByRole("table", { name: "DMARC (recommended)" })).toBeVisible();
  });

  it("warns on a verified domain whose records went missing, and says sending continues", async () => {
    const records = identityRecords("present");
    records[0] = { ...records[0]!, state: "missing", advice: "Publish this record." };
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({
          status: "verified",
          verifiedAt: Date.now() - 86_400_000,
          expiresAt: null,
          dnsWarningSince: Date.now() - 3_600_000,
          records,
        }),
      ]),
    });
    const panel = await screen.findByRole("region", { name: "What to do now" });
    expect(panel).toHaveTextContent(
      /Since .+, our daily check finds a record below missing, changed, or proxied\. Sending from this domain continues\. Fix the records below; the next daily check clears this warning\.$/,
    );
    expect(summaryValue("Status")).toHaveTextContent("Verified");
    expect(summaryValue("DKIM")).toHaveTextContent("Verified, a record needs attention");
  });

  it("says a verified domain can send, with no panel", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({
          status: "verified",
          verifiedAt: Date.now(),
          expiresAt: null,
          records: identityRecords("present"),
        }),
      ]),
    });
    expect(
      await screen.findByText(/^Verified: workflows can send from any address at/),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "What to do now" })).toBeNull();
  });

  it("checks now, reads the domain again a few seconds later, and waits a minute before the next check", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([domain()]);
    const verify = vi.spyOn(fake, "verifySendingDomain");
    const get = vi.spyOn(fake, "getSendingDomain");
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    const check = await screen.findByRole("button", { name: "Check now" });
    expect(summaryValue("Last checked")).toHaveTextContent("Not yet");
    await user.click(check);
    expect(verify).toHaveBeenCalledWith("ws_1", "sdm_1");
    expect(await screen.findByText(/^Checking example\.com\./)).toBeVisible();
    expect(check).toHaveFocus();
    const reads = get.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads));
    // The fake's check found the TXT record: the domain waits for its other records now.
    expect(await screen.findByRole("table", { name: "DKIM" })).toBeVisible();
    expect(check).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText(
        /^Checked at .+\. A check runs at most once a minute: Check now works again at .+\.$/,
      ),
    ).toBeVisible();
    await user.click(check);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("says when there is nothing to check now, rather than waiting for a check that was not queued", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([
      domain({ status: "pending_dns", records: identityRecords("present") }),
    ]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => ({
      ...domain({ status: "pending_dns", records: identityRecords("present") }),
      check: { outcome: "on_schedule", nextAllowedAt: null },
    }));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    expect(
      await screen.findByText(
        "Nothing to check now: the email provider checks this domain's records on its own schedule.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/^Checking example\.com\./)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.queryByText(/has not finished yet/)).toBeNull();
  });

  it("drops the nothing-to-check line once the domain read again is in another status", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain({ status: "provisioning", records: identityRecords() })]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => ({
      ...domain({ status: "provisioning", records: identityRecords() }),
      check: { outcome: "on_schedule", nextAllowedAt: null },
    }));
    // Set up at the provider by the time the page reads it again.
    const get = vi
      .spyOn(fake, "getSendingDomain")
      .mockImplementationOnce(async () =>
        domain({ status: "provisioning", records: identityRecords() }),
      )
      .mockImplementation(async () =>
        domain({ status: "pending_dns", records: identityRecords() }),
      );
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.queryByText(/^Nothing to check now/)).toBeNull());
  });

  it("does not say a queued check has not finished when the domain read again was claimed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => queued(domain()));
    // The TXT record was seen: the claim clears lastCheckedAt, so it is null before and after.
    vi.spyOn(fake, "getSendingDomain")
      .mockImplementationOnce(async () => domain())
      .mockImplementation(async () =>
        domain({ status: "provisioning", records: identityRecords() }),
      );
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByText(/has not finished yet/)).toBeNull();
  });

  it("says a verified domain is checked daily when Check now has nothing to check", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain({ status: "verified", records: identityRecords("present") })]);
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    expect(
      await screen.findByText(
        "Nothing to check now: a verified domain's records are checked daily.",
      ),
    ).toBeVisible();
  });

  it("says a domain being set up is checked once that is done when Check now has nothing to check", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain({ status: "provisioning", records: identityRecords() })]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => ({
      ...domain({ status: "provisioning", records: identityRecords() }),
      check: { outcome: "on_schedule", nextAllowedAt: null },
    }));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    expect(
      await screen.findByText(
        "Nothing to check now: the domain is being set up with the email provider, and its records are checked once that is done.",
      ),
    ).toBeVisible();
  });

  it("reads the domain again at once when it was checked moments ago, without waiting", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    const last = Date.now() - 5_000;
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => ({
      ...domain({ lastCheckedAt: last }),
      check: { outcome: "checked_recently", nextAllowedAt: last + 60_000 },
    }));
    // Read as unchecked when the page opens; the check another tab asked for shows on the next read.
    const get = vi
      .spyOn(fake, "getSendingDomain")
      .mockImplementationOnce(async () => domain())
      .mockImplementation(async () => domain({ lastCheckedAt: last }));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));
    expect(
      await screen.findByText(
        `Checked at ${formatTime(last)}. A check runs at most once a minute: Check now works again at ${formatTime(last + 60_000)}.`,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/^Checking example\.com\./)).toBeNull();
  });

  it("says a check was refused for the last minute's check when the clocks keep the button free", async () => {
    const user = userEvent.setup();
    // The browser's clock is ahead: it sees the last check as more than a minute old.
    const last = Date.now() - 90_000;
    const fake = fakeDomains([domain({ lastCheckedAt: last })]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => ({
      ...domain({ lastCheckedAt: last }),
      check: { outcome: "checked_recently", nextAllowedAt: last + 60_000 },
    }));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    expect(
      await screen.findByText(
        `A check ran less than a minute ago, so its result is the one shown. A check runs at most once a minute: Check now works again at ${formatTime(last + 60_000)}.`,
      ),
    ).toBeVisible();
  });

  it("holds Check now within a minute of the last check, and says when it works again", async () => {
    const last = Date.now() - 20_000;
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ lastCheckedAt: last })]),
    });
    expect(await screen.findByRole("button", { name: "Check now" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.getByText(
        `Checked at ${formatTime(last)}. A check runs at most once a minute: Check now works again at ${formatTime(last + 60_000)}.`,
      ),
    ).toBeVisible();
  });

  it("removes a domain not yet claimed after a confirmation, and says so on the list", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain()]),
    });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent ===
            "Remove example.com? Workflows can no longer send from it: a verified domain stops being verified at once. This cannot be undone.",
      ),
    ).toBeVisible();
    const confirm = screen.getByRole("button", { name: "Confirm remove" });
    expect(confirm).toHaveFocus();
    await user.click(confirm);
    await waitFor(() => expect(view.location()).toBe(LIST));
    expect(await screen.findByText("Removed example.com.")).toBeVisible();
  });

  it("says a verified domain is being removed, and keeps the focus on what it says", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({ status: "verified", records: identityRecords("present") }),
      ]),
    });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    const said = await screen.findByText(
      "Removing example.com. It stops sending within minutes, and is gone once the email provider has deleted it.",
    );
    await waitFor(() => expect(said).toHaveFocus());
    expect(await screen.findByText("Being removed")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remove domain" })).toBeNull();
  });

  it("returns the focus to Remove domain on Cancel", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fakeDomains([domain()]) });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Remove domain" })).toHaveFocus();
  });

  it("explains a removal refused while the domain still sends, and how to resolve it", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains(
        [
          domain({
            status: "verified",
            verifiedAt: 0,
            expiresAt: null,
            records: identityRecords("present"),
          }),
        ],
        { inUse: ["sdm_1"] },
      ),
    });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/^Not removed\. This domain is still used to send: /);
    // The API's own words name the workflows and how to stop them.
    expect(alert).toHaveTextContent(/welcome \(project prj_fake1\)/);
    expect(alert).toHaveTextContent(
      "The dashboard has no pause button yet: ask your AI assistant, or use the API, to pause those workflows or the project's sending, or make a new version live that sends from another verified domain. Then remove the domain again.",
    );
    expect(within(alert).getByText("domain_in_use_by_sends")).toHaveClass("mono");
  });

  it("shows a member the records but no Check now or Remove", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs("member"),
      sendingDomains: fakeDomains([domain()], { role: "member" }),
    });
    await screen.findByRole("table", { name: "Ownership" });
    expect(
      screen.getByText("Only admins can add, check, or remove a sending domain."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove domain" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();
  });

  it("says the operator set up an operator's domain, with nothing to publish or remove", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({
          status: "verified",
          managedBy: "operator",
          mailFromDomain: null,
          records: [],
          expiresAt: null,
        }),
      ]),
    });
    expect(
      await screen.findByText(
        "Set up by your installation’s operator, who also removes it. It has no records to publish here.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "DNS records" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove domain" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("offers to add an expired domain again, which starts over", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain({ status: "expired", expiresAt: null, records: [] })]);
    const add = vi.spyOn(fake, "addSendingDomain");
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    expect(
      await screen.findByText("Not verified in time. Add it again to start over with new records."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Add again" }));
    expect(add).toHaveBeenCalledWith("ws_1", "example.com");
    expect(await screen.findByRole("table", { name: "Ownership" })).toBeVisible();
  });

  it("names the operator for a domain another workspace holds", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({ status: "failed", failureReason: "domain_in_use", records: [], expiresAt: null }),
      ]),
    });
    expect(
      await screen.findByText(
        "Another workspace, or a parent domain of it, is set up already. If the domain is yours, contact your installation’s operator.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add again" })).toBeNull();
  });

  // ADR 0077: the API answers a provider-neutral reason, which the page says in words.
  it("says in words why a domain's setup failed, with Add again", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({ status: "failed", failureReason: "setup_failed", records: [], expiresAt: null }),
      ]),
    });
    expect(
      await screen.findByText(
        "Failed (its setup for sending did not complete). Add it again to start over with new records.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Add again" })).toBeVisible();
  });

  it.each([
    ["revoked", "Failed (revoked by the email provider)."],
    // A reason this build does not know yet is shown as the API gives it.
    ["new_reason", "Failed (new_reason)."],
  ])("says the failure %s in words, or as it is", async (failureReason, words) => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({
          status: "failed",
          failureReason: failureReason as "revoked",
          records: [],
          expiresAt: null,
        }),
      ]),
    });
    expect(
      await screen.findByText(new RegExp(`^${words.replace(/[().]/g, "\\$&")}`)),
    ).toBeVisible();
  });

  it("says a domain is not found, also for another workspace's", async () => {
    // The user is an admin of another workspace too, which has the domain `sdm_other`.
    const fake = createFakeSendingDomainsClient({
      roleOf: async (id) => (id === "ws_1" || id === "ws_other" ? "admin" : null),
      domains: { ws_1: [], ws_other: [domain({ id: "sdm_other" })] },
    });
    expect(await fake.getSendingDomain("ws_other", "sdm_other")).toBeDefined();
    renderAt(pageOf("sdm_other"), { workspaces: workspaceAs(), sendingDomains: fake });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sending domain not found" }),
    ).toBeVisible();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Sending domains" }),
    ).toHaveAttribute("href", LIST);
  });

  it("explains a check refused for a domain being removed", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "verifySendingDomain").mockRejectedValue(
      new SendingDomainsError("conflict", "this domain is being removed, so it is not checked"),
    );
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not checked: this domain is being removed, so it is not checked.",
    );
  });

  it("shows the API's words for each record state", async () => {
    const records = [
      record("dkim", "CNAME", "a._domainkey", "a.dkim", { state: "present", advice: null }),
      record("dkim", "CNAME", "b._domainkey", "b.dkim", { state: "mismatch", advice: "x" }),
      record("dkim", "CNAME", "c._domainkey", "c.dkim", { state: "missing", advice: "y" }),
    ];
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ status: "pending_dns", records })]),
    });
    const dkim = within(await screen.findByRole("table", { name: "DKIM" }));
    for (const word of ["Present", "Mismatch", "Missing"])
      expect(dkim.getByText(word)).toBeVisible();
  });
});

describe("a sending domain's page, when the answer is not the one asked for", () => {
  it("says a removal may not have happened when the server did not answer, and reads the domain again", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "removeSendingDomain").mockRejectedValue(new TypeError("Failed to fetch"));
    const get = vi.spyOn(fake, "getSendingDomain");
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    const reads = get.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The domain may not have been removed: no answer came from the server, or it failed. The page reads it again.",
    );
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads));
  });

  it("says the server is busy on a busy removal, and reads the domain again", async () => {
    // The removal's first step may have committed before a later one found the store busy.
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "removeSendingDomain").mockRejectedValue(serverBusy());
    const get = vi.spyOn(fake, "getSendingDomain");
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    const reads = get.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads));
  });

  it("reads a server error on remove as an unknown outcome, not as a refusal", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "removeSendingDomain").mockRejectedValue(
      new SendingDomainsError("internal_error", "internal error"),
    );
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^The domain may not have been removed/,
    );
  });

  it("takes a removal answered not found as done, and opens the list", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "removeSendingDomain").mockRejectedValue(
      new SendingDomainsError("not_found", "sending domain not found"),
    );
    // Gone from the workspace's list too: removed by an assistant over MCP, say.
    vi.spyOn(fake, "listSendingDomains").mockResolvedValue([]);
    const view = renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    await waitFor(() => expect(view.location()).toBe(LIST));
    expect(await screen.findByText("Removed example.com.")).toBeVisible();
  });

  it("says the domain is gone when a read again answers not found", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await screen.findByRole("button", { name: "Refresh" });
    // Removed elsewhere, by an assistant over MCP, say.
    vi.spyOn(fake, "getSendingDomain").mockRejectedValue(
      new SendingDomainsError("not_found", "sending domain not found"),
    );
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sending domain not found" }),
    ).toBeVisible();
  });

  it("does not say Removed again after Back", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain()]),
    });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByText("Removed example.com.")).toBeVisible();
    // The list forgets the notice with a navigation of its own, from an effect: once it has, the
    // entry Back returns to has no notice, and that navigation cannot undo the one below.
    await waitFor(() => expect(view.historyState()).toBeNull());
    await view.navigate("/settings/sending");
    expect(await screen.findByRole("heading", { level: 1, name: "Sending safety" })).toBeVisible();
    await view.back();
    expect(await screen.findByText("No sending domains yet")).toBeVisible();
    expect(screen.queryByText("Removed example.com.")).toBeNull();
  });

  it("opens the new domain when Add again answers another one", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain({ status: "expired", expiresAt: null, records: [] })]);
    vi.spyOn(fake, "addSendingDomain").mockResolvedValue(domain({ id: "sdm_2" }));
    const view = renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add again" }));
    await waitFor(() => expect(view.location()).toBe(pageOf("sdm_2")));
  });

  it("moves the focus to the title when Add again starts the domain over in place", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ status: "expired", expiresAt: null, records: [] })]),
    });
    await user.click(await screen.findByRole("button", { name: "Add again" }));
    expect(await screen.findByRole("table", { name: "Ownership" })).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "example.com" })).toHaveFocus(),
    );
  });

  it("does not open a domain added after the page was left", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([]);
    let answer: (added: ReturnType<typeof domain>) => void = () => {};
    vi.spyOn(fake, "addSendingDomain").mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const view = renderAt(LIST, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add domain" }));
    await user.type(screen.getByRole("textbox", { name: "Domain" }), "example.com{Enter}");
    await view.navigate("/settings/sending");
    expect(await screen.findByRole("heading", { level: 1, name: "Sending safety" })).toBeVisible();
    await act(async () => answer(domain()));
    expect(view.location()).toBe("/settings/sending");
  });

  it("says a verified domain is verified when a record went unchecked, with no warning", async () => {
    const records = identityRecords("present").map((r) =>
      r.purpose === "dkim" ? { ...r, state: "unchecked" as const, advice: "not checked" } : r,
    );
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ status: "verified", records, expiresAt: null })]),
    });
    await waitFor(() =>
      expect(screen.getByRole("main")).toHaveTextContent(
        "Verified: workflows can send from any address at example.com.",
      ),
    );
    expect(summaryValue("DKIM")).toHaveTextContent(/^Verified$/);
  });

  it.each([
    [
      { waitingReason: "sending_held" as const },
      "Your TXT record was found. The domain is set up at the next check once your installation’s operator releases this account’s sending; if not by then, it expires on its deadline.",
      "TXT record found",
    ],
    [
      { status: "provisioning" as const },
      "Ownership is proven. The email provider is setting the domain up; its DKIM and bounce domain records show here within minutes.",
      "Proven",
    ],
  ])("says what a domain waits for: %o", async (overrides, sentence, ownership) => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain(overrides)]),
    });
    expect(await screen.findByText(sentence)).toBeVisible();
    expect(summaryValue("Ownership")).toHaveTextContent(ownership);
  });

  it("says a domain being removed stops sending within minutes", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([
        domain({ status: "removing", removalReason: "removed", records: [] }),
      ]),
    });
    expect(
      await screen.findByText(
        "Being removed (removed by an admin). It stops sending within minutes.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "Remove domain" })).toBeNull();
  });
});

describe("a sending domain's page, on a second look", () => {
  it("asks for a plan while the TXT record waits on one, by the deadline", async () => {
    const expiresAt = Date.now() + 40 * 3_600_000;
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ waitingReason: "no_plan", expiresAt })]),
    });
    const panel = await screen.findByRole("region", { name: "What to do now" });
    expect(panel).toHaveTextContent(
      `Your TXT record was found. The domain is set up at the next check once your organization has a plan, under Billing. Get one by ${formatDateTime(expiresAt)}, or the domain expires.`,
    );
    expect(within(panel).getByRole("link", { name: "Billing" })).toHaveAttribute(
      "href",
      "/billing",
    );
    expect(summaryValue("Status")).toHaveTextContent("TXT record found, waiting for a plan");
  });

  it("asks to verify or remove another domain while the TXT record waits on the domain limits", async () => {
    const expiresAt = Date.now() + 40 * 3_600_000;
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ waitingReason: "domain_limit", expiresAt })]),
    });
    const panel = await screen.findByRole("region", { name: "What to do now" });
    expect(panel).toHaveTextContent(
      `Your TXT record was found, but this workspace is at its limit on sending domains. The domain is set up at the next check once there is room: when one of its domains being set up is verified, or, at the limit on all its domains, when one is removed, expires, or fails. That must happen by ${formatDateTime(expiresAt)}, or the domain expires.`,
    );
    expect(summaryValue("Status")).toHaveTextContent(
      "TXT record found, waiting for the domain limit",
    );
  });

  it("does not claim a removal when the workspace itself answers not found", async () => {
    const user = userEvent.setup();
    let member = true;
    const fake = createFakeSendingDomainsClient({
      roleOf: async (id) => (id === "ws_1" && member ? "admin" : null),
      domains: { ws_1: [domain()] },
    });
    const view = renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    member = false;
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Not removed: workspace not found/);
    expect(view.location()).toBe(PAGE);
  });

  it("reads the workspaces again when a removal answers that the workspace is not found", async () => {
    const user = userEvent.setup();
    let member = true;
    const fake = createFakeSendingDomainsClient({
      roleOf: async (id) => (id === "ws_1" && member ? "admin" : null),
      domains: { ws_1: [domain()] },
    });
    const workspaces = workspaceAs();
    const listWorkspaces = vi.spyOn(workspaces, "listWorkspaces");
    renderAt(PAGE, { workspaces, sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    const reads = listWorkspaces.mock.calls.length;
    member = false;
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Not removed: workspace not found/);
    await waitFor(() => expect(listWorkspaces.mock.calls.length).toBeGreaterThan(reads));
  });

  it("says a domain ID that is not one is not found", async () => {
    const fake = fakeDomains([]);
    vi.spyOn(fake, "getSendingDomain").mockRejectedValue(
      new SendingDomainsError("validation_error", "invalid input"),
    );
    renderAt(pageOf("x".repeat(80)), { workspaces: workspaceAs(), sendingDomains: fake });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sending domain not found" }),
    ).toBeVisible();
  });

  it("lets Check now work again once the minute is up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      sendingDomains: fakeDomains([domain({ lastCheckedAt: Date.now() - 50_000 })]),
    });
    const check = await screen.findByRole("button", { name: "Check now" });
    expect(check).toHaveAttribute("aria-disabled", "true");
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(check).not.toHaveAttribute("aria-disabled", "true");
  });

  it("does not hold Check now for longer than a minute when the clocks differ", async () => {
    renderAt(PAGE, {
      workspaces: workspaceAs(),
      // The server's clock is ahead of the browser's.
      sendingDomains: fakeDomains([domain({ lastCheckedAt: Date.now() + 10 * 60_000 })]),
    });
    expect(await screen.findByRole("button", { name: "Check now" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("says when the check has not run yet by the time the page reads again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([domain()]);
    // The API takes the check and runs it later: the domain reads as it was.
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => queued(domain()));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(
      await screen.findByText(
        "The check has not finished yet. Refresh in a minute for its result.",
      ),
    ).toBeVisible();
  });

  it("moves the focus to the title when a check's result takes Check now away", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => queued(domain()));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    const check = await screen.findByRole("button", { name: "Check now" });
    vi.spyOn(fake, "getSendingDomain").mockResolvedValue(
      domain({ status: "failed", failureReason: "domain_in_use", records: [], expiresAt: null }),
    );
    await user.click(check);
    expect(check).toHaveFocus();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Check now" })).toBeNull());
    expect(screen.getByRole("heading", { level: 1, name: "example.com" })).toHaveFocus();
  });

  it("does not move the focus when a check's result takes Check now away after the user moved on", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => queued(domain()));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    const check = await screen.findByRole("button", { name: "Check now" });
    vi.spyOn(fake, "getSendingDomain").mockResolvedValue(
      domain({ status: "failed", failureReason: "domain_in_use", records: [], expiresAt: null }),
    );
    await user.click(check);
    // While the check runs, the user tabs on to the navigation, then clicks plain text, which
    // leaves the focus on the body as an unmounted control would.
    const nav = screen.getByRole("navigation", { name: "Main" });
    const elsewhere = within(nav).getByRole("link", { name: "Sending domains" });
    act(() => elsewhere.focus());
    act(() => elsewhere.blur());
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Check now" })).toBeNull());
    expect(screen.getByRole("heading", { level: 1, name: "example.com" })).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  it("reads the domain again after a refused check, which may be stale", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "verifySendingDomain").mockRejectedValue(
      new SendingDomainsError("conflict", "this domain is being removed, so it is not checked"),
    );
    const get = vi.spyOn(fake, "getSendingDomain");
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    const check = await screen.findByRole("button", { name: "Check now" });
    const reads = get.mock.calls.length;
    await user.click(check);
    await screen.findByRole("alert");
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(reads));
  });

  it("shows Add again's refusal with its code", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([domain({ status: "expired", expiresAt: null, records: [] })]);
    vi.spyOn(fake, "addSendingDomain").mockRejectedValue(
      new SendingDomainsError("domain_limit_reached", "this workspace has 10 sending domains"),
    );
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Add again" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not added: this workspace has 10 sending domains.");
    expect(within(alert).getByText("domain_limit_reached")).toHaveClass("mono");
  });
});

describe("a sending domain's page, on a third look", () => {
  it("does not say a check is unfinished when a Refresh during the wait already showed it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fake = fakeDomains([domain()]);
    vi.spyOn(fake, "verifySendingDomain").mockImplementation(async () => queued(domain()));
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Check now" }));
    // The check ran at once; a Refresh 2 seconds in shows it.
    vi.spyOn(fake, "getSendingDomain").mockResolvedValue(domain({ lastCheckedAt: Date.now() }));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await screen.findByText(/^Checked at /)).toBeVisible();
    expect(screen.queryByText(/has not finished yet/)).toBeNull();
  });

  it("moves the focus to the title when a removal with no answer turns out to be under way", async () => {
    const user = userEvent.setup();
    const fake = fakeDomains([
      domain({ status: "verified", records: identityRecords("present"), expiresAt: null }),
    ]);
    vi.spyOn(fake, "removeSendingDomain").mockRejectedValue(
      new SendingDomainsError("internal_error", "internal error"),
    );
    renderAt(PAGE, { workspaces: workspaceAs(), sendingDomains: fake });
    await user.click(await screen.findByRole("button", { name: "Remove domain" }));
    vi.spyOn(fake, "getSendingDomain").mockResolvedValue(
      domain({ status: "removing", removalReason: "removed", records: [] }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    expect(await screen.findByText(/^Being removed \(/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "example.com" })).toHaveFocus(),
    );
  });
});
