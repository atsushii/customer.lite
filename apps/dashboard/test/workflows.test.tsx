// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { ProjectClient, WorkflowSummary } from "../src/project/project-client";
import { formatDateTime } from "../src/ui/format";
// Read as text: vitest.config.ts keeps this stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import { emptyStateAction, expectNoAction } from "./empty-state";
import { cellUnder } from "./table-cell";
import { deferred, renderAt, stubWorkspaces } from "./render";
import { PENDING, PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = "/workflows";

function project(workflows = [WELCOME, TRIAL]): ProjectClient {
  return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
}

async function rows() {
  const table = await screen.findByRole("table", { name: "Workflows" });
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBeGreaterThan(1));
  // The 30-day figures are read on their own: wait for them, so no row changes after it is read.
  await waitFor(() => expect(screen.queryByText("Loading the last 30 days…")).toBeNull());
  return within(table).getAllByRole("row").slice(1);
}

/** The rows listed now, for a wait to check again: a find inside a wait restarts on each retry. */
function listedNow() {
  return within(screen.getByRole("table", { name: "Workflows" }))
    .getAllByRole("row")
    .slice(1);
}

/** What a screen reader reads: an aria-hidden copy for the eye is left out. */
function readText(element: Element) {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent;
}

function cells(row: HTMLElement) {
  return within(row).getAllByRole("cell").map(readText);
}

describe("Workflows", () => {
  it("lists each workflow with its trigger, status, and live and latest versions", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: project() });
    const table = await screen.findByRole("table", { name: "Workflows" });
    const [trial, welcome] = await rows();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual([
      "Workflow",
      "Status",
      "Live version",
      "Latest version",
      "Sent, last 30 days",
      "Delivered, last 30 days",
      "Trigger event",
      "Updated",
    ]);
    // The most recently updated first.
    expect(cells(trial!)).toEqual([
      "Trial endingwf_trial",
      "Draft",
      "None",
      "v1not live",
      "None",
      "None sent",
      "trial.ending",
      expect.any(String),
    ]);
    expect(cells(welcome!)).toEqual([
      "Welcome serieswf_welcome",
      "Live",
      "v2",
      "v3not live",
      "None",
      "None sent",
      "signup.completed",
      expect.any(String),
    ]);
    expect(within(welcome!).getByRole("link", { name: "Welcome series" })).toHaveAttribute(
      "href",
      "/workflows/wf_welcome",
    );
  });

  it("stacks its rows on a narrow frame, with a pending approval shown once", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
    });
    const table = await screen.findByRole("table", { name: "Workflows" });
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    const [row] = await rows();
    expect(within(row!).getAllByText("v3 awaiting approval")).toHaveLength(1);
    expect(within(row!).getByText("Live").closest("td")).toHaveAttribute("data-label", "Status");
  });

  it("lets a workflow's name wrap anywhere, so it never widens its column", async () => {
    const nameText = ".workflows-table td .workflow-cell .workflow-name .author-text";
    const css = componentsCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = css.indexOf(`${nameText} {`);
    expect(rule).toBeGreaterThanOrEqual(0);
    expect(css.slice(rule, css.indexOf("}", rule))).toMatch(/overflow-wrap:\s*anywhere/);

    renderAt(PAGE, { workspaces: withProject(), project: project() });
    const table = await screen.findByRole("table", { name: "Workflows" });
    const [, welcome] = await rows();
    expect(table.closest(".workflows-table")).not.toBeNull();
    const name = within(welcome!).getByRole("link", { name: "Welcome series" });
    expect(name.querySelector(".author-text")!.matches(nameText)).toBe(true);
  });

  it("does not flag a latest version that is the live one", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: project([{ ...WELCOME, liveVersion: 3 }]),
    });
    const [welcome] = await rows();
    expect(
      ["Live version", "Latest version"].map((header) => readText(cellUnder(welcome!, header))),
    ).toEqual(["v3", "v3"]);
  });

  it("shows the names and events the author wrote under their headers, never as HTML", async () => {
    const name = '<img src=x onerror="alert(1)">';
    renderAt(PAGE, {
      workspaces: withProject(),
      project: project([{ ...WELCOME, name }]),
    });
    const [row] = await rows();
    const link = within(row!).getByRole("link", { name });
    expect(link.querySelector("[data-author-text]")).toHaveTextContent(name);
    expect(row!.querySelector("img")).toBeNull();
    expect(within(row!).getByText("signup.completed")).toHaveAttribute("data-author-text");
  });

  it("has no chips, no line that explains its text, and no description under the heading", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }, TRIAL]),
    });
    const table = await screen.findByRole("table", { name: "Workflows" });
    const [, welcome] = await rows();
    // The name is a link with the ID under it in mono; the one tag is "awaiting approval".
    const name = within(welcome!).getByRole("link", { name: "Welcome series" });
    expect(name.nextElementSibling).toHaveTextContent("wf_welcome");
    expect(name.nextElementSibling).toHaveAttribute("data-author-id");
    expect(table.querySelector(".tag, .chip, [data-author-text='tinted'], code")).toBeNull();
    expect(
      [...table.querySelectorAll(".waiting")]
        .filter((tag) => tag.closest('[aria-hidden="true"]') === null)
        .map((tag) => tag.textContent),
    ).toEqual(["v3 awaiting approval"]);
    expect(within(welcome!).getByText("not live")).toHaveClass("muted");
    const main = screen.getByRole("main");
    expect(main.querySelector(".page-header p")).toBeNull();
    expect(within(main).queryByText(/text is the workflow author/i)).toBeNull();
  });

  it("has no pending approval column while approval is off and none is pending", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: project() });
    const table = await screen.findByRole("table", { name: "Workflows" });
    await rows();
    expect(within(table).queryByRole("columnheader", { name: "Pending approval" })).toBeNull();
  });

  it("shows the pending approval column when the workspace requires approval", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: project(),
      settings: { sendApprovalRequired: true },
    });
    const table = await screen.findByRole("table", { name: "Workflows" });
    const [trial] = await rows();
    // What a reader acts on comes straight after the name, before the trigger event.
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual([
      "Workflow",
      "Status",
      "Pending approval",
      "Live version",
      "Latest version",
      "Sent, last 30 days",
      "Delivered, last 30 days",
      "Trigger event",
      "Updated",
    ]);
    expect(
      ["Workflow", "Status", "Pending approval", "Trigger event"].map((header) =>
        readText(cellUnder(trial!, header)),
      ),
    ).toEqual(["Trial endingwf_trial", "Draft", "None", "trial.ending"]);
  });

  it("shows a pending approval whenever one is pending, linked to the workflow's approval", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
    });
    const [welcome] = await rows();
    const link = within(welcome!).getByRole("link", { name: /^v3 awaiting approval/ });
    expect(link).toHaveAttribute("href", "/workflows/wf_welcome#pending-approval");
    expect(
      within(welcome!).getByText(`until ${formatDateTime(PENDING.expiresAt)}`),
    ).toBeInTheDocument();
  });

  it("says when it shows only the 100 most recently updated workflows", async () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => ({ ...TRIAL, id: `wf_${n}`, name: `Workflow ${n}` }));
    const full = renderAt(PAGE, { workspaces: withProject(), project: project(many(100)) });
    expect(
      await screen.findByText("Showing the 100 most recently updated workflows."),
    ).toBeInTheDocument();
    full.unmount();

    renderAt(PAGE, { workspaces: withProject(), project: project(many(99)) });
    // By text, not by role: naming every element of a 99-row table on each retry is slow.
    expect((await screen.findByText("Workflow 98")).closest("a")).not.toBeNull();
    expect(screen.queryByText(/Showing the 100/)).toBeNull();
  });

  // DESIGN.md, States: New workflow is in the header, so the empty state has no action of its own.
  it("says New workflow makes a draft when there is none, offers no action, and has no filter", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: project([]) });
    const title = await screen.findByText("No workflows yet");
    expect(title.closest(".state")).toHaveTextContent(
      /^No workflows yet\s*New workflow creates one as a draft: nothing sends until it is made live and, when approval is on, approved\.$/,
    );
    expectNoAction("No workflows yet");
    const header = screen.getByRole("main").querySelector<HTMLElement>(".page-header")!;
    expect(within(header).getByRole("link", { name: "New workflow" })).toHaveAttribute(
      "href",
      "/workflows/_new",
    );
    expect(screen.queryByRole("combobox", { name: "Status" })).toBeNull();
  });

  // A link with a status still opens on No workflows yet: with no filter on screen, "no match"
  // would name a filter the reader cannot see or take off.
  it("says No workflows yet, not that none match, when a filtered link opens an empty project", async () => {
    renderAt(`${PAGE}?status=active`, { workspaces: withProject(), project: project([]) });
    await screen.findByText("No workflows yet");
    expectNoAction("No workflows yet");
    expect(screen.queryByText("No workflows match this filter")).toBeNull();
  });

  it("filters the workflows by status, in the link, and Back returns to the filter before", async () => {
    const user = userEvent.setup();
    const stopped = { ...TRIAL, id: "wf_stopped", name: "Stopped one", status: "stopped" as const };
    const view = renderAt(PAGE, {
      workspaces: withProject(),
      project: project([WELCOME, stopped, TRIAL]),
    });
    await rows();
    const status = screen.getByRole("combobox", { name: "Status" });
    expect(
      within(status)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Any status", "Draft", "Live", "Stopped"]);
    expect(status).toHaveValue("");
    await user.selectOptions(status, "Live");
    expect(view.location()).toBe("/workflows?status=active");
    await waitFor(() => expect(listedNow()).toHaveLength(1));
    expect(cells((await rows())[0]!)[0]).toBe("Welcome serieswf_welcome");
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Draft");
    await waitFor(() => expect(cells(listedNow()[0]!)[0]).toBe("Trial endingwf_trial"));
    await view.back();
    await waitFor(() =>
      expect(listedNow().map((tr) => cells(tr)[0])).toEqual(["Welcome serieswf_welcome"]),
    );
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("active");
    await view.back();
    expect(view.location()).toBe("/workflows");
    await waitFor(() => expect(listedNow()).toHaveLength(3));
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
  });

  it("takes the filter off the link with Any status", async () => {
    const user = userEvent.setup();
    const view = renderAt(`${PAGE}?status=draft`, {
      workspaces: withProject(),
      project: project(),
    });
    await rows();
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Any status");
    expect(view.location()).toBe("/workflows");
    await waitFor(() => expect(listedNow()).toHaveLength(2));
  });

  it("opens on the status its link names", async () => {
    renderAt(`${PAGE}?status=draft`, { workspaces: withProject(), project: project() });
    const listed = await rows();
    expect(listed.map((tr) => cells(tr)[0])).toEqual(["Trial endingwf_trial"]);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("draft");
  });

  // DESIGN.md, States: the filtered empty state ends in one action, a link to every workflow.
  it("says when no workflow has the status, with one link to all of them", async () => {
    renderAt(`${PAGE}?status=stopped`, { workspaces: withProject(), project: project() });
    await screen.findByText("No workflows match this filter");
    expect(
      emptyStateAction("No workflows match this filter", { link: "Show all workflows" }),
    ).toHaveAttribute("href", "/workflows");
    expect(screen.getByText("No workflows match this filter").closest(".state")).toHaveTextContent(
      "None of the workflows is Stopped.",
    );
    // The header stays, so the reader sees what the list holds.
    expect(screen.getByRole("columnheader", { name: "Status" })).toBeInTheDocument();
    // No row has figures, so the period they count is not said.
    expect(screen.queryByText(/^Last 30 days:|^Loading the last 30 days/)).toBeNull();
  });

  it("keeps a status the link names that it does not know, as given, and lists none", async () => {
    renderAt(`${PAGE}?status=paused`, { workspaces: withProject(), project: project() });
    await screen.findByText("No workflows match this filter");
    const status = screen.getByRole("combobox", { name: "Status" });
    expect(status).toHaveValue("paused");
    expect(within(status).getByRole("option", { name: "paused" })).toBeInTheDocument();
    expect(screen.getByText("No workflows match this filter").closest(".state")).toHaveTextContent(
      "None of the workflows is paused.",
    );
  });

  it("says among how many it filtered when it shows only the 100 most recently updated", async () => {
    const many = Array.from({ length: 100 }, (_, n) => ({ ...TRIAL, id: `wf_${n}` }));
    renderAt(`${PAGE}?status=active`, { workspaces: withProject(), project: project(many) });
    await screen.findByText("No workflows match this filter");
    expect(screen.getByText("No workflows match this filter").closest(".state")).toHaveTextContent(
      "None of the 100 most recently updated workflows is Live.",
    );
    // The state says it, so the line under the table does not say it again.
    expect(screen.queryByText(/^Showing the 100 most recently updated/)).toBeNull();
  });

  it("says the workspace has no project yet, and where an admin creates it", async () => {
    const listWorkflows = vi.fn(() => Promise.resolve([]));
    renderAt(PAGE, {
      workspaces: stubWorkspaces(),
      project: { ...project(), listWorkflows },
    });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "API keys" }),
    ).toHaveAttribute("href", "/settings/api-keys");
    expect(listWorkflows).not.toHaveBeenCalled();
  });

  it("shows loading, then an error with Try again that reads again", async () => {
    const user = userEvent.setup();
    const first = deferred<WorkflowSummary[]>();
    const listWorkflows = vi
      .fn<ProjectClient["listWorkflows"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue([]);
    renderAt(PAGE, { workspaces: withProject(), project: { ...project(), listWorkflows } });
    await waitFor(() => expect(listWorkflows).toHaveBeenCalled());
    expect(screen.getByText("Loading the workflows…")).toBeInTheDocument();
    first.reject(new TypeError("network"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the workflows");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No workflows yet")).toBeInTheDocument();
  });

  it("reads the workspaces again after not_found, as access may have changed", async () => {
    const listWorkspaces = vi.fn(() =>
      Promise.resolve([
        {
          id: "ws_1",
          name: "Acme",
          createdAt: 0,
          role: "admin" as const,
          sendApprovalRequired: false,
        },
      ]),
    );
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: {
        ...project(),
        listWorkflows: () => Promise.reject(new ProjectError("not_found")),
      },
    });
    await screen.findByRole("alert");
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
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
    const client = createFakeProjectClient({
      workflows: { [PROJECT.id]: [WELCOME], prj_2: [TRIAL] },
    });
    renderAt(PAGE, {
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
        listWorkflows: (projectId) => {
          listWorkflows(projectId);
          return client.listWorkflows(projectId);
        },
      },
    });
    expect(await screen.findByRole("link", { name: "Welcome series" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    expect(await screen.findByRole("link", { name: "Trial ending" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Welcome series" })).toBeNull();
    expect(listWorkflows.mock.calls.map(([id]) => id)).toEqual(["prj_1", "prj_2"]);
  });
});
