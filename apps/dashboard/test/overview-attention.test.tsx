// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { MCP_OAUTH_META_NAME } from "../src/mcp-oauth-meta";
import { NeedsAttention } from "../src/pages/NeedsAttention";
import { createFakeProjectClient, type FakeWorkflow } from "../src/project/fake-project-client";
import type { ProjectClient, Sending } from "../src/project/project-client";
import { formatDateTime } from "../src/ui/format";
import {
  addPageMeta,
  deferred,
  precedes,
  removePageMeta,
  renderAt,
  stubWorkspaces,
  TEST_WORKSPACE,
} from "./render";
import { DAY, PENDING, PROJECT, T0, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// Needs attention on the Overview (DESIGN.md, "Overview"): what waits on a person, first on the
// home. Paused sending holds mail until someone resumes it, so it is listed with the versions
// awaiting approval: all of the project's sending (`sending.get`) and each workflow's own pause
// (`workflows.list`). Nothing on the Overview pauses, resumes or approves.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const BY_YOU = { kind: "user" as const, id: "user-1" };
const PAUSED_AT = T0 + 6 * DAY;
const PAUSED = { at: PAUSED_AT, by: BY_YOU };
const ALL_PAUSED: Sending = { projectId: PROJECT.id, paused: PAUSED, sendApprovalRequired: false };

function project(
  workflows: FakeWorkflow[],
  sending?: Sending | ((projectId: string) => Promise<Sending>),
): ProjectClient {
  return createFakeProjectClient({
    workflows: { [PROJECT.id]: workflows },
    ...(sending === undefined ? {} : { sending: { [PROJECT.id]: sending } }),
  });
}

const section = () => screen.findByRole("region", { name: "Needs attention" });
const pausedRows = async () =>
  within(await within(await section()).findByRole("list", { name: "Paused sending" })).getAllByRole(
    "listitem",
  );

describe("Needs attention on the Overview", () => {
  it("links to a scheduled workflow whose audience was over the cap", async () => {
    const client = createFakeProjectClient({
      workflows: {
        [PROJECT.id]: Array.from({ length: 101 }, (_, index) => ({
          ...WELCOME,
          id: "workflow_" + index,
        })),
      },
      scheduleFailures: {
        [PROJECT.id]: [
          {
            id: "occ_old",
            workflowId: WELCOME.id,
            name: WELCOME.name,
            version: 3,
            fireAt: T0,
            status: "recipient_cap",
          },
        ],
      },
    });
    renderAt("/", { workspaces: withProject(), project: client });
    const list = await within(await section()).findByRole("list", {
      name: "Scheduled sends needing attention",
    });
    expect(list).toHaveTextContent("Recipient limit exceeded. No email was sent.");
    expect(within(list).getByRole("link", { name: WELCOME.name })).toHaveAttribute(
      "href",
      "/workflows/" + WELCOME.id + "?version=3",
    );
  });

  it("comes first among the page's sections, in the main column", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WELCOME]) });
    const shown = await section();
    expect(shown.closest(".overview-main")).not.toBeNull();
    expect(screen.getAllByRole("heading", { level: 2 })[0]).toHaveTextContent("Needs attention");
  });

  it("says when all of the project's sending is paused, and since when, first", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }], ALL_PAUSED),
    });
    const [row] = await pausedRows();
    expect(row).toHaveTextContent(`All sending is paused since ${formatDateTime(PAUSED_AT)}`);
    const approvals = within(await section()).getByRole("list", {
      name: "Workflows awaiting approval",
    });
    expect(precedes(row!, approvals)).toBe(true);
  });

  it("says first in the greeting that all sending is paused", async () => {
    vi.spyOn(Date.prototype, "getHours").mockReturnValue(9);
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }], ALL_PAUSED),
    });
    await pausedRows();
    expect(screen.getByRole("main").querySelector(".page-header p")).toHaveTextContent(
      /^Good morning\. All sending is paused\. 1 version is waiting for approval\.$/,
    );
  });

  const cards = async () =>
    within(await screen.findByRole("list", { name: "Recently updated workflows" })).getAllByRole(
      "listitem",
    );

  it("says on every active workflow's card that its sending is paused while all of it is", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([WELCOME, { ...WELCOME, id: "wf_2", name: "Second" }], ALL_PAUSED),
    });
    await pausedRows();
    for (const card of await cards()) expect(card).toHaveTextContent("Sending paused");
  });

  it("does not say a draft or stopped workflow's sending is paused by the project's pause: it sends nothing", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([TRIAL, { ...WELCOME, id: "wf_2", status: "stopped" }], ALL_PAUSED),
    });
    await pausedRows();
    for (const card of await cards()) expect(card).not.toHaveTextContent("Sending paused");
  });

  it("still says a stopped workflow's own pause, which holds until it is resumed", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, status: "stopped", paused: PAUSED }]),
    });
    expect(await pausedRows()).toHaveLength(1);
    const [card] = await cards();
    expect(card).toHaveTextContent("Stopped");
    expect(card).toHaveTextContent("Sending paused");
  });

  it("lists each workflow whose sending is paused, linked to it, with its ID", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, paused: PAUSED }, TRIAL]),
    });
    const rows = await pausedRows();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(within(row!).getByRole("link", { name: "Welcome series" })).toHaveAttribute(
      "href",
      "/workflows/wf_welcome",
    );
    expect(within(row!).getByText("wf_welcome")).toHaveAttribute("data-author-id");
    expect(row).toHaveTextContent(`Sending paused since ${formatDateTime(PAUSED_AT)}`);
  });

  it("lists the project's pause before the workflows' own", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, paused: PAUSED }], ALL_PAUSED),
    });
    const rows = await pausedRows();
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^All sending is paused/),
      expect.stringMatching(/^Welcome series/),
    ]);
  });

  it("says what a pause holds and how it ends, with no control of its own", async () => {
    renderAt("/", { workspaces: withProject(), project: project([TRIAL], ALL_PAUSED) });
    await pausedRows();
    const shown = await section();
    const note = within(shown).getByText(/^Paused messages wait/);
    expect(note).toHaveTextContent(
      "Paused messages wait, and any still waiting 72 hours after they first waited are skipped. Ask your assistant to resume sending when it is safe (sending.resume, workflows.resume).",
    );
    expect(note).toHaveClass("muted");
    expect(within(shown).queryAllByRole("button")).toEqual([]);
  });

  it("sets the actions that resume in mono, as machine values", async () => {
    renderAt("/", { workspaces: withProject(), project: project([TRIAL], ALL_PAUSED) });
    await pausedRows();
    const shown = await section();
    expect(within(shown).getByText("sending.resume")).toHaveClass("mono");
    expect(within(shown).getByText("workflows.resume")).toHaveClass("mono");
  });

  describe("says who can resume, as the assistant connects", () => {
    const asMember = () =>
      stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
        listProjects: () => Promise.resolve([PROJECT]),
      });
    const note = async () =>
      (await within(await section()).findByText(/^Paused messages wait/)).textContent;
    const WAIT =
      "Paused messages wait, and any still waiting 72 hours after they first waited are skipped.";

    it("tells a member whose assistant has a project key, which can do everything, to ask it", async () => {
      renderAt("/", { workspaces: asMember(), project: project([TRIAL], ALL_PAUSED) });
      expect(await note()).toBe(
        `${WAIT} Ask your assistant to resume sending when it is safe (sending.resume, workflows.resume).`,
      );
    });

    describe("where the page says MCP OAuth is on", () => {
      beforeEach(() => addPageMeta(MCP_OAUTH_META_NAME, "true"));
      afterEach(() => removePageMeta());

      it("tells a member that an admin resumes: a member's sign-in may not", async () => {
        renderAt("/", { workspaces: asMember(), project: project([TRIAL], ALL_PAUSED) });
        expect(await note()).toBe(
          `${WAIT} An admin resumes sending when it is safe (sending.resume, workflows.resume).`,
        );
      });

      it("tells an admin that the assistant needs the admin access they allow when connecting it", async () => {
        renderAt("/", { workspaces: withProject(), project: project([TRIAL], ALL_PAUSED) });
        expect(await note()).toBe(
          `${WAIT} Ask your assistant to resume sending when it is safe (sending.resume, workflows.resume); it needs the admin access you can allow when you connect it.`,
        );
      });
    });
  });

  it("boxes what it lists, the page's one panel, and nothing when nothing waits", async () => {
    const { unmount } = renderAt("/", {
      workspaces: withProject(),
      project: project([TRIAL], ALL_PAUSED),
    });
    await pausedRows();
    const main = screen.getByRole("main");
    expect(main.querySelectorAll(".attention-panel")).toHaveLength(1);
    expect(
      within(await section())
        .getByRole("list", { name: "Paused sending" })
        .closest(".attention-panel"),
    ).not.toBeNull();
    unmount();
    renderAt("/", { workspaces: withProject(), project: project([TRIAL]) });
    expect(
      await within(await section()).findByText(/^No version is waiting for approval\./),
    ).toBeInTheDocument();
    expect(screen.getByRole("main").querySelector(".attention-panel")).toBeNull();
    expect(within(await section()).queryByRole("list", { name: "Paused sending" })).toBeNull();
  });

  it("says nothing waits only once it knows whether all sending is paused", async () => {
    const sending = deferred<Sending>();
    renderAt("/", { workspaces: withProject(), project: project([TRIAL], () => sending.promise) });
    const shown = await section();
    await waitFor(() =>
      expect(within(shown).getByRole("status")).toHaveTextContent("Loading what needs attention…"),
    );
    expect(within(shown).queryByText(/No version is waiting/)).toBeNull();
    sending.resolve({ ...ALL_PAUSED, paused: null });
    expect(await within(shown).findByText(/^No version is waiting for approval\./)).toBeVisible();
  });

  it("shows the versions awaiting approval while it still reads whether all sending is paused", async () => {
    const sending = deferred<Sending>();
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }], () => sending.promise),
    });
    const shown = await section();
    expect(
      await within(shown).findByRole("list", { name: "Workflows awaiting approval" }),
    ).toBeVisible();
    expect(within(shown).getByRole("status")).toHaveTextContent(
      "Reading whether all of the project's sending is paused…",
    );
    sending.resolve(ALL_PAUSED);
    expect((await pausedRows())[0]).toHaveTextContent(/^All sending is paused/);
    expect(within(shown).queryByText(/^Reading whether/)).toBeNull();
  });

  it("still says all sending is paused when the workflows could not be read", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: {
        ...project([], ALL_PAUSED),
        listWorkflows: () => Promise.reject(new TypeError("network")),
      },
    });
    const shown = await section();
    expect(await within(shown).findByRole("alert")).toHaveTextContent(
      "Could not load what needs attention",
    );
    expect((await pausedRows())[0]).toHaveTextContent(/^All sending is paused/);
  });

  it("still says all sending is paused while the workflows are read", async () => {
    const workflows = deferred<never>();
    renderAt("/", {
      workspaces: withProject(),
      project: { ...project([], ALL_PAUSED), listWorkflows: () => workflows.promise },
    });
    expect((await pausedRows())[0]).toHaveTextContent(/^All sending is paused/);
    expect(within(await section()).getByText("Loading what needs attention…")).toBeVisible();
  });

  it("shows the approvals when only an admin's keys could not be read", async () => {
    renderAt("/", {
      workspaces: stubWorkspaces({
        listProjects: () => Promise.resolve([PROJECT]),
        listApiKeys: () => Promise.reject(new TypeError("network")),
      }),
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
    });
    const shown = await section();
    expect(
      await within(shown).findByRole("list", { name: "Workflows awaiting approval" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await cards()).toHaveLength(1);
  });

  it("says beside the line that nothing waits that it could not read whether all sending is paused", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: { ...project([TRIAL]), getSending: () => Promise.reject(new TypeError("network")) },
    });
    const shown = await section();
    expect(
      await within(shown).findByText(/^Could not read whether all of the project's sending/),
    ).toBeVisible();
    expect(within(shown).getByText(/^No version is waiting for approval\./)).toBeVisible();
    expect(within(shown).getByRole("button", { name: "Try again" })).toBeVisible();
  });

  it("claims no pause in the greeting when it could not read whether all sending is paused", async () => {
    vi.spyOn(Date.prototype, "getHours").mockReturnValue(9);
    renderAt("/", {
      workspaces: withProject(),
      project: {
        ...project([{ ...WELCOME, pendingApproval: PENDING }]),
        getSending: () => Promise.reject(new TypeError("network")),
      },
    });
    await within(await section()).findByText(/^Could not read whether all/);
    expect(screen.getByRole("main").querySelector(".page-header p")).toHaveTextContent(
      /^Good morning\. 1 version is waiting for approval\.$/,
    );
  });

  it("never shows the first workspace's pause after a switch", async () => {
    const user = userEvent.setup();
    const sideSending = deferred<Sending>();
    const getSending = vi.fn<ProjectClient["getSending"]>((projectId) =>
      projectId === PROJECT.id ? Promise.resolve(ALL_PAUSED) : sideSending.promise,
    );
    const client = project([TRIAL]);
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve([
            TEST_WORKSPACE,
            { id: "ws_2", name: "Side", createdAt: 0, role: "admin", sendApprovalRequired: false },
          ]),
        listProjects: (workspaceId) =>
          Promise.resolve([workspaceId === "ws_1" ? PROJECT : { id: "prj_2", createdAt: 0 }]),
      }),
      project: { ...client, listWorkflows: () => Promise.resolve([]), getSending },
    });
    await pausedRows();
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    await waitFor(() => expect(getSending).toHaveBeenCalledWith("prj_2"));
    expect(screen.queryByText(/All sending is paused/)).toBeNull();
    sideSending.resolve({ projectId: "prj_2", paused: null, sendApprovalRequired: false });
    expect(
      await within(await section()).findByText(/^No version is waiting for approval\./),
    ).toBeVisible();
    expect(screen.queryByText(/All sending is paused/)).toBeNull();
    expect(getSending.mock.calls.map(([id]) => id)).toEqual(["prj_1", "prj_2"]);
  });

  it("reads the sending of the workspace's project, and of no other", async () => {
    const client = project([TRIAL]);
    const getSending = vi.spyOn(client, "getSending");
    renderAt("/", { workspaces: withProject(), project: client });
    await within(await section()).findByText(/^No version is waiting for approval\./);
    expect(getSending.mock.calls).toEqual([[PROJECT.id]]);
  });

  it("says, without an alert, when it could not read whether all sending is paused, keeps the rest, and reads again on Try again", async () => {
    const user = userEvent.setup();
    const getSending = vi
      .fn<ProjectClient["getSending"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValue(ALL_PAUSED);
    renderAt("/", {
      workspaces: withProject(),
      project: { ...project([{ ...WELCOME, pendingApproval: PENDING }]), getSending },
    });
    const shown = await section();
    const failure = await within(shown).findByText(
      /^Could not read whether all of the project's sending is paused\./,
    );
    expect(failure).toHaveAttribute("role", "status");
    expect(within(shown).queryByRole("alert")).toBeNull();
    // What it could read stays: the version awaiting approval.
    expect(within(shown).getByRole("list", { name: "Workflows awaiting approval" })).toBeVisible();
    await user.click(within(shown).getByRole("button", { name: "Try again" }));
    expect((await pausedRows())[0]).toHaveTextContent(/^All sending is paused/);
    expect(getSending).toHaveBeenCalledTimes(2);
  });

  it("keeps the rows on screen while it reads again after Try again", async () => {
    const user = userEvent.setup();
    const retry = deferred<Sending>();
    const getSending = vi
      .fn<ProjectClient["getSending"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockReturnValueOnce(retry.promise);
    renderAt("/", {
      workspaces: withProject(),
      project: { ...project([{ ...WELCOME, pendingApproval: PENDING }]), getSending },
    });
    const shown = await section();
    await within(shown).findByText(/^Could not read whether all/);
    await user.click(within(shown).getByRole("button", { name: "Try again" }));
    expect(within(shown).getByRole("list", { name: "Workflows awaiting approval" })).toBeVisible();
    expect(within(shown).getByRole("status")).toHaveTextContent(
      "Reading again whether all of the project's sending is paused…",
    );
    retry.resolve(ALL_PAUSED);
    expect((await pausedRows())[0]).toHaveTextContent(/^All sending is paused/);
  });

  it("keeps the line that nothing waits, and the focus on Try again, while it reads again", async () => {
    const user = userEvent.setup();
    const retry = deferred<Sending>();
    const getSending = vi
      .fn<ProjectClient["getSending"]>()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockReturnValueOnce(retry.promise);
    renderAt("/", { workspaces: withProject(), project: { ...project([TRIAL]), getSending } });
    const shown = await section();
    await within(shown).findByText(/^Could not read whether all/);
    const button = within(shown).getByRole("button", { name: "Try again" });
    await user.click(button);
    expect(within(shown).getByText(/^No version is waiting for approval\./)).toBeVisible();
    expect(within(shown).queryByText("Loading what needs attention…")).toBeNull();
    expect(button).toHaveFocus();
    retry.resolve({ ...ALL_PAUSED, paused: null });
    await waitFor(() =>
      expect(within(shown).queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(within(shown).getByText(/^No version is waiting for approval\./)).toBeVisible();
  });

  it("says nothing of the pause when sending.get finds no project the workflows' read had", async () => {
    // A race between the two reads' lookups of the project, set directly: the order of the
    // page's lookups is not what this pins.
    const workflows = await project([{ ...WELCOME, pendingApproval: PENDING }]).listWorkflows(
      PROJECT.id,
    );
    render(
      <MemoryRouter>
        <NeedsAttention
          progress={{
            status: "ready",
            projectId: PROJECT.id,
            data: { workflows },
            readAt: T0,
            startedAt: T0,
            refresh: { status: "idle", code: null },
          }}
          reload={() => {}}
          sending={{ state: { status: "no-project" }, reload: () => {} }}
          projectPause={null}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("list", { name: "Workflows awaiting approval" })).toBeVisible();
    expect(screen.queryByText(/^Reading/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("reads no sending in a workspace with no project yet", async () => {
    const client = project([]);
    const getSending = vi.spyOn(client, "getSending");
    renderAt("/", { workspaces: stubWorkspaces(), project: client });
    expect(await within(await section()).findByText("No project yet")).toBeInTheDocument();
    expect(getSending).not.toHaveBeenCalled();
  });
});
