// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, type FakeWorkflow } from "../src/project/fake-project-client";
import type { ProjectClient, WorkflowSummary } from "../src/project/project-client";
import { formatDateTime } from "../src/ui/format";
import { deferred, renderAt, stubWorkspaces } from "./render";
import { PENDING, PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("the Overview's sections", () => {
  it("are Needs attention, Recent workflows, Your assistant, Recent changes and Sending, in that order, under a greeting", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: createFakeProjectClient({ workflows: { [PROJECT.id]: [TRIAL] } }),
    });
    await screen.findByRole("list", { name: "Recently updated workflows" });
    const main = await screen.findByRole("main");
    expect(
      within(main)
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Needs attention",
      "Your first email",
      "Recent workflows",
      "Your assistant",
      "Recent changes",
      "Sending",
    ]);
    expect(main.querySelector(".page-header p")).toHaveTextContent(
      /^Good (morning|afternoon|evening)\./,
    );
    // A card is a link, not a panel: the page has none until something waits on a person.
    expect(main.querySelector(".panel, .attention-panel")).toBeNull();
  });

  it("put the first email guide and Your assistant in the main column of an empty project", async () => {
    renderAt("/", { workspaces: withProject() });
    await screen.findByText(/^No workflows yet\./);
    const main = await screen.findByRole("main");
    expect(
      within(main)
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Your first email",
      "Your assistant",
      "Needs attention",
      "Recent workflows",
      "Recent changes",
      "Sending",
    ]);
    const assistant = screen.getByRole("region", { name: "Your assistant" });
    expect(assistant.closest(".overview-main")).not.toBeNull();
  });
});

describe("Needs attention on the Overview, for approvals", () => {
  const WAITING: FakeWorkflow = { ...WELCOME, pendingApproval: PENDING };
  const OTHER: FakeWorkflow = {
    ...TRIAL,
    id: "wf_winback",
    name: "Win back",
    pendingApproval: PENDING,
  };

  function project(workflows: FakeWorkflow[]): ProjectClient {
    return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
  }

  const section = () => screen.findByRole("region", { name: "Needs attention" });

  async function rows() {
    const list = await within(await section()).findByRole("list", {
      name: "Workflows awaiting approval",
    });
    return within(list).getAllByRole("listitem");
  }

  it("lists only the workflows with a pending approval, one row each", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WAITING, TRIAL, OTHER]) });
    const listed = await rows();
    // As `workflows.list` orders them: the most recently updated first.
    expect(listed.map((row) => within(row).getAllByRole("link")[0]!.textContent)).toEqual([
      "Win back",
      "Welcome series",
    ]);
    expect(within(await section()).queryByText("Trial ending")).toBeNull();
  });

  it("links the name to the workflow and the amber tag to its approval, and says when it expires", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WAITING]) });
    const [row] = await rows();
    expect(within(row!).getByRole("link", { name: "Welcome series" })).toHaveAttribute(
      "href",
      "/workflows/wf_welcome",
    );
    const tag = within(row!).getByRole("link", { name: "v3 awaiting approval" });
    expect(tag).toHaveAttribute("href", "/workflows/wf_welcome#pending-approval");
    expect(tag).toHaveClass("waiting");
    // Its ID beside the name, as on Workflows: two workflows may share a name.
    expect(within(row!).getByText("wf_welcome")).toHaveAttribute("data-author-id");
    expect(within(row!).getByText("v3 is not live")).toHaveClass("muted");
    expect(
      within(row!).getByText(`until ${formatDateTime(PENDING.expiresAt)}`),
    ).toBeInTheDocument();
  });

  it("does not say the version is not live for a stopped workflow whose latest version is its live one", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WAITING, status: "stopped", liveVersion: 3 }]),
    });
    const [row] = await rows();
    expect(within(row!).queryByText(/is not live/)).toBeNull();
  });

  it.each([
    ["the dashboard's own words", "v9 awaiting approval"],
    ["a state of the section", "No version is waiting for approval"],
    ["markup", '<img src=x onerror="alert(1)"><a href="/approve">Approve</a>'],
    ["bidi controls", "\u202Elavorppa gnitiawa 9v\u202C"],
  ])("keeps a workflow name that imitates %s marked as author text", async (_, name) => {
    renderAt("/", { workspaces: withProject(), project: project([{ ...WAITING, name }]) });
    const [row] = await rows();
    const links = within(row!).getAllByRole("link");
    // The name's link and the approval's, and nothing the name's markup would add.
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/workflows/wf_welcome",
      "/workflows/wf_welcome#pending-approval",
    ]);
    const mark = links[0]!.querySelector("[data-author-text]")!;
    expect(mark).toHaveAttribute("data-author-text", "tinted");
    expect(mark.textContent).toBe(name);
    expect(row!.querySelector("img")).toBeNull();
    // The dashboard's own tag is the one amber tag, and it is not author text.
    const tags = row!.querySelectorAll(".waiting");
    expect([...tags].map((tag) => tag.textContent)).toEqual(["v3 awaiting approval"]);
    expect(tags[0]!.closest("[data-author-text]")).toBeNull();
    expect(tags[0]!.querySelector("[data-author-text]")).toBeNull();
  });

  it("has no control that approves", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WAITING]) });
    const [row] = await rows();
    // The section has two links for the row and nothing to press or fill in.
    const region = await section();
    expect(within(region).getAllByRole("link")).toEqual(within(row!).getAllByRole("link"));
    expect(within(region).queryAllByRole("button")).toEqual([]);
    expect(region.querySelector("form, input, select")).toBeNull();
    // And no control anywhere on the page is named for approving.
    const main = screen.getByRole("main");
    for (const control of [
      ...within(main).queryAllByRole("button", { hidden: true }),
      ...within(main).getAllByRole("link"),
    ]) {
      expect(control.textContent).not.toMatch(/\bapprove\b/i);
    }
  });

  it("says that no version is waiting, and how one will appear", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WELCOME, TRIAL]) });
    const region = await section();
    expect(
      await within(region).findByText(/^No version is waiting for approval\. .* appears here/),
    ).toBeInTheDocument();
    expect(within(region).queryByRole("list")).toBeNull();
  });

  it("says the workspace has no project yet, and reads no workflows", async () => {
    const listWorkflows = vi.fn(() => Promise.resolve([]));
    renderAt("/", {
      workspaces: stubWorkspaces(),
      project: { ...project([WAITING]), listWorkflows },
    });
    const region = await section();
    expect(await within(region).findByText("No project yet")).toBeInTheDocument();
    expect(within(region).getByRole("link", { name: "API keys" })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(listWorkflows).not.toHaveBeenCalled();
  });

  it("shows loading, then an error with Try again that reads again; the rest of the page stays", async () => {
    const user = userEvent.setup();
    const first = deferred<WorkflowSummary[]>();
    const client = project([WAITING]);
    const listWorkflows = vi
      .fn<ProjectClient["listWorkflows"]>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation((projectId) => client.listWorkflows(projectId));
    renderAt("/", { workspaces: withProject(), project: { ...client, listWorkflows } });
    await waitFor(() => expect(listWorkflows).toHaveBeenCalled());
    const region = await section();
    const restStays = () => {
      expect(screen.getByRole("region", { name: "Your assistant" })).toBeInTheDocument();
      // Sending reads on its own, so it does not wait for Needs attention.
      expect(
        within(screen.getByRole("region", { name: "Sending" })).queryByText(
          "Loading the sending totals…",
        ),
      ).toBeNull();
    };
    expect(within(region).getByRole("status")).toHaveTextContent("Loading what needs attention…");
    restStays();

    first.reject(new TypeError("network"));
    const alert = await within(region).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load what needs attention");
    expect(alert).toHaveTextContent("The dashboard could not reach the server.");
    restStays();

    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await rows()).toHaveLength(1);
    expect(listWorkflows).toHaveBeenCalledTimes(2);
  });

  describe("with 100 workflows read, which is as many as it reads", () => {
    const many = (count: number): FakeWorkflow[] =>
      Array.from({ length: count }, (_, n) => ({ ...TRIAL, id: `wf_${n}`, name: `Workflow ${n}` }));
    const notice = /only the 100 most recently updated workflows are read/i;

    it("says so under the rows", async () => {
      renderAt("/", { workspaces: withProject(), project: project([WAITING, ...many(99)]) });
      expect(await rows()).toHaveLength(1);
      expect(within(await section()).getByText(notice)).toBeInTheDocument();
    });

    it("does not say that no version is waiting: an older workflow may have one", async () => {
      renderAt("/", { workspaces: withProject(), project: project(many(100)) });
      const region = await section();
      expect(
        await within(region).findByText(
          /^None of the 100 most recently updated workflows has a version waiting for approval or its sending paused\. Older workflows are not read here\./,
        ),
      ).toBeInTheDocument();
      expect(within(region).queryByText(/No version is waiting for approval/)).toBeNull();
    });

    it("says nothing of a limit with 99", async () => {
      renderAt("/", { workspaces: withProject(), project: project([WAITING, ...many(98)]) });
      expect(await rows()).toHaveLength(1);
      expect(within(await section()).queryByText(/most recently updated/)).toBeNull();
    });
  });

  it("reads the other workspace's project after a switch, and never shows the first one's workflows", async () => {
    const user = userEvent.setup();
    const side = {
      id: "ws_2",
      name: "Side",
      createdAt: 0,
      role: "admin" as const,
      sendApprovalRequired: false,
    };
    const listWorkflows = vi.fn<(projectId: string) => void>();
    const sideRead = deferred<WorkflowSummary[]>();
    const client = project([WAITING]);
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve([
            { id: "ws_1", name: "Acme", createdAt: 0, role: "admin", sendApprovalRequired: false },
            side,
          ]),
        listProjects: (workspaceId) =>
          Promise.resolve([workspaceId === "ws_1" ? PROJECT : { id: "prj_2", createdAt: 0 }]),
      }),
      project: {
        ...client,
        listWorkflows: async (projectId) => {
          listWorkflows(projectId);
          // The second workspace's read answers only after the switch is on screen.
          return projectId === PROJECT.id ? client.listWorkflows(projectId) : sideRead.promise;
        },
      },
    });
    expect(await rows()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    // While the other workspace's workflows are read, the first one's row is already gone.
    await waitFor(() => expect(listWorkflows).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("link", { name: "Welcome series" })).toBeNull();
    sideRead.resolve([]);
    expect(
      await within(await section()).findByText(/^No version is waiting for approval\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Welcome series" })).toBeNull();
    expect(listWorkflows.mock.calls.map(([id]) => id)).toEqual(["prj_1", "prj_2"]);
  });

  it("drops the first workspace's answer when it arrives after a switch", async () => {
    const user = userEvent.setup();
    const side = {
      id: "ws_2",
      name: "Side",
      createdAt: 0,
      role: "admin" as const,
      sendApprovalRequired: false,
    };
    const firstRead = deferred<WorkflowSummary[]>();
    const client = project([WAITING]);
    const listWorkflows = vi.fn<ProjectClient["listWorkflows"]>((projectId) =>
      projectId === PROJECT.id ? firstRead.promise : Promise.resolve([]),
    );
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve([
            { id: "ws_1", name: "Acme", createdAt: 0, role: "admin", sendApprovalRequired: false },
            side,
          ]),
        listProjects: (workspaceId) =>
          Promise.resolve([workspaceId === "ws_1" ? PROJECT : { id: "prj_2", createdAt: 0 }]),
      }),
      project: { ...client, listWorkflows },
    });
    await waitFor(() => expect(listWorkflows).toHaveBeenCalledWith("prj_1"));
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    const empty = () =>
      within(screen.getByRole("region", { name: "Needs attention" })).findByText(
        /^No version is waiting for approval\./,
      );
    expect(await empty()).toBeInTheDocument();
    // The first workspace's workflows arrive now, in the second workspace's page.
    firstRead.resolve(await client.listWorkflows(PROJECT.id));
    await act(async () => {});
    expect(screen.queryByRole("link", { name: "Welcome series" })).toBeNull();
    expect(await empty()).toBeInTheDocument();
  });

  it("writes nothing about workflows or approvals to the console", async () => {
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const shown = renderAt("/", { workspaces: withProject(), project: project([WAITING]) });
    await rows();
    shown.unmount();
    renderAt("/", {
      workspaces: withProject(),
      project: {
        ...project([WAITING]),
        listWorkflows: () => Promise.reject(new TypeError("network")),
      },
    });
    await within(await section()).findByRole("alert");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
