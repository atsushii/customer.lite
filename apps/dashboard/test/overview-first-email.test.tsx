// SPDX-License-Identifier: AGPL-3.0-only
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_PAGE } from "../src/project/project-client";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { SIGNUP } from "./customer-fixtures";
import { renderAt, stubClient, TEST_SESSION } from "./render";
import { PENDING, PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";
import { workspaceWithProject } from "./webhook-fixtures";

afterEach(() => localStorage.clear());

const guide = () => screen.findByRole("region", { name: "Your first email" });

async function openDraftAndReturn(view: ReturnType<typeof renderAt>) {
  await userEvent.click(await screen.findByRole("link", { name: "Open the draft email" }));
  await screen.findByRole("textbox", { name: "Name" });
  await view.navigate("/");
}

it("guides a new member to the first event without requiring access to API keys", async () => {
  const listApiKeys = vi.fn();
  renderAt("/", {
    workspaces: workspaceWithProject("member", { listApiKeys }),
    project: createFakeProjectClient(),
  });
  const first = within(await guide());
  expect(await first.findByRole("link", { name: "Check incoming events" })).toHaveAttribute(
    "href",
    "/events",
  );
  expect(first.queryByRole("button")).toBeNull();
  expect(listApiKeys).not.toHaveBeenCalled();
});

it("guides a previewed draft to its version before it can start a test run", async () => {
  const user = userEvent.setup();
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [TRIAL] },
    events: { [PROJECT.id]: [SIGNUP] },
  });
  const view = renderAt("/", { workspaces: withProject(), project });
  const before = within(await guide());
  expect(await before.findByRole("link", { name: "Open the draft email" })).toHaveAttribute(
    "href",
    "/workflows/wf_trial/edit",
  );
  expect(before.queryByRole("button", { name: "I previewed the email" })).toBeNull();
  await openDraftAndReturn(view);
  const first = within(await guide());
  await user.click(await first.findByRole("button", { name: "I previewed the email" }));
  expect(first.getByRole("link", { name: "Check workflow status" })).toHaveAttribute(
    "href",
    "/workflows/wf_trial?version=1",
  );
  expect(first.queryByRole("button", { name: "I received the test email" })).toBeNull();
  expect(first.queryByText(/trigger your test workflow/i)).toBeNull();
});

it("prioritizes operational attention and resumes the most recent unpublished draft", async () => {
  renderAt("/", {
    workspaces: withProject(),
    project: createFakeProjectClient({
      workflows: { [PROJECT.id]: [{ ...WELCOME, pendingApproval: PENDING }, TRIAL] },
    }),
  });
  const resume = await screen.findByRole("link", { name: "Resume draft: Trial ending" });
  expect(resume).toHaveAttribute("href", "/workflows/wf_trial/edit");
  expect(
    screen.getByRole("link", { name: /awaiting approval/ }).compareDocumentPosition(resume) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Your first email" })).toBeNull();
});

it("retains a pending inbox check across activation for the person who previewed the email", async () => {
  const seen = createFakeProjectClient({
    workflows: { [PROJECT.id]: [TRIAL] },
    events: { [PROJECT.id]: [SIGNUP] },
  });
  const first = renderAt("/", { project: seen, workspaces: withProject() });
  await openDraftAndReturn(first);
  await userEvent.click(await screen.findByRole("button", { name: "I previewed the email" }));
  first.unmount();
  const active = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, { ...TRIAL, status: "active", liveVersion: 1 }] },
  });
  const next = renderAt("/", { project: active, workspaces: withProject() });
  expect(await screen.findByRole("button", { name: "I received the test email" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Check test delivery in Messages" })).toHaveAttribute(
    "href",
    "/messages?workflowId=wf_trial&version=1",
  );
  expect(screen.getByText(/Trial ending v1 is live/)).toBeVisible();
  expect(screen.getByText(/provider acceptance/i)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "I received the test email" }));
  expect(screen.getByText(/You confirmed receipt/)).toBeVisible();
  next.unmount();
  renderAt("/", {
    project: active,
    workspaces: withProject(),
    client: stubClient({ user: { ...TEST_SESSION.user, id: "user-other" } }),
  });
  expect(await screen.findByRole("link", { name: "Resume draft: Welcome series" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Your first email" })).toBeNull();
});

it("recovers an unknown event read before suggesting the next task", async () => {
  const client = createFakeProjectClient();
  const listEvents = vi.spyOn(client, "listEvents").mockRejectedValueOnce(new Error("offline"));
  renderAt("/", { project: client, workspaces: withProject() });
  const section = within(await guide());
  expect(await section.findByText("Could not check incoming events.")).toBeVisible();
  expect(section.queryByRole("link")).toBeNull();
  await userEvent.click(section.getByRole("button", { name: "Try again" }));
  expect(await section.findByRole("link", { name: "Check incoming events" })).toBeVisible();
  expect(listEvents).toHaveBeenCalledWith(PROJECT.id, { limit: 1 });
});

it("avoids inferring first activation from a full page or a stopped workflow", async () => {
  const truncated = Array.from({ length: MAX_PAGE }, (_, i) => ({ ...TRIAL, id: `wf-${i}` }));
  for (const workflows of [truncated, [{ ...WELCOME, status: "stopped" as const }]]) {
    const project = createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
    const activity = vi.spyOn(project, "listEvents");
    const view = renderAt("/", { workspaces: withProject(), project });
    await screen.findByRole("list", { name: "Recently updated workflows" });
    expect(screen.queryByRole("region", { name: "Your first email" })).toBeNull();
    expect(activity).not.toHaveBeenCalled();
    view.unmount();
  }
});

it("offers a new email draft when an observed event has no email step to preview", async () => {
  const project = createFakeProjectClient({
    workflows: {
      [PROJECT.id]: [
        {
          ...TRIAL,
          versions: [
            {
              createdAt: 0,
              definition: {
                trigger: { type: "event", event: "joined" },
                steps: [{ type: "delay", id: "wait", seconds: 10 }],
              },
            },
          ],
        },
      ],
    },
    events: { [PROJECT.id]: [SIGNUP] },
  });
  renderAt("/", { project, workspaces: withProject() });
  const section = within(await guide());
  expect(await section.findByRole("link", { name: "Create an email draft" })).toHaveAttribute(
    "href",
    "/workflows/_new",
  );
  expect(section.queryByRole("button", { name: "I previewed the email" })).toBeNull();
});

it("keeps the previewed version while navigating with browser storage blocked", async () => {
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("storage unavailable");
  });
  try {
    const client = createFakeProjectClient({
      workflows: { [PROJECT.id]: [TRIAL] },
      events: { [PROJECT.id]: [SIGNUP] },
    });
    const view = renderAt("/", {
      project: client,
      workspaces: withProject(),
      client: stubClient({ user: { ...TEST_SESSION.user, id: "user-storage-blocked" } }),
    });
    await openDraftAndReturn(view);
    await userEvent.click(await screen.findByRole("button", { name: "I previewed the email" }));
    await userEvent.click(screen.getByRole("link", { name: "Check workflow status" }));
    await view.navigate("/");
    expect(await screen.findByRole("link", { name: "Check workflow status" })).toHaveAttribute(
      "href",
      "/workflows/wf_trial?version=1",
    );
  } finally {
    blocked.mockRestore();
  }
});

it("remembers the opened draft when another becomes newest and requires reopening a changed version", async () => {
  const another = {
    ...TRIAL,
    id: "another",
    name: "Another draft",
    updatedAt: TRIAL.versions[0]!.createdAt + 1000,
  };
  function open(workflows: (typeof TRIAL)[]) {
    return renderAt("/", {
      workspaces: withProject(),
      project: createFakeProjectClient({
        workflows: { [PROJECT.id]: workflows },
        events: { [PROJECT.id]: [SIGNUP] },
      }),
    });
  }
  const initial = open([TRIAL]);
  await userEvent.click(await screen.findByRole("link", { name: "Open the draft email" }));
  await screen.findByRole("textbox", { name: "Name" });
  initial.unmount();
  const reordered = open([another, TRIAL]);
  expect(await screen.findByRole("link", { name: "Open the draft email" })).toHaveAttribute(
    "href",
    "/workflows/wf_trial/edit",
  );
  expect(await screen.findByRole("button", { name: "I previewed the email" })).toBeVisible();
  reordered.unmount();
  const changed = {
    ...TRIAL,
    versions: [...TRIAL.versions, { ...TRIAL.versions[0]!, createdAt: another.updatedAt + 1000 }],
  };
  const view = open([another, changed]);
  await screen.findByRole("link", { name: "Open the draft email" });
  expect(screen.queryByRole("button", { name: "I previewed the email" })).toBeNull();
  await openDraftAndReturn(view);
  await userEvent.click(await screen.findByRole("button", { name: "I previewed the email" }));
  expect(screen.getByRole("link", { name: "Check workflow status" })).toHaveAttribute(
    "href",
    "/workflows/wf_trial?version=2",
  );
});
