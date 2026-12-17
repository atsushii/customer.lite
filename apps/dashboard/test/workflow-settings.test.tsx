// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeProjectClient,
  ProjectError,
  type FakeWorkflow,
} from "../src/project/fake-project-client";
import type { ProjectClient, TrackingSettings, Workflow } from "../src/project/project-client";
import { SESSION_ENDED, STILL_SIGNED_IN } from "../src/workspaces/reread";
import { deferred, renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";
import { PROJECT, T0, WELCOME } from "./workflow-fixtures";

// The Settings section of a workflow's page: its tracking, which is not versioned and applies at
// once (ADR 0046, amendment of 2026-11-23).

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const OFF: TrackingSettings = { opens: false, clicks: false };

/** A draft whose one version sends nothing, so it goes live with no preview. */
const QUIET: FakeWorkflow = {
  id: "wf_quiet",
  name: "Quiet",
  status: "draft",
  liveVersion: null,
  versions: [
    {
      createdAt: T0,
      definition: {
        trigger: { type: "event", event: "tick" },
        steps: [{ id: "wait", type: "delay", seconds: 60 }],
      },
    },
  ],
};

function project(
  options: { workflow?: Partial<FakeWorkflow>; projectTracking?: TrackingSettings } = {},
  overrides: Partial<ProjectClient> = {},
): ProjectClient {
  return {
    ...createFakeProjectClient({
      workflows: { [PROJECT.id]: [{ ...WELCOME, ...options.workflow }] },
      ...(options.projectTracking === undefined
        ? {}
        : { tracking: { [PROJECT.id]: options.projectTracking } }),
    }),
    ...overrides,
  };
}

/** Opens the workflow's page, on its Settings tab unless `search` names another. */
function open(
  client: ProjectClient,
  role: "admin" | "member" = "admin",
  workflowId = WELCOME.id,
  search = "?tab=settings",
) {
  return renderAt(`/workflows/${workflowId}${search}`, {
    workspaces: stubWorkspaces({
      listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
      listProjects: () => Promise.resolve([PROJECT]),
    }),
    project: client,
  });
}

async function settings() {
  return screen.findByRole("region", { name: "Settings" });
}

async function switches() {
  const section = await settings();
  return {
    section,
    opens: within(section).getByRole("switch", { name: "Track opens" }),
    clicks: within(section).getByRole("switch", { name: "Track clicks" }),
  };
}

describe("a workflow's Settings section", () => {
  it("is a region with the id the page links to, and says it is not versioned and applies at once", async () => {
    open(project());
    const section = await settings();
    expect(section).toHaveAttribute("id", "settings");
    expect(section).toHaveTextContent(/applies at once/);
    expect(section).toHaveTextContent(/no new version/);
    expect(within(section).getByRole("heading", { level: 3, name: "Tracking" })).toBeVisible();
    // What is recorded is said once, on the project's Tracking page it links to, so nothing here
    // goes stale as the tracker is built.
    expect(section).not.toHaveTextContent(/recorded/i);
  });

  it("links to the project's tracking, which it can only turn off", async () => {
    open(project());
    const section = await settings();
    expect(
      within(section).getByRole("link", { name: "Project tracking settings" }),
    ).toHaveAttribute("href", "/settings/tracking");
    expect(section).toHaveTextContent(/can only turn off what its project tracks/);
  });

  it("shows a workflow that follows its project as on, and says what applies", async () => {
    open(project());
    const { opens, clicks } = await switches();
    expect(opens).toBeChecked();
    expect(clicks).toBeChecked();
    await waitFor(() => expect(opens).toHaveAccessibleDescription(/^On: follows the project\./));
  });

  it("says a kind is not tracked when the project turns it off, though the workflow follows the project", async () => {
    open(project({ projectTracking: { opens: false, clicks: true } }));
    const { opens, clicks } = await switches();
    expect(opens).toBeChecked();
    await waitFor(() =>
      expect(opens).toHaveAccessibleDescription(/^Off: the project turns open tracking off\./),
    );
    expect(clicks).toHaveAccessibleDescription(/^On: follows the project\./);
  });

  it("shows a kind this workflow turned off", async () => {
    open(project({ workflow: { tracking: { opens: true, clicks: false } } }));
    const { clicks } = await switches();
    expect(clicks).not.toBeChecked();
    await waitFor(() => expect(clicks).toHaveAccessibleDescription(/^Off for this workflow\./));
  });

  it("turns a kind off for the workflow at once, keeping the other as the server has it", async () => {
    const client = project();
    open(client);
    const { clicks, section } = await switches();
    // Since the page was read, someone turned opens off.
    await client.setWorkflowTracking(PROJECT.id, WELCOME.id, { opens: false, clicks: true });
    await userEvent.click(clicks);
    expect(
      await within(section).findByText(/Click tracking is off for this workflow\./),
    ).toBeVisible();
    expect(
      within(section).getByText(/Open tracking is off for this workflow: it was changed since/),
    ).toBeVisible();
    expect(clicks).not.toBeChecked();
    expect(clicks).toHaveAccessibleDescription(/^Off for this workflow\./);
    expect(within(section).getByRole("switch", { name: "Track opens" })).not.toBeChecked();
    const after = await client.getWorkflow(PROJECT.id, WELCOME.id);
    expect(after.tracking).toEqual(OFF);
    // No version was made.
    expect(after.latestVersion).toBe(WELCOME.versions.length);
  });

  it("says a kind turned back on follows the project, and nothing of the other when it did not move", async () => {
    const client = project({ workflow: { tracking: { opens: false, clicks: true } } });
    open(client);
    const { opens, section } = await switches();
    await userEvent.click(opens);
    const status = await within(section).findByText(
      /Open tracking follows the project for this workflow\./,
    );
    expect(status).toHaveTextContent(/^Open tracking follows the project for this workflow\.$/);
    expect(opens).toBeChecked();
    expect(opens).toHaveAccessibleDescription(/^On: follows the project\./);
  });

  it("holds both switches while a change is saved", async () => {
    const answer = deferred<TrackingSettings>();
    const client = project();
    open({ ...client, setWorkflowTracking: () => answer.promise });
    const { opens, clicks } = await switches();
    await userEvent.click(opens);
    expect(opens).toBeDisabled();
    expect(clicks).toBeDisabled();
    answer.resolve({ opens: false, clicks: true });
    await waitFor(() => expect(clicks).toBeEnabled());
  });

  it("after a change with no answer, says so and shows what the server has", async () => {
    const client = project();
    open({
      ...client,
      // The change is made, but its answer is lost.
      setWorkflowTracking: async (projectId, workflowId, tracking) => {
        await client.setWorkflowTracking(projectId, workflowId, tracking);
        throw new Error("network");
      },
    });
    const { opens, section } = await switches();
    await userEvent.click(opens);
    expect(await within(section).findByRole("alert")).toHaveTextContent(/may not have been saved/);
    await waitFor(() => expect(opens).not.toBeChecked());
    expect(opens).toBeEnabled();
  });

  it("after a change the server failed on, says it may not have been saved and reads it again", async () => {
    const client = project();
    open({
      ...client,
      // The server fails after the change is made (ADR 0050).
      setWorkflowTracking: async (projectId, workflowId, tracking) => {
        await client.setWorkflowTracking(projectId, workflowId, tracking);
        throw new ProjectError("internal_error");
      },
    });
    const { opens, section } = await switches();
    await userEvent.click(opens);
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "The change may not have been saved.",
    );
    await waitFor(() => expect(opens).not.toBeChecked());
    expect(opens).toBeEnabled();
  });

  it("explains a refused change in place", async () => {
    const client = project();
    open({ ...client, setWorkflowTracking: () => Promise.reject(new ProjectError("forbidden")) });
    const { opens, section } = await switches();
    await userEvent.click(opens);
    expect(await within(section).findByRole("alert")).toHaveTextContent(/only admins/i);
    await waitFor(() => expect(opens).toBeEnabled());
    expect(opens).toBeChecked();
  });

  // No action deletes a workflow, so a workflow just read that is not found means access changed.
  it("says nothing was changed and access may have changed when the workflow is not found", async () => {
    const client = project();
    open({ ...client, setWorkflowTracking: () => Promise.reject(new ProjectError("not_found")) });
    const { opens, section } = await switches();
    await userEvent.click(opens);
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "Nothing was changed: you may no longer be in this workspace.",
    );
  });

  it("does not read again after a refusal that changed nothing", async () => {
    const client = project();
    let reads = 0;
    open({
      ...client,
      getWorkflow: (projectId, workflowId) => {
        reads += 1;
        return client.getWorkflow(projectId, workflowId);
      },
      setWorkflowTracking: () => Promise.reject(new ProjectError("validation_error")),
    });
    const { opens, section } = await switches();
    const before = reads;
    await userEvent.click(opens);
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "Nothing was changed: the server refused the change. Try again later.",
    );
    await waitFor(() => expect(opens).toBeEnabled());
    // Only the read before the change.
    expect(reads).toBe(before + 1);
    expect(within(section).getAllByRole("alert")).toHaveLength(1);
  });

  it("says the session ended when a change is unauthorized, with no second alert", async () => {
    const client = project();
    open({
      ...client,
      setWorkflowTracking: () => Promise.reject(new ProjectError("unauthorized")),
    });
    const { opens, section } = await switches();
    await userEvent.click(opens);
    const alert = await within(section).findByRole("alert");
    // The session is checked again in the background, which may find the user still signed in.
    expect([SESSION_ENDED, STILL_SIGNED_IN]).toContain(alert.textContent);
    await waitFor(() => expect(opens).toBeEnabled());
    expect(within(section).getAllByRole("alert")).toHaveLength(1);
  });

  it("changes nothing when the workflow cannot be read before the change", async () => {
    const client = project();
    let failReads = false;
    const setWorkflowTracking = vi.fn(client.setWorkflowTracking);
    open({
      ...client,
      getWorkflow: (projectId, workflowId) =>
        failReads
          ? Promise.reject(new Error("network"))
          : client.getWorkflow(projectId, workflowId),
      setWorkflowTracking,
    });
    const { opens, section } = await switches();
    failReads = true;
    await userEvent.click(opens);
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      /^Nothing was changed: the workflow's tracking could not be read first\./,
    );
    expect(setWorkflowTracking).not.toHaveBeenCalled();
    await waitFor(() => expect(opens).toBeEnabled());
    expect(opens).toBeChecked();
  });

  it("holds the switches while it reads the workflow again, and offers Try again when that read fails", async () => {
    const client = project();
    // Reads fail once the change has been sent, and the read after Try again waits.
    let phase: "before" | "after change" | "after try again" = "before";
    const again = deferred<Workflow>();
    open({
      ...client,
      getWorkflow: (projectId, workflowId) => {
        if (phase === "after change") return Promise.reject(new Error("network"));
        if (phase === "after try again") return again.promise;
        return client.getWorkflow(projectId, workflowId);
      },
      setWorkflowTracking: () => {
        phase = "after change";
        return Promise.reject(new Error("network"));
      },
    });
    const { opens, clicks, section } = await switches();
    await userEvent.click(opens);
    const failed = await within(section).findByText(/Could not read the workflow's tracking again/);
    // The change's alert claims nothing about the switches, which may not show the server's.
    expect(within(section).getByText("The change may not have been saved.")).toBeVisible();
    await waitFor(() => expect(opens).toBeEnabled());
    phase = "after try again";
    await userEvent.click(
      within(failed.closest("[role=alert]") as HTMLElement).getByRole("button", {
        name: "Try again",
      }),
    );
    expect(opens).toBeDisabled();
    expect(clicks).toBeDisabled();
    // Try again goes with its alert, so a second click cannot start a second read.
    expect(within(section).queryByRole("button", { name: "Try again" })).toBeNull();
    again.resolve(await client.getWorkflow(PROJECT.id, WELCOME.id));
    await waitFor(() => expect(opens).toBeEnabled());
    expect(within(section).queryByText(/Could not read the workflow's tracking again/)).toBeNull();
  });

  it("keeps a change when the page reads the workflow again with an answer from before it", async () => {
    const client = createFakeProjectClient({ workflows: { [PROJECT.id]: [QUIET] } });
    // The page's read after the version goes live is answered with the workflow as it was
    // before the change, as a read served before the change but answered after it would be.
    let stallNext = false;
    const stale = deferred<Workflow>();
    open(
      {
        ...client,
        activateWorkflow: async (...args) => {
          const answer = await client.activateWorkflow(...args);
          stallNext = true;
          return answer;
        },
        getWorkflow: (projectId, workflowId) => {
          if (stallNext) {
            stallNext = false;
            return stale.promise;
          }
          return client.getWorkflow(projectId, workflowId);
        },
      },
      "admin",
      QUIET.id,
      "",
    );
    const user = userEvent.setup();
    // The page keeps the section mounted while it reads the workflow again (useProjectRead keeps
    // the data on screen), so the section sees the page's answer arrive.
    const live = await screen.findByRole("region", { name: "Go live" });
    await user.click(within(live).getByRole("button", { name: "Make v1 live…" }));
    await user.click(screen.getByRole("button", { name: "Make v1 live now" }));
    await waitFor(() => expect(stallNext).toBe(false));
    const before = await client.getWorkflow(PROJECT.id, QUIET.id);
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const { opens, clicks, section } = await switches();
    await user.click(clicks);
    await within(section).findByText(/Click tracking is off for this workflow\./);
    // Then someone else turns opens off, which neither answer the page holds shows.
    await client.setWorkflowTracking(PROJECT.id, QUIET.id, { opens: false, clicks: false });
    stale.resolve(before);
    // The page's answer arrives: the summary, above the tabs, says v1 is live.
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Summary" })).toHaveTextContent("v1 · Live"),
    );
    // The section reads the tracking again, after the change, rather than trust either answer.
    await waitFor(() => expect(opens).not.toBeChecked());
    expect(clicks).not.toBeChecked();
    expect(opens).toBeEnabled();
  });

  it("still works when the project's settings cannot be read, and says what is not shown", async () => {
    const client = project();
    let fail = true;
    const getTracking = vi.fn((projectId: string) =>
      fail ? Promise.reject(new Error("network")) : client.getTracking(projectId),
    );
    open({ ...client, getTracking });
    const { opens, section } = await switches();
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent(/Could not read the project's tracking settings/);
    expect(opens).toBeEnabled();
    expect(opens).toHaveAccessibleDescription(/^Follows the project\./);
    fail = false;
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(opens).toHaveAccessibleDescription(/^On: follows the project\./));
  });

  it("shows a member the switches disabled, and that only admins can change tracking", async () => {
    open(project(), "member");
    const { opens, clicks, section } = await switches();
    expect(opens).toBeDisabled();
    expect(clicks).toBeDisabled();
    expect(section).toHaveTextContent("Only admins can change tracking.");
    expect(opens).toHaveAccessibleDescription(/Only admins can change tracking\./);
  });
});
