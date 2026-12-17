// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, type FakeWorkflow } from "../src/project/fake-project-client";
import type { ProjectClient } from "../src/project/project-client";
import { formatDateTime } from "../src/ui/format";
import { byWorkflow, figures } from "./metrics-fixtures";
import { deferred, precedes, renderAt, stubWorkspaces } from "./render";
import {
  DAY,
  definition,
  PENDING,
  PROJECT,
  T0,
  TRIAL,
  WELCOME,
  withProject,
} from "./workflow-fixtures";

// The Overview as a home (DESIGN.md, "Overview"), after Customer.io's Home: a greeting that says
// what waits on a person, the workflows changed most recently with their versions and their last
// 30 days, and the recent changes beside them.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function project(workflows: FakeWorkflow[]): ProjectClient {
  return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
}

/** A live workflow on v1, its only version, saved on `day`. */
function live(id: string, name: string, day: number): FakeWorkflow {
  return {
    id,
    name,
    status: "active",
    liveVersion: 1,
    versions: [{ createdAt: T0 + day * DAY, definition: definition(`${id}.event`, name) }],
  };
}

const greeting = async () => {
  const main = await screen.findByRole("main");
  return main.querySelector(".page-header p")!;
};

describe("the greeting on the Overview", () => {
  it.each([
    [5, "Good morning."],
    [11, "Good morning."],
    [12, "Good afternoon."],
    [17, "Good afternoon."],
    [18, "Good evening."],
    [4, "Good evening."],
  ])("at %i o'clock in the browser's zone says %s", async (hour, words) => {
    vi.spyOn(Date.prototype, "getHours").mockReturnValue(hour);
    renderAt("/", { workspaces: withProject(), project: project([]) });
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    expect(await greeting()).toHaveTextContent(new RegExp(`^${words}`));
  });

  it("then says how many versions are waiting for approval", async () => {
    vi.spyOn(Date.prototype, "getHours").mockReturnValue(9);
    const other = { ...TRIAL, id: "wf_other", pendingApproval: PENDING };
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }, other]),
    });
    await screen.findByRole("list", { name: "Workflows awaiting approval" });
    expect(await greeting()).toHaveTextContent(
      "Good morning. 2 versions are waiting for approval.",
    );
  });

  it("in the singular for one, and says nothing more when none waits", async () => {
    vi.spyOn(Date.prototype, "getHours").mockReturnValue(9);
    const { unmount } = renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
    });
    await screen.findByRole("list", { name: "Workflows awaiting approval" });
    expect(await greeting()).toHaveTextContent(
      /^Good morning\. 1 version is waiting for approval\.$/,
    );
    unmount();
    renderAt("/", { workspaces: withProject(), project: project([WELCOME]) });
    await screen.findByText(/No version is waiting for approval/);
    expect(await greeting()).toHaveTextContent(/^Good morning\.$/);
  });

  it("says at least that many when the read is a full page, since an older workflow may have one too", async () => {
    vi.spyOn(Date.prototype, "getHours").mockReturnValue(9);
    const many = Array.from({ length: 100 }, (_, i) => live(`wf_${i}`, `Flow ${i}`, 1));
    many[0] = { ...many[0]!, pendingApproval: PENDING };
    renderAt("/", { workspaces: withProject(), project: project(many) });
    await screen.findByRole("list", { name: "Workflows awaiting approval" });
    expect(await greeting()).toHaveTextContent(
      /^Good morning\. At least 1 version is waiting for approval\.$/,
    );
  });
});

describe("Recent workflows", () => {
  const section = () => screen.findByRole("region", { name: "Recent workflows" });

  async function cards() {
    const list = await within(await section()).findByRole("list", {
      name: "Recently updated workflows",
    });
    return within(list).getAllByRole("listitem");
  }

  it("shows the first 4 workflows as workflows.list orders them, the most recently updated first, each one link to its page", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([
        live("wf_a", "Alpha", 1),
        live("wf_b", "Bravo", 6),
        live("wf_c", "Charlie", 3),
        live("wf_d", "Delta", 5),
        live("wf_e", "Echo", 4),
      ]),
    });
    const shown = await cards();
    expect(shown).toHaveLength(4);
    const links = shown.map((card) => within(card).getByRole("link"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/workflows/wf_b",
      "/workflows/wf_d",
      "/workflows/wf_e",
      "/workflows/wf_c",
    ]);
    // One link a card: the whole card.
    expect(shown.every((card) => within(card).getAllByRole("link").length === 1)).toBe(true);
    expect(
      within(await section()).getByRole("link", { name: "Show all workflows" }),
    ).toHaveAttribute("href", "/workflows");
  });

  it("says on each card what it is, its status, its versions and when it was updated", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WELCOME, TRIAL]) });
    const [trial, welcome] = await cards();
    expect(trial).toHaveTextContent("Workflow");
    expect(within(trial!).getByText("Trial ending")).toHaveAttribute("data-author-text");
    expect(within(trial!).getByText("wf_trial")).toHaveAttribute("data-author-id");
    expect(trial).toHaveTextContent("Draft");
    expect(trial).toHaveTextContent("v1 not live");
    expect(trial).toHaveTextContent(`Updated ${formatDateTime(T0 + 5 * DAY)}`);
    expect(welcome).toHaveTextContent("Live");
    // Live on v2 of 3: the live version and the latest, side by side.
    expect(welcome).toHaveTextContent("v2 live · v3 not live");
    expect(within(await section()).queryByRole("link", { name: "Show all workflows" })).toBeNull();
  });

  it("says which version is live when the latest one is", async () => {
    renderAt("/", { workspaces: withProject(), project: project([live("wf_a", "Alpha", 1)]) });
    const [card] = await cards();
    expect(card).toHaveTextContent("v1 live");
  });

  it("never calls a version live on a workflow stopped on it", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...live("wf_a", "Alpha", 1), status: "stopped" }]),
    });
    const [card] = await cards();
    expect(card).toHaveTextContent("Stopped");
    expect(card).not.toHaveTextContent("live");
    expect(within(card!).getByText("v1")).toHaveClass("muted");
  });

  it("shows a pending approval as the amber tag, which is no second link inside the card", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
    });
    const [card] = await cards();
    const tag = within(card!).getByText("v3 awaiting approval");
    expect(tag).toHaveClass("waiting");
    expect(tag.closest("a")).toBe(within(card!).getByRole("link"));
    expect(card).toHaveTextContent("v2 live · v3 awaiting approval");
    expect(card).not.toHaveTextContent("v3 not live");
  });

  it("says there is no workflow yet and how to have the assistant write one, with no action of its own", async () => {
    renderAt("/", { workspaces: withProject(), project: project([]) });
    const shown = await section();
    const empty = await within(shown).findByText(/^No workflows yet\./);
    expect(empty).toHaveTextContent(
      "No workflows yet. Ask your assistant to write one, for example: When my app sends a signup event for a customer, send them a welcome email. Its command is in Your assistant, above.",
    );
    expect(precedes(screen.getByRole("heading", { name: "Your assistant" }), empty)).toBe(true);
    expect(empty.querySelector("q")).toHaveTextContent(
      "When my app sends a signup event for a customer, send them a welcome email.",
    );
    // MCP first: the one action is Your assistant's command, not a form here.
    expect(within(shown).queryByRole("link")).toBeNull();
  });

  it("says a workspace with no project yet has no workflows, with no action: Needs attention says where an admin creates it", async () => {
    renderAt("/", { workspaces: stubWorkspaces(), project: project([WELCOME]) });
    const shown = await section();
    expect(
      await within(shown).findByText("No project yet, so there are no workflows."),
    ).toBeVisible();
    expect(within(shown).queryByRole("link")).toBeNull();
  });

  it("says it is reading, and after a failure points to Try again under Needs attention, with no alert of its own", async () => {
    const read = deferred<never>();
    const failing = createFakeProjectClient({});
    failing.listWorkflows = () => read.promise;
    renderAt("/", { workspaces: withProject(), project: failing });
    const shown = await section();
    expect(within(shown).getByRole("status")).toHaveTextContent("Loading the workflows…");
    // The greeting adds no count while it does not know.
    expect(await greeting()).toHaveTextContent(/^Good (morning|afternoon|evening)\.$/);
    read.reject(new Error("offline"));
    expect(
      await within(shown).findByText(
        "Could not read the recent workflows. Try again under Needs attention.",
      ),
    ).toBeVisible();
    expect(within(shown).queryByRole("alert")).toBeNull();
    expect(await greeting()).toHaveTextContent(/^Good (morning|afternoon|evening)\.$/);
  });

  it("says only that it could not read when the workflows could not be read", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: { ...project([WELCOME]), listWorkflows: () => Promise.reject(new Error("offline")) },
    });
    const shown = await section();
    expect(
      await within(shown).findByText(
        "Could not read the recent workflows. Try again under Needs attention.",
      ),
    ).toBeVisible();
    expect(within(shown).queryByRole("list", { name: "Recently updated workflows" })).toBeNull();
  });

  it("still shows the cards when only an admin's keys could not be read: they add only to the page", async () => {
    renderAt("/", {
      workspaces: stubWorkspaces({
        listProjects: () => Promise.resolve([PROJECT]),
        listApiKeys: () => Promise.reject(new Error("offline")),
      }),
      project: project([WELCOME]),
    });
    const shown = await section();
    expect(
      await within(shown).findByRole("list", { name: "Recently updated workflows" }),
    ).toBeVisible();
    expect(within(shown).queryByText(/^Could not read/)).toBeNull();
  });

  it("names each card's link by the workflow's name, and describes it by the rest, its ID first", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
    });
    const [card] = await cards();
    const link = within(card!).getByRole("link", { name: "Welcome series" });
    expect(link).toHaveAccessibleDescription(
      `${WELCOME.id} Workflow Live v2 live · v3 awaiting approval Last 30 days: none sent Updated ${formatDateTime(T0 + 2 * DAY)}`,
    );
  });

  it("says a workflow whose sending is paused is paused, in words", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: project([
        { ...live("wf_a", "Alpha", 1), paused: { at: T0, by: { kind: "user", id: "user-1" } } },
      ]),
    });
    const [card] = await cards();
    expect(card).toHaveTextContent("Sending paused");
    expect(within(card!).getByText("Sending paused")).not.toHaveClass("waiting");
  });

  it("says on each card how many it sent and delivered in the last 30 days, from the Sending section's read", async () => {
    const getMetrics = vi.fn<ProjectClient["getMetrics"]>(async (_, query = {}) =>
      byWorkflow(query, [{ ...figures({ ok: 19, bounced: 1 }), workflowId: TRIAL.id }]),
    );
    renderAt("/", {
      workspaces: withProject(),
      project: { ...project([WELCOME, TRIAL]), getMetrics },
    });
    const [trial, welcome] = await cards();
    await waitFor(() => expect(trial).toHaveTextContent("Last 30 days: 20 sent, 19 delivered"));
    expect(welcome).toHaveTextContent("Last 30 days: none sent");
    // One read of the last 30 days for the cards and the Sending section.
    expect(getMetrics.mock.calls.filter(([, query]) => query?.from !== undefined)).toHaveLength(1);
  });

  it("says none sent, not 0 sent, of a workflow whose messages in the last 30 days were all skipped", async () => {
    const getMetrics = vi.fn<ProjectClient["getMetrics"]>(async (_, query = {}) =>
      byWorkflow(query, [{ ...figures({ skipped: { paused: 3 } }), workflowId: WELCOME.id }]),
    );
    renderAt("/", { workspaces: withProject(), project: { ...project([WELCOME]), getMetrics } });
    const [card] = await cards();
    await waitFor(() => expect(card).toHaveTextContent("Last 30 days: none sent"));
    expect(card).not.toHaveTextContent(/\b0 sent/);
  });

  it("says nothing of the last 30 days on a card while they are read, or when they could not be", async () => {
    const getMetrics = vi.fn<ProjectClient["getMetrics"]>(() =>
      Promise.reject(new TypeError("network")),
    );
    renderAt("/", { workspaces: withProject(), project: { ...project([WELCOME]), getMetrics } });
    const [card] = await cards();
    await screen.findByText(/^Could not read the last 30 days\./);
    expect(card).not.toHaveTextContent("Last 30 days");
  });
});

describe("the Overview's columns", () => {
  it("put Needs attention and the recent workflows beside Your assistant and Recent changes", async () => {
    renderAt("/", { workspaces: withProject(), project: project([WELCOME]) });
    const main = await screen.findByRole("main");
    const recent = await screen.findByRole("region", { name: "Recent changes" });
    const needs = await screen.findByRole("region", { name: "Needs attention" });
    const resume = await screen.findByRole("region", { name: "Recent workflows" });
    expect(recent.closest(".overview-side")).not.toBeNull();
    expect(
      (await screen.findByRole("region", { name: "Your assistant" })).closest(".overview-side"),
    ).not.toBeNull();
    expect(needs.closest(".overview-main")).not.toBeNull();
    expect(resume.closest(".overview-main")).not.toBeNull();
    expect(main.querySelector(".overview-columns")).toContainElement(recent);
  });
});
