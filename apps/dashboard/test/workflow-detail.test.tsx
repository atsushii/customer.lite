// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeProjectClient,
  ProjectError,
  type FakeWorkflow,
} from "../src/project/fake-project-client";
import { pendingApprovalPath, workflowVersionPath } from "../src/pages/workflows/paths";
import type { ProjectClient, Workflow } from "../src/project/project-client";
import { deferred, renderAt, stubWorkspaces } from "./render";
import { PENDING, PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function project(workflows: FakeWorkflow[] = [WELCOME, TRIAL]): ProjectClient {
  return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
}

function open(
  workflowId: string,
  options: {
    project?: ProjectClient;
    settings?: { sendApprovalRequired: boolean };
    /** The tab the page opens on; Overview when none. */
    tab?: "steps" | "metrics" | "versions";
  } = {},
) {
  return renderAt(
    `/workflows/${workflowId}${options.tab === undefined ? "" : `?tab=${options.tab}${options.tab === "steps" ? `&version=${workflowId === "wf_welcome" ? 3 : 1}` : ""}`}`,
    {
      workspaces: withProject(),
      project: options.project ?? project(),
      ...(options.settings === undefined ? {} : { settings: options.settings }),
    },
  );
}

/** The place of the go-live panel: the pending approval, or Make a version live. */
function goLive() {
  return screen.findByRole("region", { name: "Go live" });
}

/** Selects the page's tab named `name`. */
function openTab(user: ReturnType<typeof userEvent.setup>, name: string) {
  return user.click(screen.getByRole("tab", { name }));
}

/** The subjects of the send steps in the flow on screen. */
function flowSubjects(): string[] {
  const flow = screen.getByRole("list", { name: /Steps of version/ });
  return within(flow)
    .getAllByText(/^Welcome v\d$/)
    .map((element) => element.textContent ?? "");
}

describe("Workflow detail", () => {
  it("titles the page with the tinted name and shows the ID in mono under it", async () => {
    open("wf_welcome");
    const heading = await screen.findByRole("heading", { level: 1, name: "Welcome series" });
    expect(heading.querySelector("[data-author-text='tinted']")).toHaveTextContent(
      "Welcome series",
    );
    expect(screen.getByText("wf_welcome")).toHaveAttribute("data-author-id");
    expect(screen.queryByText(/text is the author/i)).toBeNull();
    await waitFor(() => expect(document.title).toBe("Welcome series · Customer.lite"));
  });

  it("escapes a name written as HTML", async () => {
    const name = "<b>bold</b><script>alert(1)</script>";
    open("wf_welcome", { project: project([{ ...WELCOME, name }]) });
    const heading = await screen.findByRole("heading", { level: 1, name });
    expect(heading.querySelector("b, script")).toBeNull();
  });

  it("summarises the status and the live and latest versions", async () => {
    open("wf_welcome");
    const summary = await screen.findByRole("list", { name: "Summary" });
    expect(within(summary).getByText("Live")).toBeInTheDocument();
    expect(summary).toHaveTextContent("v2 · Live");
    expect(summary).toHaveTextContent("v3 · Latest");
    // Beside the latest version: that it is not the live one, and that it sends email.
    const latest = within(summary).getByText("Latest version").closest("li")!;
    expect(within(latest).getByText("not live · sends email")).toHaveClass("muted");
    expect(within(summary).queryByText("Latest sends email")).toBeNull();
    // The trigger event is on Overview, in short.
    const inShort = await screen.findByRole("region", { name: "In short" });
    expect(within(inShort).getByText("signup.completed")).toHaveAttribute("data-author-text");
  });

  it("does not say the latest version is not live when it is the live one", async () => {
    open("wf_welcome", { project: project([{ ...WELCOME, liveVersion: 3 }]) });
    const summary = await screen.findByRole("list", { name: "Summary" });
    const latest = within(summary).getByText("Latest version").closest("li")!;
    expect(within(latest).getByText("sends email")).toHaveClass("muted");
    expect(latest).not.toHaveTextContent("not live");
  });

  it("says beside the latest version that it sends no email", async () => {
    const steps = [{ id: "wait", type: "delay" as const, seconds: 60 }];
    const quiet = {
      ...TRIAL,
      versions: [
        { createdAt: 0, definition: { trigger: { type: "event" as const, event: "tick" }, steps } },
      ],
    };
    open("wf_trial", { project: project([quiet]) });
    const summary = await screen.findByRole("list", { name: "Summary" });
    expect(within(summary).getByText("not live · sends no email")).toHaveClass("muted");
  });

  it("says when no version is live", async () => {
    open("wf_trial", { tab: "steps" });
    const summary = await screen.findByRole("list", { name: "Summary" });
    expect(summary).toHaveTextContent("Not activated");
    expect(await screen.findByText(/No version is live/)).toBeInTheDocument();
  });

  it("shows the latest saved version with a note that it is not live", async () => {
    open("wf_welcome", { tab: "steps" });
    expect(await screen.findByRole("heading", { name: "Version 3 (latest)" })).toBeInTheDocument();
    expect(flowSubjects()).toEqual(["Welcome v3"]);
    expect(screen.getByText(/It is not live: new runs start on v2/)).toBeInTheDocument();
  });

  it("shows the live version on request, read from the API", async () => {
    const user = userEvent.setup();
    const client = project();
    const getWorkflowVersion = vi.spyOn(client, "getWorkflowVersion");
    open("wf_welcome", { project: client, tab: "steps" });
    await user.click(await screen.findByRole("button", { name: "Show the live version (v2)" }));
    const heading = await screen.findByRole("heading", { name: "Version 2 (live)" });
    expect(heading).toHaveFocus();
    expect(getWorkflowVersion).toHaveBeenCalledWith(PROJECT.id, "wf_welcome", 2);
    expect(flowSubjects()).toEqual(["Welcome v2"]);
    await user.click(screen.getByRole("button", { name: "Show the latest version (v3)" }));
    expect(await screen.findByRole("heading", { name: "Version 3 (latest)" })).toBeInTheDocument();
    expect(flowSubjects()).toEqual(["Welcome v3"]);
  });

  it("lists every version with Live and Latest marks, and shows the one chosen on Workflow", async () => {
    const user = userEvent.setup();
    const page = open("wf_welcome", { tab: "versions" });
    const table = await screen.findByRole("table", { name: "Versions of Welcome series" });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(4));
    const [v3, v2, v1] = within(table).getAllByRole("row").slice(1);
    // On a narrow frame each version is a block; a version with no mark shows no empty State.
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    expect(within(v1!).getAllByRole("cell")[3]).toHaveAttribute("data-label", "State");
    expect(
      within(v1!).getAllByRole("cell")[3]!.querySelector(".table-cell-value"),
    ).toBeEmptyDOMElement();
    expect(v3).toHaveTextContent(/^v3.*Yes.*Latest.*Shown$/);
    expect(v3).toHaveAttribute("aria-current", "true");
    expect(v2).toHaveTextContent(/^v2.*Live/);
    expect(v1).not.toHaveTextContent(/Live|Latest/);
    // The marks are plain words, not tags.
    expect(table.querySelector(".tag, .chip, [data-author-text='tinted'], code")).toBeNull();

    await user.click(within(v1!).getByRole("button", { name: "Show version 1 on Workflow" }));
    expect(await screen.findByRole("heading", { name: "Version 1" })).toHaveFocus();
    expect(page.location()).toBe("/workflows/wf_welcome?tab=steps");
    expect(flowSubjects()).toEqual(["Welcome v1"]);
    expect(screen.getByText(/an earlier version\. It is not live/)).toBeInTheDocument();
    expect(v1).toHaveAttribute("aria-current", "true");
    expect(v3).not.toHaveAttribute("aria-current");
  });

  it("shows an error with Try again when a version cannot be read", async () => {
    const user = userEvent.setup();
    const client = project();
    let fail = true;
    const read = client.getWorkflowVersion.bind(client);
    client.getWorkflowVersion = (...args) =>
      fail ? Promise.reject(new TypeError("network")) : read(...args);
    open("wf_welcome", { project: client, tab: "versions" });
    await user.click(await screen.findByRole("button", { name: "Show version 1 on Workflow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load version 1");
    // The rest of the page stays.
    expect(screen.getByRole("list", { name: "Summary" })).toBeInTheDocument();
    await openTab(user, "Versions");
    expect(screen.getByRole("table", { name: "Versions of Welcome series" })).toBeInTheDocument();
    await openTab(user, "Workflow");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "Version 1" });
    expect(flowSubjects()).toEqual(["Welcome v1"]);
  });

  it("reads a version again when it is shown again after its read failed", async () => {
    const user = userEvent.setup();
    const client = project();
    const read = client.getWorkflowVersion.bind(client);
    let failed = false;
    const getWorkflowVersion = vi
      .spyOn(client, "getWorkflowVersion")
      .mockImplementation((projectId, workflowId, version) => {
        if (version !== 1 || failed) return read(projectId, workflowId, version);
        failed = true;
        return Promise.reject(new TypeError("network"));
      });
    open("wf_welcome", { project: client, tab: "versions" });
    await user.click(await screen.findByRole("button", { name: "Show version 1 on Workflow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load version 1");
    await openTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 3 on Workflow" }));
    await openTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 1 on Workflow" }));
    await screen.findByRole("list", { name: "Steps of version 1" });
    expect(flowSubjects()).toEqual(["Welcome v1"]);
    expect(getWorkflowVersion.mock.calls.filter(([, , version]) => version === 1)).toHaveLength(2);
  });

  it("shows a pending approval as the page's amber go-live panel, with no way to approve", async () => {
    open("wf_welcome", {
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
      settings: { sendApprovalRequired: true },
    });
    const panel = await goLive();
    // The list links here.
    expect(panel).toHaveAttribute("id", "pending-approval");
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveTextContent(
      "v3 is awaiting approval",
    );
    expect(panel.querySelector("[data-form]")).toHaveAttribute("data-form", "pending");
    expect(panel).toHaveTextContent(/Requested .+2026.+\. Expires .+2026.+\./);
    expect(panel).toHaveTextContent(/link in the approval email/);
    expect(panel).toHaveTextContent("The dashboard cannot approve.");
    expect(panel).toHaveTextContent("Until then, new runs keep starting on v2.");
    // Asking again is the one thing to do here, and it says what that does.
    expect(panel).toHaveTextContent(
      "Asking again mails new approval links, and the earlier ones stop working.",
    );
    expect(
      within(panel)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Preview what v3 sends…"]);
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
    expect(screen.getByRole("list", { name: "Summary" })).toHaveTextContent("awaiting approval");
    // One panel: the pending approval and Make a version live are not two boxes.
    expect(document.querySelectorAll("[data-form], .panel")).toHaveLength(1);
  });

  it("says what a pending approval holds back once send approval is off, and that making it live cancels it", async () => {
    open("wf_welcome", { project: project([{ ...WELCOME, pendingApproval: PENDING }]) });
    const panel = await goLive();
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveTextContent(
      "v3 is awaiting approval",
    );
    expect(panel).toHaveTextContent(
      "Until it is approved or made live, new runs keep starting on v2.",
    );
    expect(panel).toHaveTextContent(
      "Send approval is off now, so making it live cancels this approval.",
    );
    expect(panel).not.toHaveTextContent("Asking again");
  });

  it("does not say runs start on a live version when there is none, or the workflow is stopped", async () => {
    const draft = open("wf_trial", {
      project: project([{ ...TRIAL, pendingApproval: { requestedAt: 0, expiresAt: 1 } }]),
      settings: { sendApprovalRequired: true },
    });
    expect(await goLive()).toHaveTextContent("Until then, nothing runs.");
    expect(screen.queryByText(/new runs keep starting/)).toBeNull();
    draft.unmount();

    open("wf_welcome", {
      project: project([{ ...WELCOME, status: "stopped", pendingApproval: PENDING }]),
      settings: { sendApprovalRequired: true },
    });
    expect(await goLive()).toHaveTextContent("The workflow is stopped, so no new runs start.");
    expect(screen.queryByText(/new runs keep starting/)).toBeNull();
  });

  it("offers nothing to make live while an approval is pending for a version that is already live", async () => {
    open("wf_welcome", {
      project: project([
        { ...WELCOME, liveVersion: 3, status: "stopped", pendingApproval: PENDING },
      ]),
    });
    const panel = await goLive();
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveTextContent(
      "v3 is awaiting approval",
    );
    expect(within(panel).queryByRole("button")).toBeNull();
    expect(panel).not.toHaveTextContent("Asking again");
  });

  it("says what runs while the latest version is not live: nothing yet, or nothing while stopped", async () => {
    const draft = open("wf_trial");
    expect(await goLive()).toHaveTextContent("v1 is not live" + "Nothing runs yet.");
    draft.unmount();

    open("wf_welcome", { project: project([{ ...WELCOME, status: "stopped" }]) });
    const panel = await goLive();
    expect(panel).toHaveTextContent("v2 is the live version, but the workflow is stopped.");
    expect(panel).not.toHaveTextContent(/new runs start/i);
  });

  it("shows a neutral panel, not an amber one, while the latest version is not live and nothing is pending", async () => {
    open("wf_welcome", { settings: { sendApprovalRequired: true } });
    const panel = await goLive();
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveTextContent("v3 is not live");
    expect(panel.querySelector("[data-form]")).toHaveAttribute("data-form", "not-live");
    expect(panel).toHaveTextContent("New runs start on v2.");
    expect(panel).not.toHaveAttribute("id", "pending-approval");
    expect(within(panel).getByRole("button", { name: "Preview what v3 sends…" })).toBeEnabled();
    expect(screen.queryByText(/No version is waiting for approval/)).toBeNull();
    expect(screen.queryByText(/awaiting approval/)).toBeNull();
  });

  it("shows no panel while the latest version is live, and says none is pending only when the workspace requires approval", async () => {
    const live = project([{ ...WELCOME, liveVersion: 3 }]);
    const off = open("wf_welcome", { project: live });
    await screen.findByRole("list", { name: "Summary" });
    expect(screen.queryByRole("region", { name: "Go live" })).toBeNull();
    expect(screen.queryByText(/No version is waiting for approval/)).toBeNull();
    off.unmount();

    open("wf_welcome", { project: live, settings: { sendApprovalRequired: true } });
    const place = await goLive();
    expect(place).toHaveTextContent(/^No version is waiting for approval\.$/);
    expect(place.querySelector("[data-form]")).toBeNull();
    expect(within(place).queryByRole("button")).toBeNull();
  });

  it("puts the pending approval before Make a version live, in the one panel", async () => {
    // Pending wins over "not live": the panel is the amber one, and holds the entry to the preview.
    open("wf_welcome", {
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
      settings: { sendApprovalRequired: true },
    });
    const panel = await goLive();
    expect(panel.querySelectorAll("[data-form]")).toHaveLength(1);
    expect(within(panel).queryByText("v3 is not live")).toBeNull();
    expect(screen.queryByText(/No version is waiting for approval/)).toBeNull();
  });

  it("marks the version awaiting approval in the history with the amber tag", async () => {
    open("wf_welcome", {
      project: project([{ ...WELCOME, pendingApproval: PENDING }]),
      tab: "versions",
    });
    const table = await screen.findByRole("table", { name: "Versions of Welcome series" });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(4));
    const [v3, v2] = within(table).getAllByRole("row").slice(1);
    expect(within(v3!).getByText("awaiting approval")).toHaveClass("waiting");
    expect(within(v2!).queryByText("awaiting approval")).toBeNull();
  });

  it("opens a step of the flow in its panel", async () => {
    const user = userEvent.setup();
    open("wf_welcome", { tab: "steps" });
    await user.click(await screen.findByRole("button", { name: "Step 2. Send email. Welcome v3" }));
    const panel = screen.getByRole("region", { name: "Step 2: Send email" });
    expect(within(panel).getByText("Hi.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Step 2: Send email" })).toHaveFocus();
    // Another version starts with no step selected: its steps may not be the same ones.
    await user.click(screen.getByRole("button", { name: "Show the live version (v2)" }));
    await screen.findByRole("list", { name: "Steps of version 2" });
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
    expect(
      screen.getByRole("group", { name: "Summary of these steps" }).parentElement,
    ).not.toHaveAttribute("data-open");
  });

  // A message links to the version its run pinned and the step that made it.
  it("shows the version a link names, with the step it names open in its panel", async () => {
    const page = renderAt(`${workflowVersionPath("wf_welcome", 1, "send")}&period=7d`, {
      workspaces: withProject(),
      project: project(),
    });
    expect(await screen.findByRole("heading", { name: "Version 1" })).toBeInTheDocument();
    // The address forgets the version and step, so a reload shows the page as usual; it keeps
    // the rest of the link, and names the tab it opened.
    await waitFor(() => expect(page.location()).toBe("/workflows/wf_welcome?period=7d&tab=steps"));
    const panel = await screen.findByRole("region", { name: "Step 2: Send email" });
    expect(within(panel).getByText("Hi.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Step 2: Send email" })).toHaveFocus();
  });

  it("closes the step a link opened once another version is shown, and on coming back", async () => {
    const user = userEvent.setup();
    renderAt(workflowVersionPath("wf_welcome", 1, "send"), {
      workspaces: withProject(),
      project: project(),
    });
    await screen.findByRole("region", { name: "Step 2: Send email" });
    // v3 has a step "send" too, which the link does not name.
    await openTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 3 on Workflow" }));
    await screen.findByRole("list", { name: "Steps of version 3" });
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
    await openTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 1 on Workflow" }));
    await screen.findByRole("list", { name: "Steps of version 1" });
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("shows the version a link names with no step open when it names none", async () => {
    renderAt(workflowVersionPath("wf_welcome", 2), {
      workspaces: withProject(),
      project: project(),
    });
    expect(await screen.findByRole("heading", { name: "Version 2 (live)" })).toBeInTheDocument();
    await screen.findByRole("list", { name: "Steps of version 2" });
    expect(flowSubjects()).toEqual(["Welcome v2"]);
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("shows the latest version, with no step open, for a version the workflow does not have", async () => {
    renderAt(workflowVersionPath("wf_welcome", 9, "send"), {
      workspaces: withProject(),
      project: project(),
    });
    expect(await screen.findByRole("heading", { name: "Version 3 (latest)" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("reads a version only as a whole number", async () => {
    renderAt("/workflows/wf_welcome?version=0x1&step=send", {
      workspaces: withProject(),
      project: project(),
    });
    expect(await screen.findByRole("heading", { name: "Version 3 (latest)" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("opens no panel when the link names no step, even for a step with no ID", async () => {
    const noId: FakeWorkflow = {
      ...TRIAL,
      versions: [
        {
          createdAt: 0,
          definition: {
            trigger: { type: "event", event: "trial.ending" },
            steps: [{ type: "delay", seconds: 60 }] as unknown as Workflow["definition"]["steps"],
          },
        },
      ],
    };
    renderAt(workflowVersionPath("wf_trial", 1), {
      workspaces: withProject(),
      project: project([noId]),
    });
    await screen.findByRole("list", { name: "Steps of version 1" });
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("keeps the address of a link that names no version, with its fragment, and names its tab", async () => {
    const page = renderAt("/workflows/wf_welcome?period=7d#delivery", {
      workspaces: withProject(),
      project: project(),
    });
    await screen.findByRole("region", { name: "Delivery" });
    await waitFor(() =>
      expect(page.location()).toBe("/workflows/wf_welcome?period=7d&tab=metrics#delivery"),
    );
  });

  it("drops the version and step from the address but keeps its fragment", async () => {
    const page = renderAt(`${workflowVersionPath("wf_welcome", 1, "send")}#delivery`, {
      workspaces: withProject(),
      project: project(),
    });
    await screen.findByRole("heading", { name: "Version 1" });
    // The version opens Steps, which the address names.
    await waitFor(() => expect(page.location()).toBe("/workflows/wf_welcome?tab=steps#delivery"));
  });

  it("opens no panel for a step ID two steps of the version share", async () => {
    const twice: FakeWorkflow = {
      ...TRIAL,
      versions: [
        {
          createdAt: 0,
          definition: {
            trigger: { type: "event", event: "trial.ending" },
            steps: [
              { id: "wait", type: "delay", seconds: 60 },
              { id: "wait", type: "delay", seconds: 120 },
            ],
          },
        },
      ],
    };
    renderAt(workflowVersionPath("wf_trial", 1, "wait"), {
      workspaces: withProject(),
      project: project([twice]),
    });
    await screen.findByRole("list", { name: "Steps of version 1" });
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("opens no panel for a step the version does not have", async () => {
    renderAt(workflowVersionPath("wf_welcome", 1, "gone"), {
      workspaces: withProject(),
      project: project(),
    });
    await screen.findByRole("list", { name: "Steps of version 1" });
    expect(screen.queryByRole("region", { name: /^Step/ })).toBeNull();
  });

  it("says when the workflow created no messages in the period, and invents none", async () => {
    open("wf_welcome", { tab: "metrics" });
    const delivery = await screen.findByRole("region", { name: "Delivery" });
    expect(
      await within(delivery).findByText(/^No messages were created from /),
    ).toBeInTheDocument();
    expect(within(delivery).queryByRole("table")).toBeNull();
  });

  it("has no Pause or Roll back, which do not exist yet", async () => {
    open("wf_welcome");
    await screen.findByRole("list", { name: "Summary" });
    expect(screen.queryByRole("button", { name: /pause|roll back/i })).toBeNull();
  });

  it("says when the project has no such workflow", async () => {
    open("wf_missing");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Workflow not found" }),
    ).toBeInTheDocument();
    expect(screen.getByText("wf_missing")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All workflows" })).toHaveAttribute(
      "href",
      "/workflows",
    );
  });

  it("shows an error with Try again when the workflow cannot be read", async () => {
    const user = userEvent.setup();
    const client = project();
    const first = deferred<Workflow>();
    const getWorkflow = vi.spyOn(client, "getWorkflow").mockReturnValueOnce(first.promise);
    open("wf_welcome", { project: client });
    await waitFor(() => expect(getWorkflow).toHaveBeenCalled());
    expect(screen.getByText("Loading the workflow…")).toBeInTheDocument();
    first.reject(new TypeError("network"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the workflow");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Welcome series" }),
    ).toBeInTheDocument();
  });

  it("says the workspace has no project yet, and reads no workflow", async () => {
    const client = project();
    const getWorkflow = vi.spyOn(client, "getWorkflow");
    renderAt("/workflows/wf_welcome", { workspaces: stubWorkspaces(), project: client });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
    expect(getWorkflow).not.toHaveBeenCalled();
  });

  it("ends on Workflow not found when the project is refused, and reads the workspaces again", async () => {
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
    const client = project();
    vi.spyOn(client, "getWorkflow").mockRejectedValue(new ProjectError("not_found"));
    renderAt("/workflows/wf_welcome", {
      workspaces: stubWorkspaces({
        listWorkspaces,
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: client,
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Workflow not found" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalledTimes(2));
  });

  it("reads the other workflow when the path changes, and never shows the first one meanwhile", async () => {
    const user = userEvent.setup();
    const client = project();
    const second = deferred<Workflow>();
    const read = client.getWorkflow.bind(client);
    vi.spyOn(client, "getWorkflow").mockImplementation((projectId, workflowId) =>
      workflowId === "wf_trial" ? second.promise : read(projectId, workflowId),
    );
    const view = open("wf_welcome", { project: client, tab: "versions" });
    await user.click(await screen.findByRole("button", { name: "Show version 1 on Workflow" }));
    await screen.findByRole("heading", { name: "Version 1" });

    await view.navigate("/workflows/wf_trial?tab=steps");
    expect(await screen.findByText("Loading the workflow…")).toBeInTheDocument();
    expect(screen.queryByText("Welcome series")).toBeNull();
    second.resolve(await read(PROJECT.id, "wf_trial"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Trial ending" }),
    ).toBeInTheDocument();
    // The version chosen on the first workflow is not carried over.
    expect(screen.getByRole("heading", { name: "Version 1 (latest)" })).toBeInTheDocument();
  });

  it("scrolls to the pending approval the list links to, once the workflow is read", async () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      renderAt(pendingApprovalPath("wf_welcome"), {
        workspaces: withProject(),
        project: project([{ ...WELCOME, pendingApproval: PENDING }]),
      });
      const panel = await goLive();
      await waitFor(() => expect(scrolled).toEqual([panel]));
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("scrolls to the Settings section a link names, once the workflow is read", async () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      renderAt("/workflows/wf_welcome#settings", {
        workspaces: withProject(),
        project: project([WELCOME]),
      });
      const settings = await screen.findByRole("region", { name: "Settings" });
      await waitFor(() => expect(scrolled).toEqual([settings]));
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("does not say new runs start on the live version of a stopped workflow", async () => {
    open("wf_welcome", { project: project([{ ...WELCOME, status: "stopped" }]), tab: "steps" });
    expect(
      await screen.findByText(
        "This is the latest version. It is not live: the workflow is stopped.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/new runs start/)).toBeNull();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show the live version (v2)" }));
    expect(
      await screen.findByText(
        "This is the live version, but the workflow is stopped. v3, saved since, is not live.",
      ),
    ).toBeInTheDocument();
  });
});

describe("Workflow detail, changes from the live version", () => {
  const sendNode = () => screen.findByRole("button", { name: /^Step 2\. Send email\. / });

  it("marks what the version on screen changed from the live one, read from the API", async () => {
    const user = userEvent.setup();
    const client = project();
    const getWorkflowVersion = vi.spyOn(client, "getWorkflowVersion");
    open("wf_welcome", { project: client, tab: "steps" });
    const node = await sendNode();
    await waitFor(() => expect(node).toHaveAccessibleDescription(/Changed in v3/));
    expect(getWorkflowVersion).toHaveBeenCalledWith(PROJECT.id, "wf_welcome", 2);
    expect(
      screen.getByRole("button", { name: /^Step 1\. Delay\. / }),
    ).not.toHaveAccessibleDescription(/Changed/);
    await user.click(node);
    const panel = screen.getByRole("region", { name: /^Step 2: / });
    expect(within(panel).getByText(/In live v2:/).parentElement).toHaveTextContent(
      "In live v2: Welcome v2",
    );
  });

  it("reads each version once while another read is still on its way", async () => {
    const user = userEvent.setup();
    const client = project([{ ...WELCOME, liveVersion: 1 }]);
    const read = client.getWorkflowVersion.bind(client);
    const live = deferred<Awaited<ReturnType<typeof read>>>();
    const getWorkflowVersion = vi
      .spyOn(client, "getWorkflowVersion")
      .mockImplementation((projectId, workflowId, version) =>
        version === 1 ? live.promise : read(projectId, workflowId, version),
      );
    open("wf_welcome", { project: client, tab: "versions" });
    await user.click(await screen.findByRole("button", { name: "Show version 2 on Workflow" }));
    await screen.findByRole("list", { name: "Steps of version 2" });
    live.resolve(await read(PROJECT.id, "wf_welcome", 1));
    await waitFor(async () =>
      expect(await sendNode()).toHaveAccessibleDescription(/Changed in v2/),
    );
    const reads = (version: number) =>
      getWorkflowVersion.mock.calls.filter(([, , v]) => v === version).length;
    expect([reads(1), reads(2)]).toEqual([1, 1]);
  });

  it("marks nothing on the live version itself", async () => {
    const user = userEvent.setup();
    open("wf_welcome", { tab: "steps" });
    await user.click(await screen.findByRole("button", { name: "Show the live version (v2)" }));
    await screen.findByRole("heading", { name: "Version 2 (live)" });
    expect(await sendNode()).not.toHaveAccessibleDescription(/Changed/);
  });

  it("marks nothing on a version older than the live one", async () => {
    const user = userEvent.setup();
    open("wf_welcome", { tab: "versions" });
    await user.click(await screen.findByRole("button", { name: "Show version 1 on Workflow" }));
    await screen.findByRole("list", { name: "Steps of version 1" });
    expect(await sendNode()).not.toHaveAccessibleDescription(/Changed|New/);
    expect(screen.queryByRole("list", { name: /Removed from/ })).toBeNull();
  });

  it("keeps one status region while versions are switched, so a screen reader hears it change", async () => {
    const user = userEvent.setup();
    open("wf_welcome", { tab: "steps" });
    await screen.findByRole("heading", { name: "Version 3 (latest)" });
    const comparison = () =>
      screen.getAllByRole("status").find((element) => element.classList.contains("compare-status"));
    const status = comparison();
    expect(status).toBeDefined();
    await user.click(await screen.findByRole("button", { name: "Show the live version (v2)" }));
    await screen.findByRole("heading", { name: "Version 2 (live)" });
    await user.click(screen.getByRole("button", { name: "Show the latest version (v3)" }));
    await screen.findByRole("heading", { name: "Version 3 (latest)" });
    expect(comparison()).toBe(status);
  });

  it("marks nothing when no version is live", async () => {
    open("wf_trial", { tab: "steps" });
    expect(await sendNode()).not.toHaveAccessibleDescription(/Changed/);
    expect(screen.queryByText(/In live v/)).toBeNull();
  });

  it("shows the steps when the live version cannot be read, says so, and tries again", async () => {
    const user = userEvent.setup();
    const client = project();
    const read = client.getWorkflowVersion.bind(client);
    let fail = true;
    client.getWorkflowVersion = (...args) =>
      fail && args[2] === 2 ? Promise.reject(new ProjectError("internal_error")) : read(...args);
    const getWorkflowVersion = vi.spyOn(client, "getWorkflowVersion");
    open("wf_welcome", { project: client, tab: "steps" });
    const note = await screen.findByText(/Could not read the live version, v2/);
    // Above the steps, and told to a screen reader.
    expect(note.closest("[role='status']")).not.toBeNull();
    expect(
      note.compareDocumentPosition(screen.getByRole("list", { name: /Steps of version/ })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(await sendNode()).not.toHaveAccessibleDescription(/Changed/);
    // Read once, and not again until asked.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(getWorkflowVersion.mock.calls.filter(([, , v]) => v === 2)).toHaveLength(1);
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(async () =>
      expect(await sendNode()).toHaveAccessibleDescription(/Changed in v3/),
    );
    expect(screen.queryByText(/Could not read the live version/)).toBeNull();
    // The Try again button is gone; focus goes to the version's heading, not the page.
    expect(screen.getByRole("heading", { name: "Version 3 (latest)" })).toHaveFocus();
  });

  it("says it is comparing with the live version while that is read", async () => {
    const client = project();
    const read = client.getWorkflowVersion.bind(client);
    const live = deferred<Awaited<ReturnType<typeof read>>>();
    vi.spyOn(client, "getWorkflowVersion").mockImplementation((projectId, workflowId, version) =>
      version === 2 ? live.promise : read(projectId, workflowId, version),
    );
    open("wf_welcome", { project: client, tab: "steps" });
    const status = await screen.findByText("Comparing with live v2…");
    expect(status.closest("[role='status']")).not.toBeNull();
    live.resolve(await read(PROJECT.id, "wf_welcome", 2));
    await waitFor(() => expect(screen.queryByText("Comparing with live v2…")).toBeNull());
  });
});
