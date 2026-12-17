// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import type { ProjectClient } from "../src/project/project-client";
import { emptyStateAction } from "./empty-state";
import { renderAt } from "./render";
import { PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// The search on Workflows (DESIGN.md, "Workflows and Workflow"): by a workflow's name or ID,
// among the workflows the page lists, written into the link beside the status filter.
//
// A test waits on `renderedLocation()` when its next step needs the page rendered at the link
// the search wrote. The page resyncs its words only on a link it renders: a Back taken before
// the write is rendered lands on the entry the page still shows, so it keeps the words. A
// browser has that window too, one render long; it is a known limit of the page.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = "/workflows";
const STOPPED = {
  ...TRIAL,
  id: "wf_welcome_back",
  name: "Welcome back",
  status: "stopped" as const,
};

function project(workflows = [WELCOME, STOPPED, TRIAL]): ProjectClient {
  return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
}

/** The names of the workflows listed now. */
function listed(): string[] {
  const table = screen.getByRole("table", { name: "Workflows" });
  return within(table)
    .queryAllByRole("link")
    .filter((link) => link.classList.contains("workflow-name"))
    .map((link) => link.textContent!);
}

async function loaded() {
  await screen.findByRole("table", { name: "Workflows" });
  await waitFor(() => expect(listed().length).toBeGreaterThan(0));
}

const search = () => screen.getByRole("searchbox", { name: "Name or ID" });

describe("the search on Workflows", () => {
  it("lists the workflows whose name or ID has the words, whatever their case", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "SERIES");
    await waitFor(() => expect(listed()).toEqual(["Welcome series"]));
    await user.clear(search());
    await user.type(search(), "wf_tri");
    await waitFor(() => expect(listed()).toEqual(["Trial ending"]));
  });

  it("writes the search into the link, and Back undoes the whole search at once", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "trial");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=trial"));
    await view.back();
    await waitFor(() => expect(view.location()).toBe("/workflows"));
    await waitFor(() => expect(listed()).toHaveLength(3));
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe(""));
  });

  // A browser refuses a page that rewrites its address on every key, so the list follows the
  // field at once and the link only once typing pauses.
  it("lists as each key is typed, and writes the link once typing pauses", async () => {
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    vi.useFakeTimers();
    try {
      for (const typed of ["t", "tr", "tri", "tria", "trial"]) {
        fireEvent.change(search(), { target: { value: typed } });
        act(() => vi.advanceTimersByTime(100));
      }
      expect(listed()).toEqual(["Trial ending"]);
      expect(view.location()).toBe("/workflows");
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(view.location()).toBe("/workflows?search=trial");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps one history entry for a search typed with pauses", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "tr");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=tr"));
    await user.type(search(), "ial");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=trial"));
    await user.clear(search());
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows"));
    await user.type(search(), "welcome");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=welcome"));
    await view.back();
    await waitFor(() => expect(view.location()).toBe("/workflows"));
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe(""));
    // The first entry: there is no other before it.
    await view.back();
    await view.go(1);
    await waitFor(() => expect(view.location()).toBe("/workflows?search=welcome"));
  });

  it("drops a write still waiting when Show all workflows is followed", async () => {
    const user = userEvent.setup();
    const view = renderAt(`${PAGE}?search=zzz`, { workspaces: withProject(), project: project() });
    await screen.findByText("No workflows match this search");
    fireEvent.change(search(), { target: { value: "zzzz" } });
    await user.click(screen.getByRole("link", { name: "Show all workflows" }));
    await waitFor(() => expect(listed()).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(view.location()).toBe("/workflows");
    expect((search() as HTMLInputElement).value).toBe("");
  });

  it("makes no write that would not change the link", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "   ");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await user.clear(search());
    await user.type(search(), "trial");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=trial"));
    await view.back();
    // No entry for the spaces: Back reaches the page as opened.
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows"));
    await view.go(1);
    await waitFor(() => expect(view.location()).toBe("/workflows?search=trial"));
  });

  it("takes the search off the link when the field is emptied", async () => {
    const user = userEvent.setup();
    const view = renderAt(`${PAGE}?search=trial`, {
      workspaces: withProject(),
      project: project(),
    });
    await loaded();
    await user.clear(search());
    await waitFor(() => expect(view.location()).toBe("/workflows"));
    await waitFor(() => expect(listed()).toHaveLength(3));
  });

  it("opens on the search its link names, and ignores one of spaces only", async () => {
    const first = renderAt(`${PAGE}?search=trial`, {
      workspaces: withProject(),
      project: project(),
    });
    await loaded();
    expect(search()).toHaveValue("trial");
    expect(listed()).toEqual(["Trial ending"]);
    first.unmount();

    renderAt(`${PAGE}?search=%20%20`, { workspaces: withProject(), project: project() });
    await loaded();
    expect(listed()).toHaveLength(3);
  });

  it("combines with the status filter, each kept in the link when the other changes", async () => {
    const user = userEvent.setup();
    const view = renderAt(`${PAGE}?search=welcome`, {
      workspaces: withProject(),
      project: project(),
    });
    await loaded();
    expect(listed()).toEqual(["Welcome back", "Welcome series"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Stopped");
    await waitFor(() => expect(view.location()).toBe("/workflows?search=welcome&status=stopped"));
    await waitFor(() => expect(listed()).toEqual(["Welcome back"]));
    expect(search()).toHaveValue("welcome");
  });

  it("keeps words typed just before the status changes", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    fireEvent.change(search(), { target: { value: "welcome" } });
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Stopped");
    await waitFor(() =>
      expect(view.renderedLocation()).toBe("/workflows?status=stopped&search=welcome"),
    );
    expect((search() as HTMLInputElement).value).toBe("welcome");
    expect(listed()).toEqual(["Welcome back"]);
  });

  it("says how many of the listed workflows it shows, to a screen reader as well", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "welcome");
    expect(await screen.findByText("Showing 2 of 3 workflows.", { selector: ".muted" }));
    // Told once typing pauses, by a region that was in the page before the first key.
    const region = document.querySelector('[aria-live="polite"].visually-hidden')!;
    await waitFor(() => expect(region).toHaveTextContent("Showing 2 of 3 workflows."));
    await user.clear(search());
    await user.type(search(), "zzz");
    await waitFor(() => expect(region).toHaveTextContent("No workflows match."));
    expect(screen.queryByText("No workflows match.", { selector: ".muted" })).toBeNull();
  });

  it("says one workflow, not one workflows", async () => {
    renderAt(`${PAGE}?search=trial`, { workspaces: withProject(), project: project([TRIAL]) });
    expect(await screen.findByText("Showing 1 of 1 workflow.")).toBeInTheDocument();
  });

  it("matches full-width letters typed with an input method, and ignores invisible characters", async () => {
    const first = renderAt(`${PAGE}?search=${encodeURIComponent("ｗｆ＿ｔｒｉａｌ")}`, {
      workspaces: withProject(),
      project: project(),
    });
    await loaded();
    expect(listed()).toEqual(["Trial ending"]);
    first.unmount();

    renderAt(`${PAGE}?search=%E2%80%8B`, { workspaces: withProject(), project: project() });
    await loaded();
    expect(listed()).toHaveLength(3);
  });

  it("shows the words of an entry it wrote when Forward returns to it", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "trial");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=trial"));
    await view.back();
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe(""));
    await view.go(1);
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe("trial"));
    expect(listed()).toEqual(["Trial ending"]);
  });

  it("keeps spaces typed before the words", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), " tr");
    await waitFor(() => expect(listed()).toEqual(["Trial ending"]));
    expect((search() as HTMLInputElement).value).toBe(" tr");
  });

  it("keeps one history entry for a search emptied and typed again", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "trial");
    await user.clear(search());
    await waitFor(() => expect(view.location()).toBe("/workflows"));
    await user.type(search(), "welcome");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=welcome"));
    // Back twice reaches the first entry; Forward then returns to the one search entry.
    await view.back();
    await view.back();
    await view.go(1);
    await waitFor(() => expect(view.location()).toBe("/workflows?search=welcome"));
  });

  it("starts a new history entry for a search typed after Back", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: project() });
    await loaded();
    await user.type(search(), "trial");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=trial"));
    await view.back();
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe(""));
    await user.type(search(), "welcome");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=welcome"));
    await view.back();
    await waitFor(() => expect(view.location()).toBe("/workflows"));
  });

  it("gives a search refined from a link its own history entry", async () => {
    const user = userEvent.setup();
    const view = renderAt(`${PAGE}?search=trial`, {
      workspaces: withProject(),
      project: project(),
    });
    await loaded();
    await user.type(search(), " ending");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows?search=trial+ending"));
    await view.back();
    await waitFor(() => expect(view.location()).toBe("/workflows?search=trial"));
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe("trial"));
  });

  it("says among only the 100 most recently updated when the list is cut there", async () => {
    const many = Array.from({ length: 100 }, (_, n) => ({
      ...TRIAL,
      id: `wf_${n}`,
      name: `Workflow ${n}`,
    }));
    renderAt(`${PAGE}?search=Workflow%209`, { workspaces: withProject(), project: project(many) });
    expect(
      await screen.findByText("Showing 19 of the 100 most recently updated workflows."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Showing the 100 most recently updated workflows.")).toBeNull();
  });

  // DESIGN.md, States: an empty filtered list ends in one action, a link to every workflow.
  it("says when no workflow has the words, with one link to all of them", async () => {
    renderAt(`${PAGE}?search=zzz`, { workspaces: withProject(), project: project() });
    await screen.findByText("No workflows match this search");
    expect(
      emptyStateAction("No workflows match this search", { link: "Show all workflows" }),
    ).toHaveAttribute("href", "/workflows");
    expect(screen.getByText("No workflows match this search").closest(".state")).toHaveTextContent(
      "None of the workflows has “zzz” in its name or ID.",
    );
    // The field stays, so the reader can change the words.
    expect(search()).toHaveValue("zzz");
  });

  it("names the status too when the search and the filter together match none", async () => {
    renderAt(`${PAGE}?status=active&search=trial`, {
      workspaces: withProject(),
      project: project(),
    });
    await screen.findByText("No workflows match this search and filter");
    expect(
      screen.getByText("No workflows match this search and filter").closest(".state"),
    ).toHaveTextContent("None of the Live workflows has “trial” in its name or ID.");
  });

  it("says among only the 100 most recently updated when it matches none of them", async () => {
    const many = Array.from({ length: 100 }, (_, n) => ({ ...TRIAL, id: `wf_${n}` }));
    renderAt(`${PAGE}?search=zzz`, { workspaces: withProject(), project: project(many) });
    await screen.findByText("No workflows match this search");
    expect(screen.getByText("No workflows match this search").closest(".state")).toHaveTextContent(
      "None of the 100 most recently updated workflows has “zzz” in its name or ID.",
    );
  });

  it("has no search while the project has no workflow", async () => {
    renderAt(`${PAGE}?search=trial`, { workspaces: withProject(), project: project([]) });
    await screen.findByText("No workflows yet");
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("lists only the workflows that have every word, in the name or the ID", async () => {
    renderAt(`${PAGE}?search=series%20%20wf_welcome`, {
      workspaces: withProject(),
      project: project(),
    });
    await loaded();
    expect(listed()).toEqual(["Welcome series"]);
  });

  it("moves the focus to the search when Show all workflows takes the filters off", async () => {
    const user = userEvent.setup();
    renderAt(`${PAGE}?search=zzz`, { workspaces: withProject(), project: project() });
    await screen.findByText("No workflows match this search");
    await user.click(screen.getByRole("link", { name: "Show all workflows" }));
    await waitFor(() => expect(listed()).toHaveLength(3));
    expect(search()).toHaveFocus();
    await waitFor(() => expect((search() as HTMLInputElement).value).toBe(""));
  });
});
