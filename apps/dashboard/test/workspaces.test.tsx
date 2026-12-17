// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeWorkspacesClient,
  WorkspacesError,
} from "../src/workspaces/fake-workspaces-client";
import type { Member, Organization, WorkspacesClient } from "../src/workspaces/workspaces-client";
import type { FakeWorkspacesClient } from "../src/workspaces/fake-workspaces-client";
import { TRACKING_NEEDS_A_HOST } from "../src/tracking/hints";
import { BillingError } from "../src/billing/fake-billing-client";
import {
  addPageMeta,
  removePageMeta,
  renderAt,
  stubBilling,
  stubClient,
  stubWorkspaces,
  TEST_SESSION,
  TEST_WORKSPACE,
} from "./render";
import { SOURCE_URL_META_NAME } from "../src/help-links-meta";
import { SERVER_BUSY_TEXT, SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";

afterEach(() => {
  vi.restoreAllMocks();
  removePageMeta();
  localStorage.clear();
  sessionStorage.clear();
});

const BOB = "bob@example.test";
const SIDE = {
  id: "ws_2",
  name: "Side project",
  createdAt: 0,
  role: "admin" as const,
  sendApprovalRequired: false,
};
/** An organization the test user administers that holds both of SIDE's and Acme's workspaces. */
const ACME_INC: Organization = {
  id: "org_1",
  name: "Acme Inc",
  createdAt: 0,
  workspaces: [
    { id: TEST_WORKSPACE.id, name: TEST_WORKSPACE.name, closed: false },
    { id: SIDE.id, name: SIDE.name, closed: false },
  ],
};
const ME = { userId: TEST_SESSION.user.id, email: TEST_SESSION.user.email, createdAt: 0 };

/**
 * The fake workspace actions as the test user, who has created `names` in that order;
 * their ids are ws_fake1, ws_fake2, and so on.
 */
async function fakeWith(
  names: readonly string[],
  options: Omit<Parameters<typeof createFakeWorkspacesClient>[0], "currentUser" | "now"> = {},
): Promise<FakeWorkspacesClient> {
  const client = createFakeWorkspacesClient({
    currentUser: async () => TEST_SESSION.user,
    now: () => Date.UTC(2026, 10, 20),
    ...options,
  });
  for (const name of names) await client.createWorkspace(name, `key-${name}`);
  return client;
}

describe("first run", () => {
  // The AGPL's section 13 offer (ADR 0027): the first-run page is outside the shell.
  it("offers the source code where the installation names it", async () => {
    addPageMeta(SOURCE_URL_META_NAME, "https://example.test/source/");
    renderAt("/", { workspaces: await fakeWith([]) });
    await screen.findByRole("heading", { level: 1, name: "Create your workspace" });
    expect(screen.getByRole("link", { name: /^Source code/ })).toHaveAttribute(
      "href",
      "https://example.test/source/",
    );
  });

  it("says Powered by Customer.lite (NOTICE, section 7(b))", async () => {
    renderAt("/", { workspaces: await fakeWith([]) });
    await screen.findByRole("heading", { level: 1, name: "Create your workspace" });
    expect(screen.getByRole("link", { name: /^Powered by Customer\.lite/ })).toHaveAttribute(
      "href",
      "https://customerlite.io",
    );
  });

  it("asks a user with no workspace to create one, then opens it", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith([]) });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Create your workspace" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();

    await user.type(screen.getByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Acme/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("says that the new workspace tracks opens and clicks, and where to turn them off", async () => {
    renderAt("/", { workspaces: await fakeWith([]) });
    const create = await screen.findByRole("button", { name: "Create workspace" });
    expect(screen.getByText("Open and click tracking is on by default")).toBeVisible();
    // Read with the button too, so it is not missed by someone who tabs straight to it.
    expect(create).toHaveAccessibleDescription(
      `Open and click tracking is on by default It covers opens and clicks in the new workspace's HTML email. An admin can turn either off in Settings, under Tracking, right after it is created. ${TRACKING_NEEDS_A_HOST}`,
    );
  });

  it("explains the workspace limit", async () => {
    const user = userEvent.setup();
    const workspaces = stubWorkspaces({
      listWorkspaces: () => Promise.resolve([]),
      createWorkspace: () => Promise.reject(new WorkspacesError("workspace_limit_reached")),
    });
    renderAt("/", { workspaces });
    await user.type(await screen.findByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/most workspaces/);
  });

  it("says nothing was created when the server is busy", async () => {
    const user = userEvent.setup();
    const workspaces = stubWorkspaces({
      listWorkspaces: () => Promise.resolve([]),
      createWorkspace: () => Promise.reject(serverBusy()),
    });
    renderAt("/", { workspaces });
    await user.type(await screen.findByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
  });

  it("says only listed addresses may create a workspace when the installation refuses one", async () => {
    const user = userEvent.setup();
    const workspaces = stubWorkspaces({
      listWorkspaces: () => Promise.resolve([]),
      createWorkspace: () => Promise.reject(new WorkspacesError("forbidden")),
    });
    renderAt("/", { workspaces });
    await user.type(await screen.findByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This installation lets only the addresses on its sign-in list create a workspace, and yours is not on it. Ask an admin of a workspace to invite you, or the operator to add your address.",
    );
    expect(alert).not.toHaveTextContent(/Try again/);
  });

  it("asks for a name when it is only spaces, without calling the API", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi.fn<WorkspacesClient["createWorkspace"]>();
    renderAt("/", {
      workspaces: stubWorkspaces({ listWorkspaces: () => Promise.resolve([]), createWorkspace }),
    });
    await user.type(await screen.findByLabelText("Workspace name"), "   ");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Give the workspace a name/);
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it("sends the same idempotency key when a failed create is retried", async () => {
    const user = userEvent.setup();
    const createWorkspace = vi
      .fn<WorkspacesClient["createWorkspace"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce(TEST_WORKSPACE);
    renderAt("/", {
      workspaces: stubWorkspaces({ listWorkspaces: () => Promise.resolve([]), createWorkspace }),
    });
    await user.type(await screen.findByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await screen.findByRole("heading", { level: 1, name: "Overview" });
    const [first, second] = createWorkspace.mock.calls;
    expect(second).toEqual(first);
  });

  it("offers a retry when the workspaces cannot be read", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce([TEST_WORKSPACE]);
    renderAt("/", { workspaces: stubWorkspaces({ listWorkspaces }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your workspaces");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
  });
});

describe("a busy server", () => {
  it("says so when the workspaces cannot be read", async () => {
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockRejectedValue(serverBusy());
    renderAt("/", { workspaces: stubWorkspaces({ listWorkspaces }) });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load your workspaces");
    expect(alert).toHaveTextContent(SERVER_BUSY_TEXT);
    expect(alert).not.toHaveTextContent("could not reach");
  });

  it("says so when the members cannot be read", async () => {
    const listMembers = vi.fn<WorkspacesClient["listMembers"]>().mockRejectedValue(serverBusy());
    renderAt("/settings/members", { workspaces: stubWorkspaces({ listMembers }) });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the members");
    expect(alert).toHaveTextContent(SERVER_BUSY_TEXT);
  });
});

describe("workspace switcher", () => {
  it("switches workspace, and remembers the choice on the next load", async () => {
    const user = userEvent.setup();
    const workspaces = await fakeWith(["Acme", "Side project"]);
    const first = renderAt("/settings/members", { workspaces });
    const switcher = await screen.findByRole("button", { name: /Acme/ });
    await user.click(switcher);
    expect(switcher).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Side project" }));

    expect(await screen.findByRole("button", { name: /Side project/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("heading", { level: 1, name: "Members" })).toHaveFocus();
    first.unmount();

    renderAt("/", { workspaces });
    expect(await screen.findByRole("button", { name: /Side project/ })).toBeInTheDocument();
  });

  it("closes on Escape and returns focus to the switcher", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith(["Acme", "Side project"]) });
    const switcher = await screen.findByRole("button", { name: /Acme/ });
    await user.click(switcher);
    await user.keyboard("{Escape}");
    expect(switcher).toHaveAttribute("aria-expanded", "false");
    expect(switcher).toHaveFocus();
  });

  it("closes when keyboard focus leaves it", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith(["Acme", "Side project"]) });
    const switcher = await screen.findByRole("button", { name: /Acme/ });
    await user.click(switcher);
    const newWorkspace = await screen.findByRole("link", { name: "New workspace in Acme" });
    newWorkspace.focus();
    expect(switcher).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(switcher).toHaveAttribute("aria-expanded", "false");
    expect(newWorkspace).not.toBeVisible();
  });

  it("creates another workspace from the switcher", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith(["Acme"]) });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    await user.click(await screen.findByRole("link", { name: "New workspace in Acme" }));
    expect(
      await screen.findByRole("button", { name: "Create workspace" }),
    ).toHaveAccessibleDescription(/Open and click tracking is on/);
    await user.type(await screen.findByLabelText("Workspace name"), "Side project");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("button", { name: /Side project/ })).toBeInTheDocument();
  });

  it("groups the workspaces of each organization the user administers under its name", async () => {
    const user = userEvent.setup();
    // Bob's workspace, which the test user is a member of, in Bob's organization.
    const bob = createFakeWorkspacesClient({
      currentUser: async () => ({ id: "user-bob", email: BOB }),
      delivery: "link",
    });
    const theirs = await bob.createWorkspace("Bob's", "key-bob");
    const issued = await bob.inviteMember(theirs.id, TEST_SESSION.user.email, "member");
    const link = issued.delivery === "link" ? issued.link : "";
    const workspaces = await fakeWith([]);
    await workspaces.acceptInvitation(new URL(link).hash.slice("#token=".length));
    await workspaces.createWorkspace("Acme", "key-Acme");
    const [organization] = await workspaces.listOrganizations();
    await workspaces.createWorkspace("Side project", "key-side", organization!.id);
    await workspaces.renameOrganization(organization!.id, "Acme Inc");
    renderAt("/", { workspaces });

    await user.click(await screen.findByRole("button", { name: /Bob's/ }));
    const acme = await screen.findByRole("list", { name: "Acme Inc" });
    expect(
      within(acme)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Acme", "Side project"]);
    const others = screen.getByRole("list", { name: "Other workspaces" });
    expect(
      within(others)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Bob's"]);
    // Bob's organization is not the user's to add a workspace to.
    expect(screen.getByRole("link", { name: "New workspace" })).toBeInTheDocument();

    await user.click(within(acme).getByRole("button", { name: "Acme" }));
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    expect(await screen.findByRole("link", { name: "New workspace in Acme Inc" })).toBeVisible();
  });

  it("is grouped already the first time it opens, also in StrictMode", async () => {
    const user = userEvent.setup();
    const workspaces = await fakeWith(["Acme"]);
    const [organization] = await workspaces.listOrganizations();
    await workspaces.renameOrganization(organization!.id, "Acme Inc");
    renderAt("/", { workspaces, strict: true });
    const toggle = await screen.findByRole("button", { name: /Acme/ });
    // Read as the switcher mounts, before anyone opens it.
    await waitFor(() =>
      expect(screen.getByRole("list", { hidden: true, name: "Acme Inc" })).toBeInTheDocument(),
    );
    await user.click(toggle);
    expect(screen.getByRole("link", { name: "New workspace in Acme Inc" })).toBeVisible();
  });

  it("keeps one list while each organization holds one workspace of its name", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith(["Acme", "Side project"]) });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    // The link still names the organization.
    expect(await screen.findByRole("link", { name: "New workspace in Acme" })).toBeVisible();
    const list = screen.getByRole("list", { name: "Your workspaces" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Acme", "Side project"]);
    expect(screen.queryByRole("list", { name: "Acme" })).toBeNull();
  });

  it("groups once an organization's name differs from its one workspace's", async () => {
    const user = userEvent.setup();
    const workspaces = await fakeWith(["Acme", "Side project"]);
    const [acme] = await workspaces.listOrganizations();
    await workspaces.renameOrganization(acme!.id, "Acme Inc");
    renderAt("/", { workspaces });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    const group = await screen.findByRole("list", { name: "Acme Inc" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Acme"]);
    const side = screen.getByRole("list", { name: "Side project" });
    expect(
      within(side)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Side project"]);
  });

  it("reads the organizations again once a workspace is added", async () => {
    const user = userEvent.setup();
    const workspaces = await fakeWith(["Acme"]);
    const [organization] = await workspaces.listOrganizations();
    await workspaces.renameOrganization(organization!.id, "Acme Inc");
    renderAt("/", { workspaces });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    await user.click(await screen.findByRole("link", { name: "New workspace in Acme Inc" }));
    await user.type(await screen.findByLabelText("Workspace name"), "Side project");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await screen.findByRole("button", { name: /Side project/ });
    // Before the switcher opens again, it lists the new workspace in its organization.
    await waitFor(() => {
      const group = screen.getByRole("list", { hidden: true, name: "Acme Inc" });
      expect(within(group).getAllByRole("button", { hidden: true })).toHaveLength(2);
    });
    expect(screen.queryByRole("list", { hidden: true, name: "Other workspaces" })).toBeNull();
  });

  it("shows a renamed organization the next time it opens", async () => {
    const user = userEvent.setup();
    const named = { current: "Acme Inc" };
    renderAt("/", {
      workspaces: stubWorkspaces({
        listOrganizations: async () => [
          {
            id: "org_1",
            name: named.current,
            createdAt: 0,
            workspaces: [{ id: TEST_WORKSPACE.id, name: TEST_WORKSPACE.name, closed: false }],
          },
        ],
      }),
    });
    const toggle = await screen.findByRole("button", { name: /Acme/ });
    await user.click(toggle);
    expect(await screen.findByRole("list", { name: "Acme Inc" })).toBeVisible();
    named.current = "Acme Labs";
    await user.keyboard("{Escape}");
    await user.click(toggle);
    expect(await screen.findByRole("list", { name: "Acme Labs" })).toBeVisible();
    expect(screen.getByRole("link", { name: "New workspace in Acme Labs" })).toBeVisible();
  });

  it("keeps one list for a user who administers no organization", async () => {
    const user = userEvent.setup();
    const listOrganizations = vi.fn(() => Promise.resolve([]));
    renderAt("/", { workspaces: stubWorkspaces({ listOrganizations }) });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    await waitFor(() => expect(listOrganizations).toHaveBeenCalled());
    const list = screen.getByRole("list", { name: "Your workspaces" });
    expect(within(list).getByRole("button", { name: "Acme" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New workspace" })).toBeInTheDocument();
  });

  it("works while the organizations are read, and after the read fails", async () => {
    const user = userEvent.setup();
    const read = deferred<Organization[]>();
    // The plan check reads that the user administers Acme Inc, which holds both workspaces;
    // once it has read the billing, every read of the organizations waits on `read`.
    const held = { current: false };
    const listOrganizations = vi.fn(() =>
      held.current ? read.promise : Promise.resolve([ACME_INC]),
    );
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, SIDE]),
        listOrganizations,
      }),
      billing: stubBilling({
        getBilling: () => {
          held.current = true;
          return Promise.reject(new BillingError("payments_unavailable"));
        },
      }),
    });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    // The switcher's reads are held: it lists the workspaces at once, ungrouped.
    await waitFor(() => expect(listOrganizations).toHaveBeenCalledTimes(3));
    const list = screen.getByRole("list", { name: "Your workspaces" });
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "New workspace" })).toBeVisible();
    expect(screen.queryByRole("list", { name: "Acme Inc" })).toBeNull();

    await act(async () => {
      read.reject(new TypeError("offline"));
      await read.promise.catch(() => undefined);
    });
    expect(screen.getByRole("list", { name: "Your workspaces" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("link", { name: "New workspace" })).toBeVisible();
  });

  it("keeps the organizations it read when a later read fails", async () => {
    const user = userEvent.setup();
    // The plan check's read and the switcher's as it mounts answer; once the panel opens, the
    // connection drops.
    const offline = { current: false };
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, SIDE]),
        listOrganizations: () =>
          offline.current ? Promise.reject(new TypeError("offline")) : Promise.resolve([ACME_INC]),
      }),
    });
    const toggle = await screen.findByRole("button", { name: /Acme/ });
    await waitFor(() =>
      expect(screen.getByRole("list", { hidden: true, name: "Acme Inc" })).toBeInTheDocument(),
    );
    offline.current = true;
    await user.click(toggle);
    // Let the failed read settle.
    await act(async () => undefined);
    expect(screen.getByRole("list", { name: "Acme Inc" })).toBeVisible();
    expect(screen.getByRole("link", { name: "New workspace in Acme Inc" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows only the latest read of the organizations", async () => {
    const user = userEvent.setup();
    // Once the plan is checked, each read waits on its own answer, in the order made.
    const held = { current: false };
    const reads: ReturnType<typeof deferred<Organization[]>>[] = [];
    renderAt("/", {
      workspaces: stubWorkspaces({
        listOrganizations: () => {
          if (!held.current) return Promise.resolve([ACME_INC]);
          const read = deferred<Organization[]>();
          reads.push(read);
          return read.promise;
        },
      }),
      billing: stubBilling({
        getBilling: () => {
          held.current = true;
          return Promise.reject(new BillingError("payments_unavailable"));
        },
      }),
    });
    const toggle = await screen.findByRole("button", { name: /Acme/ });
    await waitFor(() => expect(reads).toHaveLength(1));
    await user.click(toggle);
    await waitFor(() => expect(reads).toHaveLength(2));
    // The newer read, the panel's, answers first; the older one, the mount's, answers later.
    await act(async () => reads[1]!.resolve([{ ...ACME_INC, name: "Acme Labs" }]));
    expect(await screen.findByRole("list", { name: "Acme Labs" })).toBeVisible();
    await act(async () => reads[0]!.resolve([ACME_INC]));
    expect(screen.getByRole("list", { name: "Acme Labs" })).toBeVisible();
    expect(screen.queryByRole("list", { name: "Acme Inc" })).toBeNull();
  });
});

describe("members", () => {
  it("never shows an answer for the workspace before in the one switched to", async () => {
    const user = userEvent.setup();
    const bob: Member = { userId: "user-bob", email: BOB, role: "member", createdAt: 0 };
    let answerRole: (member: Member) => void = () => undefined;
    const workspaces = stubWorkspaces({
      listWorkspaces: () => Promise.resolve([TEST_WORKSPACE, SIDE]),
      listMembers: (id) =>
        Promise.resolve(
          id === TEST_WORKSPACE.id ? [{ ...ME, role: "admin" }, bob] : [{ ...ME, role: "admin" }],
        ),
      setMemberRole: () => new Promise((resolve) => (answerRole = resolve)),
    });
    renderAt("/settings/members", { workspaces });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side project" }));
    await screen.findByRole("table", { name: "Members of Side project" });

    answerRole({ ...bob, role: "admin" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(BOB)).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("stacks the member table on a narrow screen, each cell after its column's name", async () => {
    renderAt("/settings/members", { workspaces: await fakeWith(["Acme"]) });
    const table = await screen.findByRole("table", { name: "Members of Acme" });
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    const role = within(table).getByRole("combobox", { name: "Role of dev@example.test" });
    expect(role.closest("td")).toHaveAttribute("data-label", "Role");
  });

  it("lists the members with their roles, the signed-in user marked", async () => {
    renderAt("/settings/members", { workspaces: await fakeWith(["Acme"]) });
    const table = await screen.findByRole("table", { name: "Members of Acme" });
    const row = within(table).getByRole("row", { name: /dev@example\.test/ });
    // A plain word, not a tag; and no description under the heading.
    expect(within(row).getByText("You")).toHaveClass("muted");
    // The rule the removed description carried stays, for an admin.
    expect(
      screen.getByText(
        "When send approval is on, admins are the approvers, unless a self-hosted installation sets it differently.",
      ),
    ).toBeVisible();
    expect(table.querySelector(".tag, .chip, code")).toBeNull();
    expect(screen.getByRole("main").querySelector(".page-header p")).toBeNull();
    expect(within(row).getByRole("combobox", { name: "Role of dev@example.test" })).toHaveValue(
      "admin",
    );
  });

  it("changes a role only on Save role, so moving through the options sends nothing", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme"]);
    await fake.addMember("ws_fake1", BOB, "member");
    const setMemberRole = vi.spyOn(fake, "setMemberRole");
    renderAt("/settings/members", { workspaces: fake });
    const role = await screen.findByRole("combobox", { name: `Role of ${BOB}` });

    // Each arrow key on a focused select fires a change, as these do.
    role.focus();
    await user.selectOptions(role, "admin");
    await user.selectOptions(role, "member");
    await user.selectOptions(role, "admin");
    expect(role).toHaveFocus();
    expect(setMemberRole).not.toHaveBeenCalled();

    await user.tab();
    expect(screen.getByRole("button", { name: "Save role" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(`${BOB} is now an admin.`),
    );
    expect(setMemberRole).toHaveBeenCalledTimes(1);
    expect(setMemberRole).toHaveBeenCalledWith("ws_fake1", `fake-${BOB}`, "admin");
    expect(screen.getByRole("combobox", { name: `Role of ${BOB}` })).toHaveValue("admin");
    expect(screen.getByRole("combobox", { name: `Role of ${BOB}` })).toHaveFocus();
  });

  it("puts a chosen role back on Cancel", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme"]);
    await fake.addMember("ws_fake1", BOB, "member");
    renderAt("/settings/members", { workspaces: fake });
    const role = await screen.findByRole("combobox", { name: `Role of ${BOB}` });
    await user.selectOptions(role, "admin");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(role).toHaveValue("member");
    expect(role).toHaveFocus();
    expect(screen.getByRole("button", { name: `Remove ${BOB}` })).toBeInTheDocument();
  });

  it("removes a member after a confirmation, with focus kept on the controls", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme"]);
    await fake.addMember("ws_fake1", BOB, "member");
    renderAt("/settings/members", { workspaces: fake });

    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    expect(screen.getByRole("button", { name: "Confirm removal" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: `Remove ${BOB}` })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() => expect(screen.queryByRole("row", { name: new RegExp(BOB) })).toBeNull());
    expect(screen.getByRole("status")).toHaveTextContent(`Removed ${BOB}.`);
    expect(screen.getByRole("heading", { level: 1, name: "Members" })).toHaveFocus();
  });

  it("lets an admin demote themselves, after saying what they lose, and shows them as a member", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme"]);
    await fake.addMember("ws_fake1", BOB, "admin");
    renderAt("/settings/members", { workspaces: fake });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Role of dev@example.test" }),
      "member",
    );
    expect(screen.getByText("You will no longer manage this workspace.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save role" }));

    expect(await screen.findByText(/You are a member of this workspace/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Acme/ })).toHaveTextContent("Member");
    expect(screen.queryByRole("form", { name: "Invite a member" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    // The select went away with the admin role, so focus is on the title, not the body.
    expect(screen.getByRole("heading", { level: 1, name: "Members" })).toHaveFocus();
  });

  it("lets an admin leave a workspace, and shows another of theirs", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme", "Side project"]);
    await fake.addMember("ws_fake1", BOB, "admin");
    renderAt("/settings/members", { workspaces: fake });
    await user.click(await screen.findByRole("button", { name: "Remove dev@example.test" }));
    expect(screen.getByText("Leave this workspace?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));

    expect(await screen.findByRole("button", { name: /Side project/ })).toBeInTheDocument();
    expect(
      await screen.findByRole("table", { name: "Members of Side project" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Side project/ }));
    expect(screen.queryByRole("button", { name: "Acme" })).toBeNull();
  });

  it("names both causes when inviting is forbidden, and keeps the form while the user is an admin", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme"]);
    const listWorkspaces = vi.spyOn(fake, "listWorkspaces");
    vi.spyOn(fake, "inviteMember").mockRejectedValue(new WorkspacesError("forbidden"));
    renderAt("/settings/members", { workspaces: fake });
    const form = await screen.findByRole("form", { name: "Invite a member" });
    await user.type(within(form).getByLabelText("Email"), BOB);
    await user.click(within(form).getByRole("button", { name: "Send invitation" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/no longer an admin/);
    expect(alert).toHaveTextContent(/sign-in list/);
    // The workspaces are read again in case the user's role changed; it did not here.
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("form", { name: "Invite a member" })).toBeInTheDocument();
    expect(within(form).getByLabelText("Email")).toHaveValue(BOB);
  });

  it.each([
    ["role change", "Save role"],
    ["removal", "Confirm removal"],
  ])("names both causes when a %s is forbidden", async (_kind, confirm) => {
    const user = userEvent.setup();
    const workspaces = stubWorkspaces({
      listMembers: () =>
        Promise.resolve([
          { ...ME, role: "admin" },
          { userId: "user-bob", email: BOB, role: "member", createdAt: 0 },
        ]),
      setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
      removeMember: () => Promise.reject(new WorkspacesError("forbidden")),
    });
    renderAt("/settings/members", { workspaces });
    if (confirm === "Save role") {
      await user.selectOptions(
        await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
        "admin",
      );
    } else {
      await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    }
    await user.click(screen.getByRole("button", { name: confirm }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing changed. Either you are no longer an admin of this workspace, or sign-in here is limited to a list of addresses that does not name yours, and an admin not on that list can change only their own membership.",
    );
  });

  it("shows a user who stopped being an admin their role when a change is forbidden", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockResolvedValue([{ ...TEST_WORKSPACE, role: "member" }]);
    const workspaces = stubWorkspaces({
      listWorkspaces,
      listMembers: () =>
        Promise.resolve([
          { ...ME, role: "admin" },
          { userId: "user-bob", email: BOB, role: "member", createdAt: 0 },
        ]),
      setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
    });
    renderAt("/settings/members", { workspaces });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer an admin/);
    expect(await screen.findByText(/You are a member of this workspace/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("explains that a workspace always keeps an admin", async () => {
    const user = userEvent.setup();
    renderAt("/settings/members", { workspaces: await fakeWith(["Acme"]) });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Role of dev@example.test" }),
      "member",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/always keeps an admin/);
    expect(screen.getByRole("combobox", { name: "Role of dev@example.test" })).toHaveValue(
      "member",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("combobox", { name: "Role of dev@example.test" })).toHaveValue("admin");
  });

  it("explains that an installation admin cannot be demoted or removed", async () => {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme"], { installationAdmins: [BOB] });
    await fake.addMember("ws_fake1", BOB, "admin");
    renderAt("/settings/members", { workspaces: fake });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/installation admin/);
    expect(screen.getByRole("row", { name: new RegExp(BOB) })).toBeInTheDocument();
  });

  it("shows a member the list without the controls only admins have", async () => {
    const workspaces = stubWorkspaces({
      listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
      listMembers: () =>
        Promise.resolve([
          { userId: "user-0", email: "owner@example.test", role: "admin", createdAt: 0 },
          {
            userId: TEST_SESSION.user.id,
            email: TEST_SESSION.user.email,
            role: "member",
            createdAt: 0,
          },
        ]),
    });
    renderAt("/settings/members", { workspaces });
    const table = await screen.findByRole("table", { name: "Members of Acme" });
    expect(within(table).getByRole("row", { name: /owner@example\.test/ })).toHaveTextContent(
      "Admin",
    );
    expect(screen.queryByRole("form", { name: "Invite a member" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(screen.getByText(/Only admins/)).toBeInTheDocument();
  });

  it("offers a retry when the members cannot be read", async () => {
    const user = userEvent.setup();
    const listMembers = vi
      .fn<WorkspacesClient["listMembers"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce([]);
    renderAt("/settings/members", { workspaces: stubWorkspaces({ listMembers }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the members");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(listMembers).toHaveBeenLastCalledWith(TEST_WORKSPACE.id);
  });
});

describe("the workspace on screen", () => {
  /** Shows Side project, then makes the dashboard read the workspaces again. */
  async function switchThenRefresh(before: () => void) {
    const user = userEvent.setup();
    const fake = await fakeWith(["Acme", "Side project"]);
    await fake.addMember("ws_fake2", BOB, "admin");
    renderAt("/settings/members", { workspaces: fake });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side project" }));
    await screen.findByRole("table", { name: "Members of Side project" });
    before();
    // Demoting oneself reads the workspaces again.
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Role of dev@example.test" }),
      "member",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    await screen.findByText(/You are a member of this workspace/);
  }

  it("stays when another tab has since chosen a different workspace", async () => {
    await switchThenRefresh(() => localStorage.setItem("customer-lite.workspace", "ws_fake1"));
    expect(screen.getByRole("button", { name: /Side project/ })).toHaveTextContent("Member");
    expect(screen.getByRole("table", { name: "Members of Side project" })).toBeInTheDocument();
  });

  it("stays when the browser keeps no storage", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage is off");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is off");
    });
    await switchThenRefresh(() => undefined);
    expect(screen.getByRole("button", { name: /Side project/ })).toHaveTextContent("Member");
  });

  it("is forgotten on sign-out, so the next user here starts from their own", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith(["Acme", "Side project"]) });
    await user.click(await screen.findByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side project" }));
    expect(localStorage.getItem("customer-lite.workspace")).toBe("ws_fake2");
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(localStorage.getItem("customer-lite.workspace")).toBeNull());
  });
});

/** A promise and the functions that settle it, for answers a test holds back. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const BOB_MEMBER: Member = { userId: "user-bob", email: BOB, role: "member", createdAt: 0 };
const CAROL = "carol@example.test";
const CAROL_MEMBER: Member = { userId: "user-carol", email: CAROL, role: "member", createdAt: 0 };

describe("members when the user's own access changed", () => {
  it("says the user may have left when inviting answers not_found, and reads the workspaces again", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi.fn<WorkspacesClient["listWorkspaces"]>(() =>
      Promise.resolve([TEST_WORKSPACE]),
    );
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        inviteMember: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    const form = await screen.findByRole("form", { name: "Invite a member" });
    await user.type(within(form).getByLabelText("Email"), BOB);
    await user.click(within(form).getByRole("button", { name: "Send invitation" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer in this workspace/);
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
  });

  it("counts a removal answered not_found as done, and reads the list again", async () => {
    const user = userEvent.setup();
    const listMembers = vi
      .fn<WorkspacesClient["listMembers"]>()
      .mockResolvedValueOnce([{ ...ME, role: "admin" }, BOB_MEMBER])
      .mockResolvedValue([{ ...ME, role: "admin" }]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers,
        removeMember: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(`${BOB} was already removed.`),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("row", { name: new RegExp(BOB) })).toBeNull();
  });

  it("says the user may have left when the list answers not_found, and reads the workspaces again", async () => {
    const listWorkspaces = vi.fn<WorkspacesClient["listWorkspaces"]>(() =>
      Promise.resolve([TEST_WORKSPACE]),
    );
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /may no longer be in this workspace/,
    );
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
  });

  it("signs the user out when the session has ended", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockResolvedValue(null);
    renderAt("/settings/members", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        removeMember: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your session has ended. Sign in again to go back to the page you were on.",
    );
  });

  it("shows when reading the workspaces again fails, and lets the user retry", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValue([{ ...TEST_WORKSPACE, role: "member" }]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
      }),
    });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));

    expect(await screen.findByText(/Could not refresh your workspaces/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/Could not refresh your workspaces/)).toBeNull());
    expect(screen.getByRole("button", { name: /Acme/ })).toHaveTextContent("Member");
  });
});

describe("members with changes in flight", () => {
  it("keeps a row disabled until its own answer, whatever another row's answer does", async () => {
    const user = userEvent.setup();
    const answers = new Map<string, ReturnType<typeof deferred<void>>>();
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER, CAROL_MEMBER]),
        removeMember: (_, userId) => {
          const answer = deferred<void>();
          answers.set(userId, answer);
          return answer.promise;
        },
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await user.click(screen.getByRole("button", { name: `Remove ${CAROL}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await act(async () => answers.get(BOB_MEMBER.userId)!.resolve());
    await waitFor(() => expect(screen.queryByRole("row", { name: new RegExp(BOB) })).toBeNull());
    const carolRow = screen.getByRole("row", { name: new RegExp(CAROL) });
    expect(within(carolRow).getByRole("button", { name: "Confirm removal" })).toBeDisabled();

    await act(async () => answers.get(CAROL_MEMBER.userId)!.resolve());
    await waitFor(() => expect(screen.queryByRole("row", { name: new RegExp(CAROL) })).toBeNull());
  });

  it("offers the invite form while the members are still being read", async () => {
    const list = deferred<Member[]>();
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({ listMembers: () => list.promise }),
    });
    const form = await screen.findByRole("form", { name: "Invite a member" });
    expect(within(form).getByRole("button", { name: "Send invitation" })).toBeEnabled();
    await act(async () => list.resolve([{ ...ME, role: "admin" }]));
  });
});

describe("the workspace list", () => {
  it("keeps a refresh that was in flight when a workspace was created", async () => {
    const user = userEvent.setup();
    const refresh = deferred<Awaited<ReturnType<WorkspacesClient["listWorkspaces"]>>>();
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockReturnValueOnce(refresh.promise);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
        createWorkspace: () => Promise.resolve(SIDE),
      }),
    });
    // A refused change starts a refresh, which is held back.
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("link", { name: "New workspace" }));
    await user.type(await screen.findByLabelText("Workspace name"), "Side project");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await screen.findByRole("button", { name: /Side project/ });

    // The refresh lands without the new workspace; it keeps it, and applies Acme's new role.
    await act(async () => refresh.resolve([{ ...TEST_WORKSPACE, role: "member" }]));
    expect(screen.getByRole("button", { name: /Side project/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Side project/ }));
    await user.click(screen.getByRole("button", { name: "Acme" }));
    expect(await screen.findByRole("button", { name: /Acme/ })).toHaveTextContent("Member");
  });

  it("keeps a setting written while a refresh was in flight", async () => {
    const user = userEvent.setup();
    const refresh = deferred<Awaited<ReturnType<WorkspacesClient["listWorkspaces"]>>>();
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValue([{ ...TEST_WORKSPACE, sendApprovalRequired: true }]);
    const { role: _role, ...written } = TEST_WORKSPACE;
    const view = renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
        setSendApproval: (_id, required) =>
          Promise.resolve({ ...written, sendApprovalRequired: required }),
      }),
    });
    // A refused change starts a refresh, which is held back.
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));

    await view.navigate("/settings/sending");
    const toggle = await screen.findByRole("switch", { name: "Require send approval" });
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());

    // The refresh was read before the write, and lands after it: the write stands.
    await act(async () => refresh.resolve([TEST_WORKSPACE]));
    expect(toggle).toBeChecked();
  });

  it("starts afresh when another user is signed in", async () => {
    const OTHER = { user: { id: "user-2", email: "other@example.test" } };
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockResolvedValue(OTHER);
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockResolvedValue([SIDE]);
    renderAt("/", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({ listWorkspaces }),
    });
    await screen.findByRole("button", { name: /Acme/ });
    // The session is read again when the window regains focus; another tab signed in as someone else.
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByRole("button", { name: /Side project/ })).toBeInTheDocument();
    expect(listWorkspaces).toHaveBeenCalledTimes(2);
  });
});

describe("workspace switcher focus", () => {
  it("closes when focus goes nowhere, but not during a press inside it", async () => {
    const user = userEvent.setup();
    renderAt("/", { workspaces: await fakeWith(["Acme", "Side project"]) });
    const switcher = await screen.findByRole("button", { name: /Acme/ });
    await user.click(switcher);
    const option = screen.getByRole("button", { name: "Side project" });

    // A press inside, as Safari makes it, blurs without moving focus.
    fireEvent.pointerDown(option);
    act(() => switcher.blur());
    expect(switcher).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerUp(option);

    act(() => switcher.focus());
    act(() => switcher.blur());
    expect(switcher).toHaveAttribute("aria-expanded", "false");
  });
});

describe("refusals that need a second look", () => {
  it("keeps the table while the list is read again, and leaves the focus in another row's confirmation", async () => {
    const user = userEvent.setup();
    const again = deferred<Member[]>();
    const listMembers = vi
      .fn<WorkspacesClient["listMembers"]>()
      .mockResolvedValueOnce([{ ...ME, role: "admin" }, BOB_MEMBER, CAROL_MEMBER])
      .mockReturnValueOnce(again.promise);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers,
        removeMember: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
    // The list on screen stays while it is read again.
    await user.click(screen.getByRole("button", { name: `Remove ${CAROL}` }));
    const confirmCarol = screen.getByRole("button", { name: "Confirm removal" });
    expect(confirmCarol).toHaveFocus();

    await act(async () => again.resolve([{ ...ME, role: "admin" }, CAROL_MEMBER]));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(`${BOB} was already removed.`),
    );
    expect(screen.getByRole("button", { name: "Confirm removal" })).toHaveFocus();
  });

  it("counts two removals answered not_found as done when their reads overlap", async () => {
    const user = userEvent.setup();
    const first = deferred<Member[]>();
    const listMembers = vi
      .fn<WorkspacesClient["listMembers"]>()
      .mockResolvedValueOnce([{ ...ME, role: "admin" }, BOB_MEMBER, CAROL_MEMBER])
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue([{ ...ME, role: "admin" }]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers,
        removeMember: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: `Remove ${CAROL}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(3));
    await act(async () => first.resolve([{ ...ME, role: "admin" }, BOB_MEMBER, CAROL_MEMBER]));

    await waitFor(() =>
      expect(screen.queryAllByRole("row", { name: /example\.test/ })).toHaveLength(1),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("was already removed.");
  });

  it("reads the workspaces again once after a not_found, from the list it reads", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi.fn(() => Promise.resolve([TEST_WORKSPACE]));
    const listMembers = vi
      .fn<WorkspacesClient["listMembers"]>()
      .mockResolvedValueOnce([{ ...ME, role: "admin" }, BOB_MEMBER])
      .mockRejectedValue(new WorkspacesError("not_found"));
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers,
        setMemberRole: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listWorkspaces).toHaveBeenCalledTimes(2);
  });

  it("does not check the session again after a check failed, however often the workspaces answer unauthorized", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockRejectedValue(new TypeError("Failed to fetch"));
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockRejectedValue(new WorkspacesError("unauthorized"));
    renderAt("/settings/members", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
      }),
    });
    const role = await screen.findByRole("combobox", { name: `Role of ${BOB}` });
    for (const attempt of [2, 3]) {
      await user.selectOptions(role, "admin");
      await user.click(screen.getByRole("button", { name: "Save role" }));
      await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(attempt));
      await user.selectOptions(role, "member");
    }
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("does not claim a removal answered not_found when the list still has the member", async () => {
    const user = userEvent.setup();
    const listMembers = vi.fn<WorkspacesClient["listMembers"]>(() =>
      Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
    );
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers,
        removeMember: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing changed. Either they are no longer a member, or you are no longer in this workspace.",
    );
    expect(listMembers).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("row", { name: new RegExp(BOB) })).toBeInTheDocument();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("reads the list again when a role change answers not_found, and says why", async () => {
    const user = userEvent.setup();
    const listMembers = vi
      .fn<WorkspacesClient["listMembers"]>()
      .mockResolvedValueOnce([{ ...ME, role: "admin" }, BOB_MEMBER])
      .mockResolvedValue([{ ...ME, role: "admin" }]);
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers,
        setMemberRole: () => Promise.reject(new WorkspacesError("not_found")),
      }),
    });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing changed. Either they are no longer a member, or you are no longer in this workspace.",
    );
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("row", { name: new RegExp(BOB) })).toBeNull());
  });

  it("says the user is still signed in when the API refused but the session is valid", async () => {
    const user = userEvent.setup();
    const getSession = vi.fn(() => Promise.resolve(TEST_SESSION));
    renderAt("/settings/members", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        removeMember: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "That was refused, but you are still signed in. Try again.",
      ),
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(/session has ended/);
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("heading", { level: 1, name: "Members" })).toBeInTheDocument();
  });

  it("keeps a newer refusal when the session check finds the user still signed in", async () => {
    const user = userEvent.setup();
    const check = deferred<typeof TEST_SESSION | null>();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockReturnValueOnce(check.promise)
      .mockResolvedValue(TEST_SESSION);
    renderAt("/settings/members", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER, CAROL_MEMBER]),
        removeMember: () => Promise.reject(new WorkspacesError("unauthorized")),
        setMemberRole: () => Promise.reject(new WorkspacesError("conflict")),
      }),
    });
    await user.click(await screen.findByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your session has ended");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.selectOptions(screen.getByRole("combobox", { name: `Role of ${CAROL}` }), "admin");
    await user.click(screen.getByRole("button", { name: "Save role" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/always keeps an admin/),
    );

    await act(async () => check.resolve(TEST_SESSION));
    expect(screen.getByRole("alert")).toHaveTextContent(/always keeps an admin/);
  });

  it("checks the session once while a check is in flight, and again after it found a session", async () => {
    const user = userEvent.setup();
    const check = deferred<typeof TEST_SESSION | null>();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockReturnValueOnce(check.promise)
      .mockResolvedValue(TEST_SESSION);
    renderAt("/settings/members", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        inviteMember: () => Promise.reject(new WorkspacesError("unauthorized")),
        removeMember: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    const form = await screen.findByRole("form", { name: "Invite a member" });
    await user.type(within(form).getByLabelText("Email"), CAROL);
    await user.click(within(form).getByRole("button", { name: "Send invitation" }));
    await user.click(screen.getByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    // Two refusals, one check in flight.
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(getSession).toHaveBeenCalledTimes(2);

    await act(async () => check.resolve(TEST_SESSION));
    for (const alert of screen.getAllByRole("alert")) {
      expect(alert).toHaveTextContent("That was refused, but you are still signed in. Try again.");
    }
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: `Remove ${BOB}` }));
    await user.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(3));
  });

  it("says the user is still signed in when creating a workspace was refused but the session is valid", async () => {
    const user = userEvent.setup();
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([]),
        createWorkspace: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await user.type(await screen.findByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "That was refused, but you are still signed in. Try again.",
      ),
    );
  });

  it("signs the user out when creating a workspace answers unauthorized", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockResolvedValue(null);
    renderAt("/", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([]),
        createWorkspace: () => Promise.reject(new WorkspacesError("unauthorized")),
      }),
    });
    await user.type(await screen.findByLabelText("Workspace name"), "Acme");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your session has ended. Sign in again to go back to the page you were on.",
    );
  });

  it("signs the user out when reading the workspaces again answers unauthorized", async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn<() => Promise<typeof TEST_SESSION | null>>()
      .mockResolvedValueOnce(TEST_SESSION)
      .mockResolvedValue(null);
    const listWorkspaces = vi
      .fn<WorkspacesClient["listWorkspaces"]>()
      .mockResolvedValueOnce([TEST_WORKSPACE])
      .mockRejectedValue(new WorkspacesError("unauthorized"));
    renderAt("/settings/members", {
      client: stubClient(TEST_SESSION, { getSession }),
      workspaces: stubWorkspaces({
        listWorkspaces,
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER]),
        setMemberRole: () => Promise.reject(new WorkspacesError("forbidden")),
      }),
    });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
  });

  it("leaves another row's pending role, and the focus there, when a save lands", async () => {
    const user = userEvent.setup();
    const answer = deferred<Member>();
    renderAt("/settings/members", {
      workspaces: stubWorkspaces({
        listMembers: () => Promise.resolve([{ ...ME, role: "admin" }, BOB_MEMBER, CAROL_MEMBER]),
        setMemberRole: () => answer.promise,
      }),
    });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: `Role of ${BOB}` }),
      "admin",
    );
    await user.click(screen.getByRole("button", { name: "Save role" }));
    const carolRole = screen.getByRole("combobox", { name: `Role of ${CAROL}` });
    await user.selectOptions(carolRole, "admin");
    expect(carolRole).toHaveFocus();

    await act(async () => answer.resolve({ ...BOB_MEMBER, role: "admin" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(`${BOB} is now an admin.`),
    );
    const carolRow = screen.getByRole("row", { name: new RegExp(CAROL) });
    expect(within(carolRow).getByRole("button", { name: "Save role" })).toBeInTheDocument();
    expect(within(carolRow).getByRole("combobox")).toHaveValue("admin");
    expect(within(carolRow).getByRole("combobox")).toHaveFocus();
  });
});
