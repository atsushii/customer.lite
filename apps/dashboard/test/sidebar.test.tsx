// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHANGELOG_URL_META_NAME,
  CONTACT_URL_META_NAME,
  DOCS_URL_META_NAME,
  SOURCE_URL_META_NAME,
  STATUS_URL_META_NAME,
} from "../src/help-links-meta";
import { BILLING_META_NAME } from "../src/billing/billing-meta";
import apiReference from "../../../docs/api/reference.md?raw";
import mcpSetup from "../../../docs/mcp-setup.md?raw";
import { createFakeProjectClient, type FakeWorkflow } from "../src/project/fake-project-client";
import type { ProjectClient, WorkflowSummary } from "../src/project/project-client";
import type { Workspace } from "../src/workspaces/workspaces-client";
import {
  addPageMeta,
  deferred,
  removePageMeta,
  renderAt,
  stubWorkspaces,
  TEST_WORKSPACE,
} from "./render";
import { definition, PENDING, PROJECT, T0, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// The sidebar (DESIGN.md, "Navigation"): the count of versions waiting for approval on
// Overview, and Help with the links the installation names.

afterEach(() => {
  vi.restoreAllMocks();
  removePageMeta();
  localStorage.clear();
});

function project(workflows: FakeWorkflow[]): ProjectClient {
  return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
}

/** A draft on v1 whose v1 waits for approval. */
function withPendingApproval(id: string): FakeWorkflow {
  return {
    id,
    name: `Flow ${id}`,
    status: "draft",
    liveVersion: null,
    versions: [{ createdAt: T0, definition: definition("signup.completed", "Hi") }],
    pendingApproval: PENDING,
  };
}

const nav = () => screen.findByRole("navigation", { name: "Main" });
const overviewLink = async () => within(await nav()).getByRole("link", { name: /^Overview/ });

it("groups navigation links by task and keeps the current page marked", async () => {
  renderAt("/settings/members", { workspaces: withProject(), project: project([]) });
  const menu = within(await nav());
  const groups = [
    ["Review", ["Overview", "Workflows"]],
    ["Monitor", ["Messages", "Customers", "Audiences", "Events"]],
    ["Sending", ["Sending safety", "Sending domains", "Tracking"]],
    ["Connections", ["Integrations", "API keys", "Connected assistants"]],
    ["Workspace", ["Members"]],
  ] as const;
  for (const [label, links] of groups) {
    const group = within(menu.getByRole("group", { name: label }));
    expect(group.getAllByRole("link").map((link) => link.textContent)).toEqual(links);
  }
  expect(menu.getByRole("link", { name: "Members" })).toHaveAttribute("aria-current", "page");
});

// Billing is the managed service's (ADR 0068): a self-hosted installation has no billing, so the
// sidebar offers it only where the page says the installation enforces billing.
describe("Billing in the sidebar", () => {
  it("is under Organization where the installation enforces billing", async () => {
    addPageMeta(BILLING_META_NAME, "true");
    renderAt("/", { workspaces: withProject(), project: project([]) });
    const group = within(within(await nav()).getByRole("group", { name: "Organization" }));
    expect(group.getAllByRole("link").map((link) => link.textContent)).toEqual(["Billing"]);
  });

  it("is left out, with its group, on an installation without billing", async () => {
    renderAt("/", { workspaces: withProject(), project: project([]) });
    const menu = within(await nav());
    expect(menu.queryByRole("group", { name: "Organization" })).toBeNull();
    expect(menu.queryByRole("link", { name: "Billing" })).toBeNull();
  });
});

describe("the count of versions waiting for approval, on Overview in the sidebar", () => {
  it("is not shown when no version waits", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WELCOME, TRIAL]) });
    await screen.findByText(/No version is waiting for approval/);
    const link = await overviewLink();
    expect(link).toHaveAccessibleName("Overview");
    expect(link).toHaveTextContent(/^Overview$/);
  });

  it("counts them from the Overview's read, and names the count", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([withPendingApproval("wf_a"), WELCOME, withPendingApproval("wf_b")]),
    });
    const link = await within(await nav()).findByRole("link", {
      name: "Overview, 2 versions waiting for approval",
    });
    // The figure is for the eye; the words say it to a screen reader.
    expect(within(link).getByText("2")).toHaveAttribute("aria-hidden", "true");
  });

  it("is on Menu too, which is all a narrow screen shows of the navigation until opened", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([withPendingApproval("wf_a"), withPendingApproval("wf_b")]),
    });
    expect(
      await screen.findByRole("button", { name: "Menu, 2 versions waiting for approval" }),
    ).toHaveAttribute("aria-controls", "sidebar-menu");
  });

  it("is not on Menu while none waits", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WELCOME]) });
    await screen.findByText(/No version is waiting for approval/);
    expect(screen.getByRole("button", { name: "Menu" })).toBeInTheDocument();
  });

  it("says one version in the singular", async () => {
    renderAt("/workflows", {
      workspaces: withProject(),
      project: project([withPendingApproval("wf_a")]),
    });
    expect(
      await within(await nav()).findByRole("link", {
        name: "Overview, 1 version waiting for approval",
      }),
    ).toBeInTheDocument();
  });

  it("says at least that many when the read is a full page, as the Overview's greeting does", async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...WELCOME, id: `wf_${i}` }));
    many[3] = withPendingApproval("wf_3");
    many[7] = withPendingApproval("wf_7");
    renderAt("/", { workspaces: withProject(), project: project(many) });
    const link = await within(await nav()).findByRole("link", {
      name: "Overview, at least 2 versions waiting for approval",
    });
    expect(within(link).getByText("2+")).toHaveAttribute("aria-hidden", "true");
  });

  it("adds no read of its own: it is not known on a page that reads no workflows, until one does", async () => {
    const fake = project([withPendingApproval("wf_a")]);
    const listWorkflows = vi.fn(fake.listWorkflows);
    const { navigate } = renderAt("/customers", {
      workspaces: withProject(),
      project: { ...fake, listWorkflows },
    });
    await screen.findByRole("heading", { level: 1, name: "Customers" });
    expect(await overviewLink()).toHaveAccessibleName("Overview");
    await navigate("/");
    await within(await nav()).findByRole("link", { name: /1 version waiting/ });
    expect(listWorkflows).toHaveBeenCalledTimes(1);
  });

  it("keeps the count on pages that read no workflows, and reads nothing again there", async () => {
    const fake = project([withPendingApproval("wf_a")]);
    const listWorkflows = vi.fn(fake.listWorkflows);
    const { navigate } = renderAt("/", {
      workspaces: withProject(),
      project: { ...fake, listWorkflows },
    });
    await within(await nav()).findByRole("link", { name: /1 version waiting/ });
    await navigate("/events");
    await screen.findByRole("heading", { level: 1, name: "Events" });
    await navigate("/settings/members");
    await screen.findByRole("heading", { level: 1, name: "Members" });
    expect(await overviewLink()).toHaveAccessibleName("Overview, 1 version waiting for approval");
    expect(listWorkflows).toHaveBeenCalledTimes(1);
  });

  it.each(["/", "/workflows", "/messages"])(
    "follows the newer list a page reads, on %s",
    async (path) => {
      const fake = project([withPendingApproval("wf_a"), withPendingApproval("wf_b")]);
      const listWorkflows = vi
        .fn(fake.listWorkflows)
        .mockImplementationOnce(fake.listWorkflows)
        .mockImplementation(project([withPendingApproval("wf_a")]).listWorkflows);
      const { navigate } = renderAt("/workflows", {
        workspaces: withProject(),
        project: { ...fake, listWorkflows },
      });
      await within(await nav()).findByRole("link", { name: /2 versions waiting/ });
      await navigate("/customers");
      await screen.findByRole("heading", { level: 1, name: "Customers" });
      await navigate(path);
      expect(
        await within(await nav()).findByRole("link", {
          name: "Overview, 1 version waiting for approval",
        }),
      ).toBeInTheDocument();
    },
  );

  it("keeps the newer answer when an older read lands after it", async () => {
    const fake = project([withPendingApproval("wf_a"), withPendingApproval("wf_b")]);
    const older = deferred<WorkflowSummary[]>();
    const listWorkflows = vi
      .fn(fake.listWorkflows)
      .mockImplementationOnce(() => older.promise)
      .mockImplementation(project([withPendingApproval("wf_a")]).listWorkflows);
    const { navigate } = renderAt("/", {
      workspaces: withProject(),
      project: { ...fake, listWorkflows },
    });
    await waitFor(() => expect(listWorkflows).toHaveBeenCalledTimes(1));
    await navigate("/workflows");
    await within(await nav()).findByRole("link", { name: /1 version waiting/ });
    const stale = await fake.listWorkflows(PROJECT.id);
    await act(async () => {
      older.resolve(stale);
      await older.promise;
    });
    expect(await overviewLink()).toHaveAccessibleName("Overview, 1 version waiting for approval");
  });

  it("keeps the count it has, with no alert of its own, when a later read fails", async () => {
    const fake = project([withPendingApproval("wf_a")]);
    const listWorkflows = vi
      .fn(fake.listWorkflows)
      .mockImplementationOnce(fake.listWorkflows)
      .mockRejectedValue(new TypeError("network"));
    const { navigate } = renderAt("/", {
      workspaces: withProject(),
      project: { ...fake, listWorkflows },
    });
    await within(await nav()).findByRole("link", { name: /1 version waiting/ });
    await navigate("/workflows");
    await screen.findByRole("alert");
    expect(await overviewLink()).toHaveAccessibleName("Overview, 1 version waiting for approval");
    expect(within(await nav()).queryByRole("alert")).toBeNull();
  });

  describe("in another workspace", () => {
    const other: Workspace = { ...TEST_WORKSPACE, id: "ws_2", name: "Side project" };
    const otherProject = { id: "prj_2", createdAt: 0 };
    const workspaces = () =>
      stubWorkspaces({
        listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, other]),
        listProjects: (workspaceId) =>
          Promise.resolve([workspaceId === other.id ? otherProject : PROJECT]),
      });
    const fake = () =>
      createFakeProjectClient({
        workflows: {
          [PROJECT.id]: [withPendingApproval("wf_a"), withPendingApproval("wf_b")],
          [otherProject.id]: [withPendingApproval("wf_c")],
        },
      });

    async function switchToOther(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole("button", { name: /Acme/ }));
      await user.click(await screen.findByRole("button", { name: "Side project" }));
      await screen.findByRole("button", { name: /Side project/ });
    }

    it("shows nothing of the first workspace's count", async () => {
      const user = userEvent.setup();
      const { navigate } = renderAt("/", { workspaces: workspaces(), project: fake() });
      await within(await nav()).findByRole("link", { name: /2 versions waiting/ });
      await navigate("/customers");
      // The new page moves focus to its title when it renders, which would close the switcher.
      await screen.findByRole("heading", { level: 1, name: "Customers" });
      await switchToOther(user);
      expect(await overviewLink()).toHaveAccessibleName("Overview");
    });

    it("never takes an answer for the first workspace that arrives after the switch", async () => {
      const user = userEvent.setup();
      const client = fake();
      const late = deferred<WorkflowSummary[]>();
      const listWorkflows = vi.fn(client.listWorkflows).mockImplementationOnce(() => late.promise);
      renderAt("/workflows", { workspaces: workspaces(), project: { ...client, listWorkflows } });
      await waitFor(() => expect(listWorkflows).toHaveBeenCalledTimes(1));
      await switchToOther(user);
      await within(await nav()).findByRole("link", { name: /1 version waiting/ });
      const answer = await client.listWorkflows(PROJECT.id);
      await act(async () => {
        late.resolve(answer);
        await late.promise;
      });
      expect(await overviewLink()).toHaveAccessibleName("Overview, 1 version waiting for approval");
    });

    it("shows no count for a workspace switched back to until a page reads it again", async () => {
      const user = userEvent.setup();
      const { navigate } = renderAt("/", { workspaces: workspaces(), project: fake() });
      await within(await nav()).findByRole("link", { name: /2 versions waiting/ });
      await navigate("/customers");
      // The new page moves focus to its title when it renders, which would close the switcher.
      await screen.findByRole("heading", { level: 1, name: "Customers" });
      await switchToOther(user);
      await user.click(await screen.findByRole("button", { name: /Side project/ }));
      await user.click(await screen.findByRole("button", { name: "Acme" }));
      await screen.findByRole("button", { name: /Acme/ });
      expect(await overviewLink()).toHaveAccessibleName("Overview");
    });
  });
});

describe("Help in the sidebar", () => {
  const help = () => screen.findByRole("navigation", { name: "Help" });
  const links = async () =>
    within(await help())
      .getAllByRole("link", { hidden: true })
      // The words, without the mark for the eye that a link opens in a new tab.
      .map((link) => [link.textContent?.replace("↗", ""), link.getAttribute("href")]);

  it("is left out where the installation names no link", async () => {
    renderAt("/");
    await screen.findByRole("navigation", { name: "Main" });
    expect(screen.queryByRole("navigation", { name: "Help" })).toBeNull();
    expect(screen.queryByText("Help")).toBeNull();
  });

  it("links to the docs, the API reference and MCP setup, from where the docs are published", async () => {
    addPageMeta(DOCS_URL_META_NAME, "https://docs.example.test/guide");
    renderAt("/");
    expect(await links()).toEqual([
      ["Docs (opens in a new tab)", "https://docs.example.test/guide/"],
      ["API reference (opens in a new tab)", "https://docs.example.test/guide/api/reference/"],
      ["MCP setup (opens in a new tab)", "https://docs.example.test/guide/mcp-setup/"],
    ]);
  });

  it("links to the API reference and MCP setup documents", () => {
    // Each opens with its title, after the front matter that holds its meta description.
    expect(apiReference).toMatch(/^(?:---\n[\s\S]*?\n---\n+)?# API reference\n/);
    expect(mcpSetup).toMatch(/^(?:---\n[\s\S]*?\n---\n+)?# /);
  });

  it("adds the changelog, the status page and contact, each only where it is named", async () => {
    addPageMeta(DOCS_URL_META_NAME, "https://example.test/docs/");
    addPageMeta(CHANGELOG_URL_META_NAME, "https://example.test/changelog/");
    addPageMeta(STATUS_URL_META_NAME, "https://status.example.test/");
    addPageMeta(CONTACT_URL_META_NAME, "mailto:help@example.test");
    // Source code is not one of Help's links: it is in sight in the footer (below).
    addPageMeta(SOURCE_URL_META_NAME, "https://example.test/source/");
    renderAt("/");
    expect((await links()).map(([text]) => text)).toEqual([
      "Docs (opens in a new tab)",
      "API reference (opens in a new tab)",
      "MCP setup (opens in a new tab)",
      "Changelog (opens in a new tab)",
      "Status (opens in a new tab)",
      "Contact",
    ]);
  });

  it("offers contact alone where only contact is named, and never a status it cannot read", async () => {
    addPageMeta(CONTACT_URL_META_NAME, "https://example.test/contact/");
    renderAt("/");
    expect(await links()).toEqual([
      ["Contact (opens in a new tab)", "https://example.test/contact/"],
    ]);
    expect(within(await help()).queryByText(/all good|operational/i)).toBeNull();
  });

  it("opens a web link in a new tab without a referrer, and mail in the mail app", async () => {
    addPageMeta(DOCS_URL_META_NAME, "https://example.test/docs/");
    addPageMeta(CONTACT_URL_META_NAME, "mailto:help@example.test");
    renderAt("/");
    const all = within(await help()).getAllByRole("link", { hidden: true });
    const docs = all.find((link) => link.textContent?.startsWith("Docs"))!;
    expect(docs).toHaveAttribute("target", "_blank");
    // A mark for the eye that it opens elsewhere; the words say it to a screen reader.
    expect(within(docs).getByText("↗")).toHaveAttribute("aria-hidden", "true");
    expect(docs).toHaveAttribute("rel", "noreferrer");
    const contact = all.find((link) => link.textContent === "Contact")!;
    expect(contact).toHaveAttribute("href", "mailto:help@example.test");
    expect(contact).not.toHaveAttribute("target");
    expect(within(contact).queryByText("↗")).toBeNull();
  });

  it("leaves out a link that is not a web or mail address", async () => {
    addPageMeta(DOCS_URL_META_NAME, "javascript:alert(1)");
    addPageMeta(STATUS_URL_META_NAME, "not a url");
    addPageMeta(CONTACT_URL_META_NAME, "https://example.test/contact/");
    renderAt("/");
    expect((await links()).map(([, href]) => href)).toEqual(["https://example.test/contact/"]);
  });

  it("is a disclosure, closed until opened", async () => {
    const user = userEvent.setup();
    addPageMeta(DOCS_URL_META_NAME, "https://example.test/docs/");
    renderAt("/");
    const summary = within(await help()).getByText("Help", { selector: "summary" });
    expect(summary.closest("details")).not.toHaveAttribute("open");
    await user.click(summary);
    expect(summary.closest("details")).toHaveAttribute("open");
    expect(within(await help()).getByRole("link", { name: /^Docs/ })).toBeVisible();
  });
});

// The AGPL's section 13 offer of the source to everyone who uses the installation (ADR 0027): in
// sight in the sidebar's footer on every page of the dashboard, not behind Help's disclosure.
describe("Source code in the sidebar", () => {
  const footerLink = async () => {
    await nav();
    return screen.queryByRole("link", { name: /^Source code/ });
  };

  it("is in sight in the footer where the installation names it, with no Help to open", async () => {
    addPageMeta(SOURCE_URL_META_NAME, "https://example.test/source/");
    renderAt("/");
    const link = await footerLink();
    expect(link).toBeVisible();
    expect(link).toHaveAttribute("href", "https://example.test/source/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAccessibleName("Source code (opens in a new tab)");
    expect(screen.getByRole("link", { name: /^Powered by Customer\.lite/ })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Help" })).toBeNull();
  });

  it("is left out where the installation names none", async () => {
    renderAt("/");
    expect(await footerLink()).toBeNull();
  });

  it("is left out where the name is not a web address", async () => {
    addPageMeta(SOURCE_URL_META_NAME, "mailto:source@example.test");
    renderAt("/");
    expect(await footerLink()).toBeNull();
  });
});

// The dashboard's Appropriate Legal Notices (ADR 0027, amendments of 2026-12-09 and 2026-12-10): one quiet line at
// the foot of the sidebar, whatever the installation names, with the full notice one click away.
describe("Legal notices in the sidebar", () => {
  // The whole notice, so that nothing, such as a person's name, can come before or after it. The
  // license's link is specified on its own below.
  const copyright =
    /^© 2026 Customer\.lite\. Free software: you may share and change it under the GNU AGPL v3[^.]*\. It comes with no warranty\.$/;

  it("comes with the Powered by Customer.lite notice, which is there even with no source named", async () => {
    renderAt("/");
    await nav();
    const notice = screen.getByRole("link", { name: /^Powered by Customer\.lite/ });
    expect(notice).toBeVisible();
    expect(notice).toHaveAttribute("href", "https://customerlite.io");
    expect(screen.queryByRole("navigation", { name: "Help" })).toBeNull();
  });

  // The notice links to the project's website (ADR 0027, amendment of 2026-12-10), not the
  // repository: no link leads there, only SOURCE_URL names the source.
  it("links nowhere in the project's repository", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await nav();
    await user.click(screen.getByRole("button", { name: "License" }));
    for (const link of screen.getAllByRole("link"))
      expect(link.getAttribute("href")).not.toMatch(/github\.com\/atsushii/i);
  });

  // A footer line, as in other apps: after Theme and the account, not above them.
  it("comes after Theme and Sign out", async () => {
    renderAt("/");
    await nav();
    const notice = screen.getByRole("link", { name: /^Powered by Customer\.lite/ });
    const following = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(following(screen.getByRole("group", { name: "Theme" }), notice)).toBe(true);
    expect(following(screen.getByRole("button", { name: "Sign out" }), notice)).toBe(true);
  });

  // The rest of the Appropriate Legal Notices (AGPL section 0): copyright, that it may be shared
  // and changed, no warranty, and the license. A prominent item in the line, License, opens them.
  it("opens the copyright, the license and that there is no warranty from License, in one click", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await nav();
    const license = screen.getByRole("button", { name: "License" });
    expect(license).toBeVisible();
    expect(license).toHaveAttribute("aria-expanded", "false");
    const notice = screen.getByText(/It comes with no warranty\./);
    expect(license).toHaveAttribute("aria-controls", notice.id);
    expect(notice).not.toBeVisible();
    await user.click(license);
    expect(license).toHaveAttribute("aria-expanded", "true");
    expect(notice).toBeVisible();
    expect(notice.textContent).toMatch(copyright);
    expect(within(notice).getByRole("link", { name: /^GNU AGPL v3/ })).toHaveAttribute(
      "href",
      "https://www.gnu.org/licenses/agpl-3.0.html",
    );
    await user.click(license);
    expect(license).toHaveAttribute("aria-expanded", "false");
    expect(notice).not.toBeVisible();
  });
});
