// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import { DOCS_URL_META_NAME } from "../src/help-links-meta";
import apiReference from "../../../docs/api/reference.md?raw";
import { addPageMeta, removePageMeta, renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";

const PAGES = [
  { path: "/", title: "Overview" },
  { path: "/workflows", title: "Workflows" },
  { path: "/workflows/welcome", title: "Workflow not found" },
  { path: "/messages", title: "Messages" },
  { path: "/messages/msg_1", title: "Message not found" },
  { path: "/customers", title: "Customers" },
  { path: "/customers/user_1", title: "Customer not found" },
  { path: "/events", title: "Events" },
  { path: "/settings/members", title: "Members" },
  { path: "/workspaces/new", title: "New workspace" },
  { path: "/settings/sending", title: "Sending safety" },
  { path: "/settings/sending-domains", title: "Sending domains" },
  { path: "/settings/tracking", title: "Tracking" },
  { path: "/settings/api-keys", title: "API keys" },
  { path: "/settings/connected-assistants", title: "Connected assistants" },
  { path: "/settings/integrations", title: "Integrations" },
  { path: "/settings/integrations/webhooks", title: "Webhooks" },
];

describe("routes", () => {
  it.each(PAGES)("$path renders its page in the shell, titled $title", async ({ path, title }) => {
    renderAt(path);
    // A page can replace its heading as its data loads, so the check is retried, not made on the first match.
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument(),
    );
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    // The title is set in an effect, which can run after the heading shows.
    await waitFor(() => expect(document.title).toBe(`${title} · Customer.lite`));
  });

  it("marks the current page in the navigation", async () => {
    renderAt("/workflows/welcome");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Workflows" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
  });

  it("marks Messages in the navigation on a message's page", async () => {
    renderAt("/messages/msg_1");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Messages" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("has no Approvals item: approval is optional per workspace, not a place of its own", async () => {
    renderAt("/");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).queryByRole("link", { name: /approval/i })).toBeNull();
  });

  it("shows a not-found page for an unknown path, inside the shell", async () => {
    renderAt("/no-such-page");
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Overview" }),
    ).toHaveAttribute("href", "/");
  });

  it("moves focus to the new page's title after a client-side navigation", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await screen.findByRole("heading", { level: 1, name: "Overview" });
    await user.click(screen.getByRole("link", { name: "Messages" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Messages" })).toHaveFocus();
  });
});

describe("sending safety settings", () => {
  const SWITCH = { name: "Require send approval" } as const;
  const { role: _role, ...WRITTEN } = TEST_WORKSPACE;
  afterEach(() => removePageMeta());

  it("shows send approval off by default and points to the available pause command", async () => {
    renderAt("/settings/sending");
    const toggle = await screen.findByRole("switch", SWITCH);
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveAccessibleDescription(/Off by default/);
    expect(screen.getByText("sending.pause")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Pause all sending" })).not.toBeInTheDocument();
    // No docs named, so no link to them.
    expect(screen.queryByRole("link", { name: /API reference/ })).toBeNull();
  });

  it("links the pause command in the API reference where the installation names its docs", async () => {
    addPageMeta(DOCS_URL_META_NAME, "https://docs.example.test/guide");
    renderAt("/settings/sending");
    const link = await screen.findByRole("link", {
      name: "sending.pause in the API reference (opens in a new tab)",
    });
    expect(link).toHaveAttribute(
      "href",
      "https://docs.example.test/guide/api/reference/#sendingpause",
    );
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("links a heading the API reference has", () => {
    expect(apiReference).toContain("\n## sending.pause\n");
  });

  it("keeps the divider between the settings: nothing sits between their rows", async () => {
    renderAt("/settings/sending");
    const toggle = await screen.findByRole("switch", SWITCH);
    const row = toggle.closest(".setting")!;
    expect(row.nextElementSibling).toHaveClass("setting");
  });

  it("turns send approval on at once, and off only once confirmed", async () => {
    const user = userEvent.setup();
    const calls: boolean[] = [];
    const workspaces = stubWorkspaces({
      setSendApproval: async (_workspaceId, required) => {
        calls.push(required);
        return { ...WRITTEN, sendApprovalRequired: required };
      },
    });
    renderAt("/settings/sending", { workspaces });
    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(screen.getByRole("status")).toHaveTextContent(/Send approval is on/);
    expect(calls).toEqual([true]);

    await user.click(toggle);
    const turnOff = screen.getByRole("button", { name: "Turn off" });
    expect(turnOff).toHaveFocus();
    expect(turnOff).toHaveAccessibleDescription(
      /Turn off send approval\? Approvals already requested can still be approved/,
    );
    expect(toggle).toBeChecked();
    expect(calls).toEqual([true]);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(toggle).toBeChecked();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    expect(calls).toEqual([true]);

    // Escape cancels too, and puts focus back on the switch.
    await user.click(toggle);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    await waitFor(() => expect(toggle).toHaveFocus());
    expect(calls).toEqual([true]);

    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Send approval is off. A version that sends email goes live as soon as its preview is confirmed, with no approval email.",
    );
    expect(calls).toEqual([true, false]);
  });

  it("shows the workspace's setting, and holds the switch for a member", async () => {
    const workspaces = stubWorkspaces({
      listWorkspaces: async () => [
        { ...TEST_WORKSPACE, role: "member", sendApprovalRequired: true },
      ],
    });
    renderAt("/settings/sending", { workspaces });
    const toggle = await screen.findByRole("switch", SWITCH);
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription(/Only admins can change this/);
  });

  it("says nothing was changed when refused, and reads the workspace once again", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const workspaces = stubWorkspaces({
      listWorkspaces: async () => {
        reads += 1;
        return [TEST_WORKSPACE];
      },
      setSendApproval: () => Promise.reject(new WorkspacesError("forbidden")),
    });
    renderAt("/settings/sending", { workspaces });
    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Nothing was changed/);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
    expect(reads).toBe(2);
  });

  it("says nothing was changed when the server is busy", async () => {
    const user = userEvent.setup();
    const workspaces = stubWorkspaces({
      listWorkspaces: () => Promise.resolve([TEST_WORKSPACE]),
      setSendApproval: () => Promise.reject(serverBusy()),
    });
    renderAt("/settings/sending", { workspaces });
    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
  });

  it("holds the switch until the workspace is read again after a failed change", async () => {
    const user = userEvent.setup();
    let answerRead: (() => void) | null = null;
    let reads = 0;
    const workspaces = stubWorkspaces({
      listWorkspaces: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve([TEST_WORKSPACE]);
        return new Promise((resolve) => {
          answerRead = () => resolve([{ ...TEST_WORKSPACE, sendApprovalRequired: true }]);
        });
      },
      setSendApproval: () => Promise.reject(new Error("network")),
    });
    renderAt("/settings/sending", { workspaces });
    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent(/may not have been saved/);
    await waitFor(() => expect(answerRead).not.toBeNull());
    expect(toggle).toBeDisabled();
    answerRead!();
    // The change had been made after all: the read shows it.
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
  });

  it("says so, with Try again, when reading the workspace again fails", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const workspaces = stubWorkspaces({
      listWorkspaces: () => {
        reads += 1;
        return reads === 2
          ? Promise.reject(new Error("network"))
          : Promise.resolve([TEST_WORKSPACE]);
      },
      setSendApproval: () => Promise.reject(new Error("network")),
    });
    renderAt("/settings/sending", { workspaces });
    const toggle = await screen.findByRole("switch", SWITCH);
    await user.click(toggle);
    const failed = await screen.findByText(/Could not read the workspace again/);
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(
      within(failed.closest("[role=alert]") as HTMLElement).getByRole("button", {
        name: "Try again",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/Could not read the workspace again/)).toBeNull(),
    );
    expect(reads).toBe(3);
  });
});
