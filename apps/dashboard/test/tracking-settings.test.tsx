// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { ProjectClient, TrackingSettings } from "../src/project/project-client";
import { STILL_SIGNED_IN } from "../src/workspaces/reread";
import { WorkspacesError } from "../src/workspaces/fake-workspaces-client";
import { deferred, renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const PAGE = "/settings/tracking";
const PROJECT = { id: "prj_1", createdAt: 0 };
const ON: TrackingSettings = { opens: true, clicks: true };

/** The workspace actions where TEST_WORKSPACE, with the user's `role`, has PROJECT. */
function workspaceWithProject(role: "admin" | "member" = "admin") {
  return stubWorkspaces({
    listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
    listProjects: () => Promise.resolve([PROJECT]),
  });
}

/** The fake project actions, with PROJECT's tracking `tracking` and `overrides` in place. */
function project(overrides: Partial<ProjectClient> = {}, tracking?: TrackingSettings) {
  return {
    ...createFakeProjectClient(
      tracking === undefined ? {} : { tracking: { [PROJECT.id]: tracking } },
    ),
    ...overrides,
  };
}

async function switches() {
  return {
    opens: await screen.findByRole("switch", { name: "Track opens" }),
    clicks: screen.getByRole("switch", { name: "Track clicks" }),
  };
}

describe("the Tracking page", () => {
  it("is in Settings, and shows that opens and clicks are on by default", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject() });
    expect(await screen.findByRole("heading", { level: 1, name: "Tracking" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Tracking" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const { opens, clicks } = await switches();
    expect(opens).toBeChecked();
    expect(clicks).toBeChecked();
    expect(opens).toBeEnabled();
  });

  it("says how opens and clicks are recorded, and that Apple Mail readers' opens count as a machine's", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject() });
    await switches();
    const section = screen.getByRole("region", { name: "Opens and clicks" });
    expect(section).toHaveTextContent("Both are on by default, and an admin can turn either off.");
    expect(section).not.toHaveTextContent(/not recorded yet|once they are/i);
    expect(screen.getByRole("switch", { name: "Track opens" })).toHaveAccessibleDescription(
      /^Where this installation has a tracking host, an invisible image at the end of the HTML part records when the email is opened\. Opens are estimates: .*Apple Mail.* count as a machine's/,
    );
    expect(screen.getByRole("switch", { name: "Track clicks" })).toHaveAccessibleDescription(
      /^Where this installation has a tracking host, .* it records the click, then sends the reader on to the link\. Without one, no link is changed and no click is recorded\./,
    );
  });

  it("states that the user is the controller and obtains consent, and how to honour its absence", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject() });
    await switches();
    const consent = screen.getByRole("region", { name: "Consent" });
    expect(consent).toHaveTextContent(/You are the controller of your recipients' data/);
    expect(consent).toHaveTextContent(/obtaining it is yours/);
    expect(within(consent).getByText("trackingOptOut")).toBeInTheDocument();
  });

  it("names what else turns tracking off for a message", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject() });
    await switches();
    const others = screen.getByRole("region", { name: "What else turns it off" });
    expect(others).toHaveTextContent(/Text-only email is never tracked/);
    expect(others).toHaveTextContent(/send step/);
    expect(others).toHaveTextContent(/A workflow can turn either off for its own messages/);
    expect(others).toHaveTextContent(/trackingOptOut/);
  });

  it("shows the project's settings as read", async () => {
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({}, { opens: false, clicks: true }),
    });
    const { opens, clicks } = await switches();
    expect(opens).not.toBeChecked();
    expect(clicks).toBeChecked();
  });

  it("turns opens off for an admin, keeping clicks, and says so", async () => {
    const user = userEvent.setup();
    const fake = project();
    const setTracking = vi.spyOn(fake, "setTracking");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const { opens, clicks } = await switches();
    await user.click(opens);
    expect(setTracking).toHaveBeenCalledWith(PROJECT.id, { opens: false, clicks: true });
    expect(await screen.findByRole("status")).toHaveTextContent("Open tracking is off.");
    expect(opens).not.toBeChecked();
    expect(clicks).toBeChecked();
    await user.click(opens);
    expect(setTracking).toHaveBeenLastCalledWith(PROJECT.id, ON);
    expect(await screen.findByRole("status")).toHaveTextContent(/Open tracking is on\./);
    expect(screen.getByRole("region", { name: "What else turns it off" })).toHaveTextContent(
      "A change applies to messages sent from then on, including those already queued.",
    );
  });

  it("sends a second change with the first one kept", async () => {
    const user = userEvent.setup();
    const fake = project();
    const setTracking = vi.spyOn(fake, "setTracking");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const { opens, clicks } = await switches();
    await user.click(opens);
    await waitFor(() => expect(clicks).toBeEnabled());
    await user.click(clicks);
    expect(setTracking).toHaveBeenLastCalledWith(PROJECT.id, { opens: false, clicks: false });
    await waitFor(() => expect(clicks).not.toBeChecked());
    expect(opens).not.toBeChecked();
    // Nothing else changed, so the status line says only what this change did.
    expect(screen.getByRole("status").textContent).toBe("Click tracking is off.");
  });

  it("keeps a change made since the page was read", async () => {
    const user = userEvent.setup();
    const fake = project();
    const setTracking = vi.spyOn(fake, "setTracking");
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: fake });
    const { opens, clicks } = await switches();
    // Another admin turns clicks off after this page read the settings.
    await fake.setTracking(PROJECT.id, { opens: true, clicks: false });
    setTracking.mockClear();
    await user.click(opens);
    expect(setTracking).toHaveBeenCalledWith(PROJECT.id, { opens: false, clicks: false });
    await waitFor(() => expect(opens).not.toBeChecked());
    expect(clicks).not.toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Open tracking is off. Click tracking is off: it was changed since this page read it.",
    );
  });

  it("holds both switches while a change is being saved", async () => {
    const user = userEvent.setup();
    const answer = deferred<TrackingSettings>();
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({ setTracking: () => answer.promise }),
    });
    const { opens, clicks } = await switches();
    await user.click(clicks);
    expect(opens).toBeDisabled();
    expect(clicks).toBeDisabled();
    answer.resolve({ opens: true, clicks: false });
    await waitFor(() => expect(clicks).toBeEnabled());
    expect(clicks).not.toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent(/Click tracking is off\./);
  });

  it("shows a member the settings without letting them change them", async () => {
    renderAt(PAGE, { workspaces: workspaceWithProject("member") });
    const { opens, clicks } = await switches();
    expect(opens).toBeDisabled();
    expect(clicks).toBeDisabled();
    expect(opens).toBeChecked();
    expect(opens).toHaveAccessibleDescription(/Only admins can change tracking/);
  });

  it("says a change may not have been saved, and shows what the server has", async () => {
    const user = userEvent.setup();
    const fake = project();
    // The server made the change, but its answer was lost.
    const lost = async (projectId: string, tracking: TrackingSettings) => {
      await fake.setTracking(projectId, tracking);
      throw new Error("network");
    };
    renderAt(PAGE, { workspaces: workspaceWithProject(), project: { ...fake, setTracking: lost } });
    const { opens } = await switches();
    await user.click(opens);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /The change may not have been saved/,
    );
    await waitFor(() => expect(opens).not.toBeChecked());
    expect(opens).toBeEnabled();
  });

  it("holds the switches while it reads the settings again, so a later change cannot be undone by that read", async () => {
    const user = userEvent.setup();
    const again = deferred<TrackingSettings>();
    let reads = 0;
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({
        // The page reads on load and before the change; the third read is the one after it fails.
        getTracking: () => (++reads < 3 ? Promise.resolve(ON) : again.promise),
        setTracking: () => Promise.reject(new Error("network")),
      }),
    });
    const { opens, clicks } = await switches();
    await user.click(opens);
    await screen.findByRole("alert");
    expect(opens).toBeDisabled();
    expect(clicks).toBeDisabled();
    again.resolve({ opens: false, clicks: true });
    await waitFor(() => expect(clicks).toBeEnabled());
    expect(opens).not.toBeChecked();
  });

  it("says so when the settings cannot be read again after a failed change", async () => {
    const user = userEvent.setup();
    let reads = 0;
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({
        getTracking: () =>
          ++reads === 3 ? Promise.reject(new Error("network")) : Promise.resolve(ON),
        setTracking: () => Promise.reject(new Error("network")),
      }),
    });
    const { opens } = await switches();
    await user.click(opens);
    const stale = await screen.findByText(/Could not read the settings again/);
    expect(stale.closest("[role=alert]")).toHaveTextContent(/may not show what the server has/);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/Could not read the settings again/)).toBeNull());
    expect(opens).toBeChecked();
  });

  it("explains a refused change to someone who is no longer an admin", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({ setTracking: () => Promise.reject(new ProjectError("forbidden")) }),
    });
    await user.click((await switches()).opens);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Nothing was changed: only admins can change tracking/,
    );
  });

  it("explains a change refused as not found, and reads the workspaces again", async () => {
    const user = userEvent.setup();
    const listWorkspaces = vi.fn(() => Promise.resolve([TEST_WORKSPACE]));
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: project({ setTracking: () => Promise.reject(new ProjectError("not_found")) }),
    });
    await user.click((await switches()).opens);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing was changed: you may no longer be in this workspace.",
    );
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
  });

  it("checks the session when a change is refused as unauthorized, and says it is still valid", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({ setTracking: () => Promise.reject(new ProjectError("unauthorized")) }),
    });
    await user.click((await switches()).opens);
    // The test session is still valid, so the session check replaces SESSION_ENDED.
    expect(await screen.findByRole("alert")).toHaveTextContent(STILL_SIGNED_IN);
  });

  it("offers a retry when the settings cannot be read", async () => {
    const user = userEvent.setup();
    let fail = true;
    renderAt(PAGE, {
      workspaces: workspaceWithProject(),
      project: project({
        getTracking: () => (fail ? Promise.reject(new Error("network")) : Promise.resolve(ON)),
      }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not reach the server/);
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect((await switches()).opens).toBeChecked();
  });

  it("says where the project is created when the workspace has none", async () => {
    renderAt(PAGE);
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("reads the workspaces again when the read is refused as not found", async () => {
    const listWorkspaces = vi.fn(() => Promise.resolve([TEST_WORKSPACE]));
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: project({ getTracking: () => Promise.reject(new WorkspacesError("not_found")) }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer be in this workspace/);
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
  });
});
