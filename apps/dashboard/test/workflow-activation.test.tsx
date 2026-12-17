// SPDX-License-Identifier: AGPL-3.0-only
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeProjectClient,
  ProjectError,
  type FakeActivation,
  type FakeWorkflow,
} from "../src/project/fake-project-client";
import type { Activation, ProjectClient } from "../src/project/project-client";
import { SESSION_ENDED, STILL_SIGNED_IN } from "../src/workspaces/reread";
import { renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";
import { definition, PROJECT, T0, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** WELCOME's latest version with no send step, so it previews nothing. */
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
  activation: FakeActivation = {},
  workflows: FakeWorkflow[] = [WELCOME, TRIAL, QUIET],
) {
  const client = createFakeProjectClient({
    workflows: { [PROJECT.id]: workflows },
    activation: { recipients: 42, ...activation },
    now: () => T0,
  });
  const activate = vi.spyOn(client, "activateWorkflow");
  return { client, activate };
}

function open(
  workflowId: string,
  client: ProjectClient,
  role: "admin" | "member" = "admin",
  sendApprovalRequired = false,
) {
  return renderAt(`/workflows/${workflowId}`, {
    settings: { sendApprovalRequired },
    workspaces:
      role === "admin"
        ? withProject()
        : stubWorkspaces({
            listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role }]),
            listProjects: () => Promise.resolve([PROJECT]),
          }),
    project: client,
  });
}

async function panel() {
  return screen.findByRole("region", { name: "Go live" });
}

/** Once the page has read the workflow again with `version` live, as its summary says. */
async function liveInSummary(version: number) {
  await waitFor(() =>
    expect(screen.getByRole("list", { name: "Summary" })).toHaveTextContent(`v${version} · Live`),
  );
}

/** Opens the preview of WELCOME's v3 and returns the preview region. */
async function previewOf(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(await panel()).getByRole("button", { name: "Preview what v3 sends…" }));
  return screen.findByRole("region", { name: "What making v3 live sends" });
}

describe("Making a version live", () => {
  it("shows the saved audience, local schedule and eligibility check before confirming a send", async () => {
    const versions = [...WELCOME.versions];
    versions[2] = {
      ...versions[2]!,
      definition: {
        ...versions[2]!.definition,
        trigger: {
          type: "once",
          at: "2026-12-10T09:30",
          timezone: "Asia/Tokyo",
          recipients: { inAudience: "aud_japan" },
        },
      },
    };
    const { client, activate } = project({}, [{ ...WELCOME, versions }]);
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    expect(preview).toHaveTextContent("2026-12-10T09:30 (Asia/Tokyo)");
    expect(preview).toHaveTextContent("aud_japan");
    expect(preview).toHaveTextContent("Eligibility is checked at the scheduled time.");
    expect(preview).not.toHaveTextContent(/up to|if more qualify|nobody receives/i);
    expect(activate).toHaveBeenCalledOnce();
  });

  it("previews what the version sends before anything changes", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    expect(activate).toHaveBeenCalledExactlyOnceWith(PROJECT.id, "wf_welcome");
    expect(preview).toHaveTextContent("v2 is live now");
    expect(preview).toHaveTextContent(/42 customers had signup\.completed in the last 30 days/);
    for (const text of ["hello@example.test", "Welcome v3", "Hi."]) {
      expect(within(preview).getByText(text).closest("[data-author-text]")).not.toBeNull();
    }
    await waitFor(() =>
      expect(
        within(preview).getByRole("heading", { name: "What making v3 live sends" }),
      ).toHaveFocus(),
    );
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).liveVersion).toBe(2);
  });

  it("reviews the saved version's timing and checks and opens its exact step", async () => {
    const { client, activate } = project();
    const user = userEvent.setup();
    const page = open("wf_welcome", client);
    const preview = await previewOf(user);
    const review = within(preview).getByRole("region", { name: "Audience and timing for v3" });
    expect(review).toHaveTextContent("signup.completed");
    expect(review).toHaveTextContent("1 day");
    expect(preview).toHaveTextContent(/unsubscribed/i);
    expect(preview).toHaveTextContent(/suppressed/i);
    const waitStep = within(review).getByRole("link", {
      name: "Show step 1",
      description: "Step 1",
    });
    expect(waitStep).toHaveAttribute("href", expect.stringContaining("version=3&step=wait"));
    await user.click(waitStep);
    expect(await screen.findByRole("tab", { name: "Workflow" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.back();
    const returned = await screen.findByRole("region", { name: "What making v3 live sends" });
    await user.click(
      within(returned).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const token = (await activate.mock.results[0]!.value).confirmation!.token;
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome", token);
  });

  it("summarizes a branch and its wait without promising every customer the same email", async () => {
    const base = definition("signup.completed", "Welcome v3");
    const branched = {
      ...base,
      steps: [
        ...base.steps,
        {
          id: "split",
          type: "if_else",
          match: "all",
          conditions: [{ source: "attribute", attribute: "plan", operator: "exists" }],
        },
      ],
      graph: {
        version: 1,
        entryStepId: "split",
        transitions: {
          split: { yes: "wait", no: null },
          wait: { next: "send" },
          send: { next: null },
        },
      },
    } satisfies typeof base;
    const { client } = project({}, [
      {
        ...WELCOME,
        versions: [...WELCOME.versions.slice(0, 2), { createdAt: T0, definition: branched }],
      },
    ]);
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    const review = within(preview).getByRole("region", { name: "Audience and timing for v3" });
    expect(review).toHaveTextContent("Each run follows one path");
    expect(review).toHaveTextContent("Yes: step 1. No: the run completes.");
    expect(review).toHaveTextContent("1 day");
    expect(review).toHaveTextContent("plan");
  });

  // ADR 0054: whoever confirms sees the HTML part, as its source.
  it("shows a send step's html in the preview as source text", async () => {
    const html = `<p>Hi.</p><img src=x onerror="alert(1)">`;
    const base = definition("signup.completed", "Welcome v3");
    const withHtml: FakeWorkflow = {
      ...WELCOME,
      versions: [
        ...WELCOME.versions.slice(0, 2),
        {
          createdAt: T0,
          definition: {
            ...base,
            steps: base.steps.map((s) => (s.type === "send_email" ? { ...s, html } : s)),
          },
        },
      ],
    };
    const { client } = project({}, [withHtml]);
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    expect(within(preview).getByText("HTML body")).toBeInTheDocument();
    expect(within(preview).getByText(html).closest("[data-author-text]")).not.toBeNull();
    expect(preview.querySelector("img")).toBeNull();
    expect(within(preview).queryByRole("button", { name: "Preview" })).toBeNull();
  });

  // ADR 0072: the preview shows the template, so whoever confirms is told its variables are filled in.
  it("says a send step's variables are filled in for each customer, only when it has one", async () => {
    const base = definition("signup.completed", "Welcome, {{ customer.first_name }}");
    const withVariable: FakeWorkflow = {
      ...WELCOME,
      versions: [...WELCOME.versions.slice(0, 2), { createdAt: T0, definition: base }],
    };
    const filledIn = /\{\{ \}\} variables are filled in for each customer when it is sent/;
    open("wf_welcome", project({}, [withVariable]).client);
    expect(await previewOf(userEvent.setup())).toHaveTextContent(filledIn);
    cleanup();

    open("wf_welcome", project().client);
    expect(await previewOf(userEvent.setup())).not.toHaveTextContent(filledIn);
  });

  it("confirms with the token of the preview it showed, and goes live", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    const answer = await activate.mock.results[0]!.value;
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome", answer.confirmation.token);
    expect(await screen.findByRole("status", { name: "v3 is live" })).toHaveTextContent(
      "New runs start on v3.",
    );
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).liveVersion).toBe(3);
  });

  it("sends nothing more when the preview is cancelled", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    await user.click(within(preview).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "What making v3 live sends" })).toBeNull();
    expect(activate).toHaveBeenCalledOnce();
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).liveVersion).toBe(2);
  });

  it("requests an approval, which the dashboard does not give, when approval is on", async () => {
    const { client } = project({ sendApprovalRequired: true });
    open("wf_welcome", client, "admin", true);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    expect(preview).toHaveTextContent(/Approvers are sent a link to approve it/);
    await user.click(within(preview).getByRole("button", { name: "Request approval for v3" }));
    const result = await screen.findByRole("status", { name: "Approval requested for v3" });
    expect(result).toHaveTextContent("The dashboard cannot approve.");
    expect(result).toHaveTextContent("new runs keep starting on v2");
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).liveVersion).toBe(2);
  });

  it("does not say runs keep starting after a request for a stopped workflow", async () => {
    const { client } = project({ sendApprovalRequired: true }, [{ ...WELCOME, status: "stopped" }]);
    open("wf_welcome", client, "admin", true);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    await user.click(within(preview).getByRole("button", { name: "Request approval for v3" }));
    const result = await screen.findByRole("status", { name: "Approval requested for v3" });
    expect(result).toHaveTextContent("The workflow is stopped, so no new runs start.");
    expect(await panel()).not.toHaveTextContent("keep starting");
  });

  it("asks before making live a version that sends nothing, which has no preview", async () => {
    const { client, activate } = project();
    open("wf_quiet", client);
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Make v1 live…" }));
    expect(activate).not.toHaveBeenCalled();
    expect(await panel()).toHaveTextContent("v1 sends no email, so there is nothing to preview.");
    expect(
      within(await panel()).getByRole("region", { name: "Audience and timing for v1" }),
    ).toHaveTextContent("1 minute");
    await user.click(screen.getByRole("button", { name: "Make v1 live now" }));
    expect(activate).toHaveBeenCalledExactlyOnceWith(PROJECT.id, "wf_quiet");
    expect(await screen.findByRole("status", { name: "v1 is live" })).toBeInTheDocument();
  });

  it("stops when a newer version was saved since the page loaded", async () => {
    const { client, activate } = project();
    open("wf_quiet", client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Workflow" }));
    await screen.findByRole("toolbar", { name: "Diagram" });
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await user.click(within(await panel()).getByRole("button", { name: "Make v1 live…" }));
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_quiet",
      name: "Quiet",
      definition: {
        trigger: { type: "event", event: "tick" },
        steps: [{ id: "stop", type: "exit" }],
      },
      expectedLatestVersion: 1,
    });
    await user.click(screen.getByRole("button", { name: "Make v1 live now" }));
    expect(await panel()).toHaveTextContent("v2 was saved since this page loaded");
    expect(activate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Show v2" }));
    // The page reads the workflow again and opens the Workflow tab on the latest version.
    const heading = await screen.findByRole("heading", { name: "Version 2 (latest)" });
    expect(screen.getByRole("tab", { name: "Workflow" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(heading).toHaveFocus());
    expect(await screen.findByRole("button", { name: /Step 1.*Exit/i })).toBeInTheDocument();
  });

  it("says plainly when a version saved after the page's check went live instead", async () => {
    const { client, activate } = project();
    open("wf_quiet", client);
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Make v1 live…" }));
    // workflows.activate names no version: v2, with no send step, is saved just before the call.
    activate.mockImplementationOnce(async (projectId, id) => {
      await client.saveWorkflow(projectId, {
        id,
        name: "Quiet",
        definition: {
          trigger: { type: "event", event: "tick" },
          steps: [{ id: "stop", type: "exit" }],
        },
        expectedLatestVersion: 1,
      });
      return client.activateWorkflow(projectId, id);
    });
    await user.click(screen.getByRole("button", { name: "Make v1 live now" }));
    expect(await screen.findByRole("status", { name: "v2 is live" })).toHaveTextContent(
      "v2 was saved after this page loaded, and it is the version that went live, not v1. It sends no email.",
    );
  });

  it("confirms only the preview on screen, not one cancelled before it", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    await user.click(within(await previewOf(user)).getByRole("button", { name: "Cancel" }));
    const preview = await previewOf(user);
    const shown = (await activate.mock.results[1]!.value) as Activation;
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome", shown.confirmation!.token);
  });

  it("warns before confirming that a sender domain is not verified", async () => {
    const { client } = project({ warnings: ["sender_not_verified"] });
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    expect(preview).toHaveTextContent("is not a verified sending domain of this workspace");
  });

  it("shows a send step's warnings under that step, and still lets the preview be confirmed", async () => {
    const { client } = project({
      sendWarnings: {
        send: ["body_looks_like_html", "tracking_needs_html", "template_syntax_sent_as_written"],
      },
    });
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    const step = within(preview).getByRole("listitem", { name: "Send step send" });
    const warnings = within(step).getByRole("list", { name: "Warnings on send step send" });
    expect(
      within(warnings)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Its body has HTML tags and it has no HTML body, so recipients will see the tags as written. Move the HTML to the HTML body.",
      "Tracking is on, but without an HTML body none of its opens or clicks can be tracked.",
      "Its subject, body, or HTML body has a tag such as {% if %}, which sending does not fill in, so recipients will see it as written. Write the text every recipient should read.",
    ]);
    expect(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    ).toBeEnabled();
  });

  it("shows no warnings list for a send step without warnings", async () => {
    const { client } = project();
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    expect(within(preview).queryByRole("list", { name: /^Warnings on/ })).toBeNull();
  });

  it("confirms the same preview again after a confirmation got no answer, and goes live once", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    // The version goes live, but the answer is lost.
    activate.mockImplementationOnce(async (projectId, id, token) => {
      await client.activateWorkflow(projectId, id, token);
      throw new TypeError("Failed to fetch");
    });
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const alert = await within(await panel()).findByRole("alert");
    expect(alert).toHaveTextContent("could not tell whether the version went live");
    const token = activate.mock.calls[1]![2];
    await user.click(
      within(alert).getByRole("button", { name: "Try again: Make v3 live and start sending" }),
    );
    expect(await screen.findByRole("status", { name: "v3 is live" })).toBeInTheDocument();
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome", token);
    // No new preview was asked for, which could have mailed approvers new links.
    expect(activate.mock.calls.filter((call) => call[2] === undefined)).toHaveLength(1);
  });

  it("finds a version with no sends already live after an unknown outcome, and calls nothing", async () => {
    const { client, activate } = project();
    open("wf_quiet", client);
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Make v1 live…" }));
    activate.mockImplementationOnce(async (projectId, id) => {
      await client.activateWorkflow(projectId, id);
      throw new TypeError("Failed to fetch");
    });
    await user.click(screen.getByRole("button", { name: "Make v1 live now" }));
    const calls = activate.mock.calls.length;
    await user.click(await within(await panel()).findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("status", { name: "v1 is live" })).toBeInTheDocument();
    expect(activate.mock.calls.length).toBe(calls);
  });

  it("confirms the same preview again after a confirmation answered with no result", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    activate.mockResolvedValueOnce({ status: "done" } as Activation);
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const alert = await within(await panel()).findByRole("alert");
    expect(alert).toHaveTextContent("could not tell whether the version went live");
    expect(screen.queryByRole("status", { name: /is live/ })).toBeNull();
    const token = activate.mock.calls[1]![2];
    await user.click(
      within(alert).getByRole("button", { name: "Try again: Make v3 live and start sending" }),
    );
    expect(await screen.findByRole("status", { name: "v3 is live" })).toBeInTheDocument();
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome", token);
  });

  it("reports an answer it does not expect as unknown, not as live", async () => {
    const { client, activate } = project();
    activate.mockResolvedValueOnce({ status: "confirmation_required" } as Activation);
    open("wf_welcome", client);
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Preview what v3 sends…" }));
    expect(await within(await panel()).findByRole("alert")).toHaveTextContent(
      "could not tell whether the version went live",
    );
    expect(screen.queryByRole("status", { name: /is live/ })).toBeNull();
  });

  it("reads a replacement preview's version when its conditions and timing differ from the open page", async () => {
    const { client, activate } = project();
    const user = userEvent.setup();
    open("wf_welcome", client);
    const previous = await previewOf(user);
    const next = definition("renewed", "Renewal");
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Welcome series",
      expectedLatestVersion: 3,
      definition: {
        ...next,
        steps: [
          { id: "wait", type: "delay", seconds: 7200 },
          { id: "paid", type: "condition", attribute: "plan", operator: "equals", value: "paid" },
          next.steps[1]!,
        ],
      },
    });
    await user.click(
      within(previous).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const summary = await screen.findByRole("region", { name: "Audience and timing for v4" });
    await waitFor(() => expect(summary).toHaveTextContent("2 hours"));
    expect(summary).toHaveTextContent("renewed");
    expect(summary).toHaveTextContent("paid");
    expect(summary).not.toHaveTextContent("signup.completed");
    expect(within(summary).getByRole("link", { name: "Show step 1" })).toHaveAttribute(
      "href",
      expect.stringContaining("version=4&step=wait"),
    );
    expect(within(summary).getByRole("link", { name: "Show step 1" })).toHaveAttribute(
      "target",
      "_blank",
    );
    expect(activate).toHaveBeenCalledTimes(2);
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).liveVersion).toBe(2);
  });

  it("shows a fresh preview when the token is refused, and confirms only that one", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    // The token expires before the person confirms.
    activate.mockImplementationOnce((projectId, id) =>
      client.activateWorkflow(projectId, id, "cst_expired"),
    );
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    expect(await panel()).toHaveTextContent(
      "The preview expired or changed, so nothing was made live",
    );
    const fresh = (await activate.mock.results[1]!.value.catch(
      (error: ProjectError) => error,
    )) as ProjectError;
    const token = fresh.body.error.confirmation!.token;
    await user.click(screen.getByRole("button", { name: "Make v3 live and start sending" }));
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome", token);
    expect(await screen.findByRole("status", { name: "v3 is live" })).toBeInTheDocument();
  });

  it.each<[string, () => Error, RegExp, boolean]>([
    [
      "sender_not_verified",
      () => new ProjectError("sender_not_verified"),
      /not a verified sending domain/,
      false,
    ],
    ["no_approvers", () => new ProjectError("no_approvers"), /no one who can approve/, false],
    ["rate_limited", () => new ProjectError("rate_limited"), /Try again later/, false],
    [
      "approval_delivery_failed",
      () => new ProjectError("approval_delivery_failed"),
      /could not be mailed to every approver/,
      true,
    ],
    [
      "forbidden",
      () => new ProjectError("forbidden"),
      /only admins can make a version live/,
      false,
    ],
    ["not_found", () => new ProjectError("not_found"), /no longer in the project/, false],
    ["unauthorized", () => new ProjectError("unauthorized"), /./, false],
    [
      "confirmation_invalid with no fresh preview",
      () => new ProjectError("confirmation_invalid"),
      /The preview expired or changed/,
      true,
    ],
    [
      "an error the page does not know",
      () => new ProjectError("workspace_limit_reached"),
      /the server refused it/,
      true,
    ],
    [
      "the server's failure, after which it may have gone live",
      () => new ProjectError("internal_error"),
      /could not tell whether the version went live/,
      true,
    ],
    [
      "no answer",
      () => new TypeError("Failed to fetch"),
      /could not tell whether the version went live/,
      true,
    ],
  ])("explains %s in place", async (_name, error, message, retry) => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    activate.mockRejectedValueOnce(error());
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const alert = await within(await panel()).findByRole("alert");
    expect(alert).toHaveTextContent(message);
    expect(within(alert).queryByRole("button", { name: /^Try again/ }) !== null).toBe(retry);
  });

  it("says the session ended, then that it has not once the session is found valid", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    activate.mockRejectedValueOnce(new ProjectError("unauthorized"));
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const alert = await within(await panel()).findByRole("alert");
    await waitFor(() => expect(alert).toHaveTextContent(STILL_SIGNED_IN));
    expect(alert).not.toHaveTextContent(SESSION_ENDED);
  });

  it("starts again with a new preview after a delivery failure", async () => {
    const { client, activate } = project({ refuse: "approval_delivery_failed" });
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    await user.click(await within(await panel()).findByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "What making v3 live sends" });
    expect(activate).toHaveBeenLastCalledWith(PROJECT.id, "wf_welcome");
  });

  it("escapes what the author wrote in the preview", async () => {
    const html = "<img src=x onerror=alert(1)>";
    const welcome = {
      ...WELCOME,
      versions: [
        ...WELCOME.versions.slice(0, 2),
        {
          createdAt: T0,
          definition: {
            trigger: { type: "event" as const, event: "e" },
            steps: [
              {
                id: "s",
                type: "send_email" as const,
                from: "a@example.test",
                subject: html,
                body: html,
              },
            ],
          },
        },
      ],
    };
    const { client } = project({}, [welcome]);
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    expect(preview.querySelector("img")).toBeNull();
    expect(within(preview).getAllByText(html)).toHaveLength(2);
  });

  it("shows a member why they cannot, and calls nothing", async () => {
    const { client, activate } = project();
    open("wf_welcome", client, "member");
    const section = await panel();
    const button = within(section).getByRole("button", { name: "Preview what v3 sends…" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Only admins can make a version live\./);
    await userEvent.setup().click(button);
    expect(activate).not.toHaveBeenCalled();
  });

  it("is not offered when the latest version is live", async () => {
    const { client } = project({}, [{ ...WELCOME, liveVersion: 3 }]);
    open("wf_welcome", client);
    await screen.findByRole("list", { name: "At a glance" });
    expect(screen.queryByRole("region", { name: "Go live" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Preview what|Make v\d+ live/ })).toBeNull();
  });

  it("keeps the result in the panel's place once the version is live and the panel is gone", async () => {
    const { client } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const result = await screen.findByRole("status", { name: "v3 is live" });
    // The page reads the workflow again: v3 is live, so no panel is left around the result.
    await liveInSummary(3);
    expect(await panel()).toContainElement(result);
    expect((await panel()).querySelector("[data-form]")).toBeNull();
    expect(screen.queryByText("v3 is not live")).toBeNull();
    // Nothing dismisses it: it stays until the person leaves the page.
    expect(within(await panel()).queryByRole("button")).toBeNull();
  });

  it("keeps the focus on the result when the page reads the workflow again", async () => {
    const { client } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const result = await screen.findByRole("status", { name: "v3 is live" });
    // The result is on screen before the workflow is read again: nothing says v3 is not live.
    expect(screen.queryByText("v3 is not live")).toBeNull();
    await liveInSummary(3);
    expect(screen.getByRole("status", { name: "v3 is live" })).toBe(result);
    expect(result).toHaveFocus();
  });

  it("offers a version saved since under the result, which stays", async () => {
    const { client, activate } = project();
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    // v3 goes live, and v4 is saved before the page reads the workflow again.
    activate.mockImplementationOnce(async (projectId, id, token) => {
      const answer = await client.activateWorkflow(projectId, id, token);
      await client.saveWorkflow(projectId, {
        id,
        name: "Welcome series",
        definition: definition("signup.completed", "Welcome v4"),
        expectedLatestVersion: 3,
      });
      return answer;
    });
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    const section = await panel();
    expect(await within(section).findByRole("heading", { level: 2 })).toHaveTextContent(
      "v4 is not live",
    );
    expect(within(section).getByRole("status", { name: "v3 is live" })).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Preview what v4 sends…" })).toBeEnabled();
  });

  it("keeps the request's result in the amber panel, which then shows the approval", async () => {
    const { client } = project({ sendApprovalRequired: true });
    open("wf_welcome", client, "admin", true);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    await user.click(within(preview).getByRole("button", { name: "Request approval for v3" }));
    const result = await screen.findByRole("status", { name: "Approval requested for v3" });
    const section = await panel();
    await waitFor(() =>
      expect(section.querySelector("[data-form]")).toHaveAttribute("data-form", "pending"),
    );
    expect(within(section).getByRole("heading", { level: 2 })).toHaveTextContent(
      "v3 is awaiting approval",
    );
    expect(section).toContainElement(result);
    // A request is not live: its result is not the green of "live".
    expect(result).not.toHaveClass("notice");
    expect(within(section).queryByRole("button")).toBeNull();
  });

  it("shows the result of a live version in the green of live", async () => {
    const { client } = project();
    open("wf_quiet", client);
    const user = userEvent.setup();
    await user.click(within(await panel()).getByRole("button", { name: "Make v1 live…" }));
    await user.click(screen.getByRole("button", { name: "Make v1 live now" }));
    expect(await screen.findByRole("status", { name: "v1 is live" })).toHaveClass("notice");
  });

  it("previews again for a version that already awaits approval, saying what asking again does", async () => {
    const { client, activate } = project({ sendApprovalRequired: true }, [
      { ...WELCOME, pendingApproval: { requestedAt: T0, expiresAt: T0 + 1 } },
    ]);
    open("wf_welcome", client, "admin", true);
    const user = userEvent.setup();
    const section = await panel();
    expect(section.querySelector("[data-form]")).toHaveAttribute("data-form", "pending");
    expect(activate).not.toHaveBeenCalled();
    const preview = await previewOf(user);
    expect(activate).toHaveBeenCalledExactlyOnceWith(PROJECT.id, "wf_welcome");
    expect(preview).toHaveTextContent("The links already mailed for it stop working.");
    expect(within(preview).getByRole("button", { name: "Request approval for v3" })).toBeEnabled();
  });

  it("with send approval off, says confirming makes it live and cancels the approval pending for it", async () => {
    const { client } = project({}, [
      { ...WELCOME, pendingApproval: { requestedAt: T0, expiresAt: T0 + 1 } },
    ]);
    open("wf_welcome", client);
    const user = userEvent.setup();
    const preview = await previewOf(user);
    expect(preview).toHaveTextContent(
      "Confirming makes v3 live at once: new runs start on it and send these emails. The approval requested for it is cancelled, and its links stop working.",
    );
    await user.click(
      within(preview).getByRole("button", { name: "Make v3 live and start sending" }),
    );
    expect(await screen.findByRole("status", { name: "v3 is live" })).toBeInTheDocument();
  });

  it("follows the preview where the workspace's setting, as last read, is out of date", async () => {
    // The page read approval off; the server answers that it is on now.
    const { client } = project({ sendApprovalRequired: true });
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    expect(within(preview).getByRole("button", { name: "Request approval for v3" })).toBeEnabled();
    expect(preview).toHaveTextContent(/Confirming requests an approval/);
  });

  it("tints what the author wrote in the preview, where it could pass for the dashboard's words", async () => {
    const welcome = {
      ...WELCOME,
      versions: [
        ...WELCOME.versions.slice(0, 2),
        {
          createdAt: T0,
          definition: {
            trigger: { type: "event" as const, event: "its trigger event" },
            steps: [
              {
                id: "s",
                type: "send_email" as const,
                from: "a\u200B@example.test",
                subject: "v3 is live",
                body: "Approved.\u202E",
              },
            ],
          },
        },
      ],
    };
    const { client } = project({}, [welcome]);
    open("wf_welcome", client);
    const preview = await previewOf(userEvent.setup());
    for (const text of ["its trigger event", "v3 is live", "a⟨U+200B⟩@example.test"]) {
      for (const shown of within(preview).getAllByText(text)) {
        expect(shown).toHaveAttribute("data-author-text", "tinted");
        expect(shown.tagName).toBe("BDI");
      }
    }
    expect(
      within(preview)
        .getByText(/^Approved\./)
        .closest("[data-author-text]"),
    ).toHaveAttribute("data-author-text", "tinted");
    expect(screen.queryByRole("status", { name: /is live/ })).toBeNull();
    expect(within(preview).queryByText(/text is the workflow author/i)).toBeNull();
  });
});
