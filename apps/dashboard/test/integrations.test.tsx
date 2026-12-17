// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_OAUTH_META_NAME } from "../src/mcp-oauth-meta";
import { domainsInWords, endpointsInWords } from "../src/pages/integrations/Integrations";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { SendingDomainsError } from "../src/sending-domains/fake-sending-domains-client";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import type { ApiKey, Grant } from "../src/workspaces/workspaces-client";
import { addPageMeta, deferred, removePageMeta, renderAt, TEST_WORKSPACE } from "./render";
import { domain, fakeDomains } from "./sending-domain-fixtures";
import { endpoint, PROJECT, workspaceWithProject } from "./webhook-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const PAGE = "/settings/integrations";
const KEY: ApiKey = {
  id: "key_1",
  name: null,
  prefix: "cl_sk_",
  last4: "abcd",
  createdAt: 0,
  createdBy: "user-1",
  revokedAt: null,
  lastUsedAt: null,
};

function project(endpoints = [endpoint()]) {
  return createFakeProjectClient({ webhookEndpoints: { [PROJECT.id]: endpoints } });
}

/** The page's content, without the navigation, which links to some of the same pages. */
const page = () => within(screen.getByRole("main"));

/** The row of the integration named `name`: its link, its words and its status. */
function row(name: string): HTMLElement {
  const link = page().getByRole("link", { name });
  const item = link.closest("li");
  if (item === null) throw new Error(`No row for ${name}.`);
  return item;
}

describe("the Integrations page", () => {
  it("is in Settings, and stays marked there on the Webhooks page", async () => {
    const view = renderAt(PAGE, { workspaces: workspaceWithProject(), project: project() });
    expect(await screen.findByRole("heading", { level: 1, name: "Integrations" })).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Integrations" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await view.navigate("/settings/integrations/webhooks");
    await screen.findByRole("heading", { level: 1, name: "Webhooks" });
    expect(within(nav).getByRole("link", { name: "Integrations" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("lists the channel, where events go and how data comes in, each linking to its page", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject("admin", { listApiKeys: () => Promise.resolve([KEY]) }),
      project: project(),
    });
    await screen.findByText("1 endpoint, enabled");
    const channels = screen.getByRole("region", { name: "Channels" });
    expect(within(channels).getByRole("link", { name: "Email" })).toHaveAttribute(
      "href",
      "/settings/sending-domains",
    );
    await waitFor(() => expect(row("Email")).toHaveTextContent("None yet"));
    const out = screen.getByRole("region", { name: "Data out" });
    expect(within(out).getByRole("link", { name: "Webhooks" })).toHaveAttribute(
      "href",
      "/settings/integrations/webhooks",
    );
    const dataIn = screen.getByRole("region", { name: "Data in" });
    expect(within(dataIn).getByRole("link", { name: "API keys" })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(row("API keys")).toHaveTextContent("1 active key");
    expect(row("MCP")).toHaveTextContent(`${window.location.origin}/mcp`);
    // Not a directory: nothing to browse or install.
    expect(page().queryByRole("button")).toBeNull();
    expect(screen.queryByText(/marketplace|browse|install/i)).toBeNull();
  });

  it("counts the endpoints, the disabled ones and the failing ones", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project([
        endpoint(),
        endpoint({ id: "whk_2", enabled: false }),
        endpoint({
          id: "whk_3",
          lastFailure: { at: 0, status: 503, errorClass: null, givenUp: false },
          status: "failing",
        }),
      ]),
    });
    expect(await screen.findByText("3 endpoints, 1 disabled")).toBeVisible();
    expect(row("Webhooks")).toHaveTextContent("1 failing");
  });

  it("says None yet for a project with no endpoint and no key", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: project([]) });
    await waitFor(() => expect(row("Webhooks")).toHaveTextContent("None yet"));
    expect(row("API keys")).toHaveTextContent("No active key");
  });

  it("hides from a member the rows only admins can open, and reads only the sending domains for them", async () => {
    const fake = project();
    const list = vi.spyOn(fake, "listWebhookEndpoints");
    const listApiKeys = vi.fn(() => Promise.resolve([KEY]));
    const domains = fakeDomains([], { role: "member" });
    const listDomains = vi.spyOn(domains, "listSendingDomains");
    renderAt(PAGE, {
      workspaces: workspaceWithProject("member", { listApiKeys }),
      project: fake,
      sendingDomains: domains,
    });
    await waitFor(() => expect(row("Email")).toHaveTextContent("None yet"));
    expect(listDomains).toHaveBeenCalledTimes(1);
    await screen.findByRole("heading", { level: 1, name: "Integrations" });
    expect(page().getByRole("link", { name: "Email" })).toBeVisible();
    expect(page().getByRole("link", { name: "MCP" })).toBeVisible();
    expect(page().queryByRole("link", { name: "Webhooks" })).toBeNull();
    expect(page().queryByRole("link", { name: "API keys" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Data out" })).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(listApiKeys).not.toHaveBeenCalled();
  });

  it("keeps the rows when the counts cannot be read, and says so with Try again", async () => {
    const user = userEvent.setup();
    const fake = project();
    const list = vi
      .spyOn(fake, "listWebhookEndpoints")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const status = await screen.findByText(/Could not read what is connected/);
    expect(status).toHaveTextContent("The dashboard could not reach the server.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(page().getByRole("link", { name: "Webhooks" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("1 endpoint, enabled")).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  });

  describe("the Email row", () => {
    const VERIFIED = domain({ status: "verified", expiresAt: null, verifiedAt: 0 });

    it("counts the workspace's sending domains and the verified ones", async () => {
      renderAt(PAGE, {
        workspaces: workspaceWithProject(),
        project: project(),
        sendingDomains: fakeDomains([VERIFIED, domain({ id: "sdm_2", domain: "example.org" })]),
      });
      expect(await screen.findByText("2 domains, 1 verified")).toBeVisible();
      expect(row("Email")).toContainElement(screen.getByText("2 domains, 1 verified"));
    });

    it("counts them for a member too, who may read them", async () => {
      renderAt(PAGE, {
        workspaces: workspaceWithProject("member"),
        project: project(),
        sendingDomains: fakeDomains([VERIFIED], { role: "member" }),
      });
      expect(await screen.findByText("1 domain, verified")).toBeVisible();
    });

    it("shows the rest of the page while the domains are read", async () => {
      const fake = fakeDomains([VERIFIED]);
      const listed = deferred<Awaited<ReturnType<typeof fake.listSendingDomains>>>();
      vi.spyOn(fake, "listSendingDomains").mockReturnValue(listed.promise);
      renderAt(PAGE, {
        workspaces: workspaceWithProject(),
        project: project(),
        sendingDomains: fake,
      });
      expect(await screen.findByText("1 endpoint, enabled")).toBeVisible();
      // Mounted while they are read, so the count is announced when it comes.
      const status = within(row("Email")).getByRole("status");
      expect(status).toBeEmptyDOMElement();
      listed.resolve([VERIFIED]);
      await waitFor(() => expect(status).toHaveTextContent("1 domain, verified"));
    });

    it("says in the row, with no alert, when the domains cannot be read", async () => {
      const fake = fakeDomains([]);
      vi.spyOn(fake, "listSendingDomains").mockRejectedValue(
        new SendingDomainsError("internal_error", "internal error"),
      );
      renderAt(PAGE, {
        workspaces: workspaceWithProject(),
        project: project(),
        sendingDomains: fake,
      });
      const status = await screen.findByText(
        "Could not read the sending domains. Try again from Sending domains.",
      );
      expect(within(row("Email")).getByRole("status")).toContainElement(status);
      expect(status).toHaveClass("muted");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(await screen.findByText("1 endpoint, enabled")).toBeVisible();
    });

    it("reads the workspaces again when the workspace is not found, and reads the domains once", async () => {
      const fake = fakeDomains([]);
      const listDomains = vi
        .spyOn(fake, "listSendingDomains")
        .mockRejectedValue(new SendingDomainsError("not_found", "workspace not found"));
      const workspaces = workspaceWithProject();
      const listWorkspaces = vi.spyOn(workspaces, "listWorkspaces");
      renderAt(PAGE, { workspaces, project: project(), sendingDomains: fake });
      await screen.findByText(
        "Could not read the sending domains. Try again from Sending domains.",
      );
      await waitFor(() => expect(listWorkspaces.mock.calls.length).toBeGreaterThan(1));
      // Let the workspaces' answer land: it must not start another read of the domains.
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(listDomains).toHaveBeenCalledTimes(1);
    });
  });

  describe("the MCP row", () => {
    const GRANT: Grant = {
      id: "grt_1",
      clientId: "https://claude.example.test/client.json",
      clientName: "Claude Code",
      workspaceId: TEST_WORKSPACE.id,
      workspaceName: TEST_WORKSPACE.name,
      projectId: PROJECT.id,
      scopes: ["read", "write"],
      createdAt: 0,
      expiresAt: Date.UTC(2099, 0, 1),
      lastUsedAt: null,
    };
    const ELSEWHERE: Grant = { ...GRANT, id: "grt_9", workspaceId: "ws_2", projectId: "prj_2" };

    it("where an assistant connects with a key, says so and links to the Overview's command, reading no assistants", async () => {
      const listGrants = vi.fn(() => Promise.resolve([GRANT]));
      renderAt(PAGE, {
        workspaces: workspaceWithProject("admin", { listGrants }),
        project: project(),
      });
      await screen.findByText("1 endpoint, enabled");
      expect(page().getByRole("link", { name: "MCP" })).toHaveAttribute("href", "/");
      expect(row("MCP")).toHaveTextContent("with a project API key");
      expect(row("MCP")).toHaveTextContent("Its command is under Your assistant on the Overview.");
      // The dashboard sees no assistant that connects with a key, and claims none.
      expect(row("MCP")).not.toHaveTextContent(/connections? by you|No connection/);
      expect(listGrants).not.toHaveBeenCalled();
    });

    describe("where an assistant signs in", () => {
      beforeEach(() => addPageMeta(MCP_OAUTH_META_NAME, "true"));
      afterEach(() => removePageMeta());

      it("links to Connected assistants and counts the user's own in this workspace", async () => {
        renderAt(PAGE, {
          workspaces: workspaceWithProject("admin", {
            listGrants: () =>
              Promise.resolve([GRANT, { ...GRANT, id: "grt_2", clientName: null }, ELSEWHERE]),
          }),
          project: project(),
        });
        expect(await screen.findByText("2 connections by you")).toBeVisible();
        expect(page().getByRole("link", { name: "MCP" })).toHaveAttribute(
          "href",
          "/settings/connected-assistants",
        );
        expect(row("MCP")).toHaveTextContent(`${window.location.origin}/mcp`);
        expect(row("MCP")).toHaveTextContent("signs in");
        // MCP takes a key with sign-in on too; such an assistant is not in the count, and the row says so.
        expect(row("MCP")).toHaveTextContent("An assistant on an API key is not counted");
      });

      it.each([
        ["one here", [GRANT], "1 connection by you"],
        ["one in another workspace", [ELSEWHERE], "No connection by you"],
        ["none", [], "No connection by you"],
        // A reconnect is a new grant (ADR 0051): the count is of connections, not of assistants.
        [
          "one assistant signed in twice",
          [GRANT, { ...GRANT, id: "grt_3" }],
          "2 connections by you",
        ],
      ])("puts %s in words", async (_, grants, words) => {
        renderAt(PAGE, {
          workspaces: workspaceWithProject("admin", { listGrants: () => Promise.resolve(grants) }),
          project: project(),
        });
        expect(await screen.findByText(words)).toBeVisible();
      });

      it("shows the rest of the page while the assistants are read", async () => {
        const grants = deferred<Grant[]>();
        renderAt(PAGE, {
          workspaces: workspaceWithProject("admin", { listGrants: () => grants.promise }),
          project: project(),
        });
        expect(await screen.findByText("1 endpoint, enabled")).toBeVisible();
        expect(row("MCP")).toHaveTextContent(`${window.location.origin}/mcp`);
        expect(row("MCP")).not.toHaveTextContent(/by you|Could not|not counted/);
        grants.resolve([GRANT]);
        expect(await screen.findByText("1 connection by you")).toBeVisible();
      });

      it("says in the row, not as an alert, when the assistants cannot be read", async () => {
        renderAt(PAGE, {
          workspaces: workspaceWithProject("admin", {
            listGrants: () => Promise.reject(new TypeError("Failed to fetch")),
          }),
          project: project(),
        });
        const status = await screen.findByText(
          "Could not read your connected assistants. Try again from Connected assistants.",
        );
        expect(row("MCP")).toContainElement(status);
        expect(screen.queryByRole("alert")).toBeNull();
        // No count, so no caveat about what it leaves out.
        expect(row("MCP")).not.toHaveTextContent(/by you|not counted/);
        // The admins' counts are read apart, and stay.
        expect(await screen.findByText("1 endpoint, enabled")).toBeVisible();
        expect(page().getByRole("link", { name: "MCP" })).toHaveAttribute(
          "href",
          "/settings/connected-assistants",
        );
      });

      it("says in the row, with no alert, when the API refuses the read", async () => {
        renderAt(PAGE, {
          workspaces: workspaceWithProject("admin", {
            listGrants: () => Promise.reject(new WorkspacesError("unauthorized")),
          }),
          project: project(),
        });
        const status = await screen.findByText(/Could not read your connected assistants/);
        expect(row("MCP")).toContainElement(status);
        expect(screen.queryByRole("alert")).toBeNull();
      });

      it("counts a member's own assistants too, and reads no admin's counts for them", async () => {
        const fake = project();
        const list = vi.spyOn(fake, "listWebhookEndpoints");
        const listApiKeys = vi.fn(() => Promise.resolve([KEY]));
        renderAt(PAGE, {
          workspaces: workspaceWithProject("member", {
            listApiKeys,
            listGrants: () => Promise.resolve([GRANT]),
          }),
          project: fake,
        });
        expect(await screen.findByText("1 connection by you")).toBeVisible();
        expect(page().getByRole("link", { name: "MCP" })).toHaveAttribute(
          "href",
          "/settings/connected-assistants",
        );
        expect(list).not.toHaveBeenCalled();
        expect(listApiKeys).not.toHaveBeenCalled();
      });
    });
  });

  it("says the workspace has no project yet", async () => {
    renderAt(PAGE, { project: project() });
    expect(await screen.findByText("No project yet")).toBeVisible();
  });

  it.each([
    [[], ["None yet"]],
    [[{}], ["1 endpoint, enabled"]],
    [[{ enabled: false }], ["1 endpoint, disabled"]],
    [[{}, {}], ["2 endpoints, all enabled"]],
    [[{ enabled: false }, { enabled: false }], ["2 endpoints, all disabled"]],
    [[{}, { enabled: false }], ["2 endpoints, 1 disabled"]],
    [[{ lastGivenUpAt: 1 }], ["1 endpoint, enabled", "1 with lost events"]],
    [
      [
        {
          lastFailure: { at: 0, status: 503, errorClass: null, givenUp: false },
          status: "failing",
        },
      ],
      ["1 endpoint, enabled", "1 failing"],
    ],
    // The API's status says whether an endpoint fails, as the Webhooks page shows it, not
    // whether a lastFailure is set.
    [
      [
        {
          lastFailure: { at: 0, status: 503, errorClass: null, givenUp: false },
          status: "active",
        },
      ],
      ["1 endpoint, enabled"],
    ],
    [[{ status: "active", lastDeliveredAt: 1 }], ["1 endpoint, enabled"]],
    [
      [{ status: "failing" }, { status: "failing" }],
      ["2 endpoints, all enabled", "2 failing"],
    ],
  ] as const)("puts the endpoints %j in words", (overrides, words) => {
    expect(endpointsInWords(overrides.map((o, i) => endpoint({ id: `whk_${i}`, ...o })))).toEqual(
      words,
    );
  });

  it.each([
    [[], ["None yet"]],
    [[{ status: "verified" }], ["1 domain, verified"]],
    [[{ status: "pending_dns" }], ["1 domain, not verified"]],
    [[{ status: "verified" }, { status: "verified" }], ["2 domains, all verified"]],
    [[{ status: "pending_ownership" }, { status: "provisioning" }], ["2 domains, none verified"]],
    [
      [{ status: "verified" }, { status: "pending_dns" }, { status: "pending_ownership" }],
      ["3 domains, 1 verified"],
    ],
    // The list's own warning: a verified domain whose daily check found a record to fix.
    [[{ status: "verified", dnsWarningSince: 1 }], ["1 domain, verified", "1 needs attention"]],
    [
      [
        { status: "verified", dnsWarningSince: 1 },
        { status: "verified", dnsWarningSince: 2 },
      ],
      ["2 domains, all verified", "2 need attention"],
    ],
    // Only a verified domain's warning is one: the list warns on no other.
    [[{ status: "pending_dns", dnsWarningSince: 1 }], ["1 domain, not verified"]],
    // A domain that will not send says why, as the list does.
    [
      [{ status: "verified" }, { status: "expired" }, { status: "failed" }, { status: "removing" }],
      ["4 domains, 1 verified", "1 being removed", "1 expired", "1 failed"],
    ],
    [
      [{ status: "failed" }, { status: "failed" }],
      ["2 domains, none verified", "2 failed"],
    ],
  ] as const)("puts the domains %j in words", (overrides, words) => {
    expect(
      domainsInWords(
        overrides.map((o, i) =>
          domain({
            id: `sdm_${i}`,
            // A verified domain as the API shows one: verified at a time, with no deadline.
            ...(o.status === "verified" ? { verifiedAt: 0, expiresAt: null } : {}),
            ...o,
          }),
        ),
      ),
    ).toEqual(words);
  });
});
