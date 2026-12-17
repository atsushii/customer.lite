// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeProjectClient,
  ProjectError,
  type FakeWorkflow,
} from "../src/project/fake-project-client";
import type {
  ProjectClient,
  SavedWorkflow,
  SaveWorkflowInput,
} from "../src/project/project-client";
import { SESSION_ENDED, STILL_SIGNED_IN } from "../src/workspaces/reread";
// Read as text: vitest.config.ts keeps this stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import { deferred, leaveThenAnswer, renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";
import { definition, PROJECT, T0, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function project(workflows: FakeWorkflow[] = [WELCOME, TRIAL]) {
  const client = createFakeProjectClient({ workflows: { [PROJECT.id]: workflows }, now: () => T0 });
  const save = vi.spyOn(client, "saveWorkflow");
  return { client, save };
}

function open(path: string, client: ProjectClient = project().client) {
  return renderAt(path, { workspaces: withProject(), project: client });
}

/** The input of the `n`th save sent (from 0). */
function sent(save: { mock: { calls: unknown[][] } }, n = 0): SaveWorkflowInput {
  return save.mock.calls[n]![1] as SaveWorkflowInput;
}

/** Selects the node whose name `name` matches, unless it is selected, so its panel shows. */
async function openNode(name: RegExp) {
  const node = await screen.findByRole("button", { name });
  if (node.getAttribute("aria-expanded") !== "true") fireEvent.click(node);
  return node;
}

const openTrigger = () => openNode(/^Trigger\. /);
const openStep = (number: number) => openNode(new RegExp(`^Step ${number}\\. `));

/** The subject of the workflow's send step, in that step's panel. */
async function subjectField() {
  await openNode(/^Step \d+\. Send email\. /);
  return screen.findByLabelText("Subject");
}

/** The sender of the workflow's send step, in that step's panel. */
async function fromField() {
  await openNode(/^Step \d+\. Send email\. /);
  return screen.findByLabelText("From");
}

/** Fills in a new workflow's trigger event and its first step, each in its node's panel. */
async function fillFirstStep(
  user: ReturnType<typeof userEvent.setup>,
  fields: { event: string; from: string; subject: string; body: string },
) {
  await openTrigger();
  await user.type(screen.getByLabelText("Event name"), fields.event);
  await openStep(1);
  await user.type(screen.getByLabelText("From"), fields.from);
  await user.type(screen.getByLabelText("Subject"), fields.subject);
  await user.type(screen.getByLabelText("Body"), fields.body);
}

/** Fills in a new workflow `id` on the new workflow page and creates it. */
async function create(user: ReturnType<typeof userEvent.setup>, id: string) {
  await user.type(await screen.findByLabelText("ID"), id);
  await user.type(screen.getByLabelText("Name"), "Onboarding");
  await fillFirstStep(user, {
    event: "user.created",
    from: "hi@example.test",
    subject: "Hello",
    body: "Welcome aboard.",
  });
  await user.click(screen.getByRole("button", { name: "Create workflow as v1" }));
}

describe("Creating a workflow", () => {
  it("creates v1 with the ID, name, trigger and first step, based on no version", async () => {
    const { client, save } = project();
    const view = open("/workflows/_new", client);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("ID"), "wf_onboard");
    await user.type(screen.getByLabelText("Name"), "Onboarding");
    await fillFirstStep(user, {
      event: "user.created",
      from: "hi@example.test",
      subject: "Hello",
      body: "Welcome aboard.",
    });
    expect(screen.getByText(/nothing runs or sends until a version is made live/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Create workflow as v1" }));

    expect(sent(save)).toEqual({
      id: "wf_onboard",
      name: "Onboarding",
      expectedLatestVersion: 0,
      definition: {
        trigger: { type: "event", event: "user.created" },
        steps: [
          {
            id: "send-email-1",
            type: "send_email",
            from: "hi@example.test",
            subject: "Hello",
            body: "Welcome aboard.",
          },
        ],
      },
    });
    expect(await screen.findByText(/Created v1 of/)).toBeInTheDocument();
    expect(view.location()).toBe("/workflows/wf_onboard/edit");
    expect((await client.getWorkflow(PROJECT.id, "wf_onboard")).liveVersion).toBeNull();
  });

  it("hints at the ID's format without stopping the save", async () => {
    const { client, save } = project();
    open("/workflows/_new", client);
    const user = userEvent.setup();
    const id = await screen.findByLabelText("ID");
    await user.type(id, "Bad ID");
    expect(id).toHaveAccessibleDescription(/The server accepts only these characters/);
    await user.click(screen.getByRole("button", { name: "Create workflow as v1" }));
    expect(save).toHaveBeenCalledOnce();
    // The server's issue goes next to the field.
    await waitFor(() => expect(id).toHaveAttribute("aria-invalid", "true"));
  });

  // ADR 0072: the subject is filled in as the body is.
  it("hints that the subject takes variables", async () => {
    open("/workflows/wf_welcome/edit");
    expect(await subjectField()).toHaveAccessibleDescription(
      /personalize the subject with Insert variable/,
    );
  });

  it("says an ID already taken is taken, and links to that workflow", async () => {
    const { client } = project();
    open("/workflows/_new", client);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("ID"), "wf_trial");
    await user.type(screen.getByLabelText("Name"), "Again");
    await fillFirstStep(user, { event: "e", from: "a@example.test", subject: "s", body: "b" });
    await user.click(screen.getByRole("button", { name: "Create workflow as v1" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/already exists/);
    expect(within(alert).getByText("wf_trial")).toHaveAttribute("data-author-text", "tinted");
    expect(within(alert).getByRole("link", { name: /Open wf_trial/ })).toHaveAttribute(
      "href",
      "/workflows/wf_trial",
    );
  });
});

describe("After creating a workflow", () => {
  it("says it was created only for the version created, not after loading a newer one", async () => {
    const { client } = project();
    open("/workflows/_new", client);
    const user = userEvent.setup();
    await create(user, "wf_onboard");
    expect(
      await screen.findByRole("status", { name: "Created v1 of this workflow" }),
    ).toBeVisible();
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_onboard",
      name: "Onboarding",
      definition: definition("user.created", "From the assistant"),
      expectedLatestVersion: 1,
    });
    const subject = await subjectField();
    await user.clear(subject);
    await user.type(subject, "Mine");
    await user.click(screen.getByRole("button", { name: "Save as v2" }));
    await user.click(await screen.findByRole("button", { name: "Discard my edits and load v2" }));
    await user.click(screen.getByRole("button", { name: "Discard and load v2" }));
    expect(await screen.findByText(/Editing v2, the latest version/)).toBeInTheDocument();
    expect(screen.queryByText(/Created v1/)).toBeNull();
  });

  it("takes no edits while the new workflow is being created", async () => {
    const { client, save } = project();
    const pending = deferred<SavedWorkflow>();
    save.mockReturnValueOnce(pending.promise);
    open("/workflows/_new", client);
    await create(userEvent.setup(), "wf_onboard");
    expect(screen.getByLabelText("Subject")).toBeDisabled();
    pending.resolve(await client.saveWorkflow(PROJECT.id, sent(save)));
    expect(
      await screen.findByRole("status", { name: "Created v1 of this workflow" }),
    ).toBeVisible();
    // The created workflow's editor is a new page, with no node selected yet.
    expect(await subjectField()).toBeEnabled();
  });

  it("does not open the new workflow when it is created after the page was left", async () => {
    const { client, save } = project();
    const pending = deferred<SavedWorkflow>();
    save.mockReturnValueOnce(pending.promise);
    const view = open("/workflows/_new", client);
    const user = userEvent.setup();
    await create(user, "wf_onboard");
    expect(save).toHaveBeenCalled();
    await user.click(screen.getByRole("link", { name: "Workflows" }));
    const leave = await screen.findByRole("button", { name: "Leave without saving" });
    const created = await client.saveWorkflow(PROJECT.id, sent(save));
    await leaveThenAnswer(
      view,
      screen.getByLabelText("Name"),
      () => leave.click(),
      () => pending.resolve(created),
    );
    expect(view.location()).toBe("/workflows");
  });

  it("says an identical workflow already there was not created", async () => {
    const { client, save } = project();
    // As the server answers a create that matches a workflow at v2: that workflow, unchanged.
    save.mockResolvedValueOnce({
      ...(await client.getWorkflow(PROJECT.id, "wf_trial")),
      id: "wf_onboard",
      latestVersion: 2,
      warnings: [],
    } as SavedWorkflow);
    const view = open("/workflows/_new", client);
    await create(userEvent.setup(), "wf_onboard");
    expect(await screen.findByRole("alert")).toHaveTextContent(/already exists/);
    expect(view.location()).toBe("/workflows/_new");
  });
});

describe("Editing a workflow", () => {
  it("says which version it edits and which is live", async () => {
    open("/workflows/wf_welcome/edit");
    expect(await screen.findByText(/Editing v3, the latest version\. v2 is live\./)).toBeVisible();
  });

  it("has nothing to save until something changes, and again once it is changed back", async () => {
    open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    const subject = await subjectField();
    expect(screen.getByRole("button", { name: "No changes to save" })).toBeDisabled();
    await user.type(subject, "!");
    expect(screen.getByRole("button", { name: "Save as v4" })).toBeEnabled();
    await user.type(subject, "{Backspace}");
    expect(screen.getByRole("button", { name: "No changes to save" })).toBeDisabled();
  });

  it("chooses the project's saved audience by name and reopens a scheduled email draft", async () => {
    const { client, save } = project();
    const audience = await client.createAudience(PROJECT.id, {
      name: "Japan",
      idempotencyKey: "create-japan",
      condition: { attribute: "location", operator: "equals", value: "japan" },
    });
    const view = open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await openTrigger();
    await user.selectOptions(screen.getByLabelText("Start workflow"), "once");
    await user.selectOptions(
      await screen.findByLabelText("Saved audience"),
      await screen.findByRole("option", { name: "Japan" }),
    );
    fireEvent.change(screen.getByLabelText("Local date and time"), {
      target: { value: "2026-12-10T09:30" },
    });
    await user.clear(screen.getByLabelText("Time zone"));
    await user.type(screen.getByLabelText("Time zone"), "Asia/Tokyo");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toBeVisible();
    expect(sent(save).definition.trigger).toEqual({
      type: "once",
      at: "2026-12-10T09:30",
      timezone: "Asia/Tokyo",
      recipients: { inAudience: audience.id },
    });
    await view.navigate("/workflows");
    await view.navigate("/workflows/wf_welcome/edit");
    await openTrigger();
    expect(await screen.findByLabelText("Saved audience")).toHaveValue(audience.id);
    expect(screen.getByLabelText("Time zone")).toHaveValue("Asia/Tokyo");
  });

  it("saves a branch as a new draft and reads both paths after reopening the editor", async () => {
    const { client, save } = project();
    const view = open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add a step after the trigger" }));
    await user.click(screen.getByRole("button", { name: "If/Else" }));
    await user.click(screen.getByRole("button", { name: "Keep existing steps on Yes" }));
    await user.type(await screen.findByRole("textbox", { name: "Attribute" }), "company");
    await user.click(screen.getByRole("button", { name: "Add a step on the No path of step 1" }));
    await user.click(screen.getByRole("button", { name: "Exit" }));
    await user.click(screen.getByRole("button", { name: "Save as v4" }));

    expect(await screen.findByRole("status", { name: "Saved as v4" })).toHaveTextContent(
      "v2 is still live; v4 is not live.",
    );
    const saved = sent(save).definition;
    expect(saved.graph).toMatchObject({
      entryStepId: "if-else-1",
      transitions: { "if-else-1": { yes: expect.any(String), no: "exit-1" } },
    });
    await view.navigate("/workflows");
    await view.navigate("/workflows/wf_welcome/edit");
    const branch = await screen.findByRole("button", { name: /^Step 1\. If\/Else\./ });
    expect(branch).toHaveAccessibleDescription(/Yes: step \d+.*No: step \d+/);
    expect(await screen.findByRole("button", { name: "No changes to save" })).toBeDisabled();
  });

  it("saves an edited field as a new version, based on the latest, and leaves the live one", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await user.clear(subject);
    await user.type(subject, "Welcome, again");
    expect(screen.getByText(/Saving never changes what is live: v2 stays live/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save as v4" }));

    expect(sent(save).expectedLatestVersion).toBe(3);
    const result = await screen.findByRole("status", { name: "Saved as v4" });
    expect(result).toHaveTextContent("v2 is still live; v4 is not live.");
    expect(
      within(result).getByRole("link", { name: "Review v4 and make it live" }),
    ).toHaveAttribute("href", "/workflows/wf_welcome");
    const workflow = await client.getWorkflow(PROJECT.id, "wf_welcome");
    expect([workflow.latestVersion, workflow.liveVersion]).toEqual([4, 2]);
    // The next save is based on the version just saved.
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: "Save as v5" }));
    await waitFor(() => expect(sent(save, 1).expectedLatestVersion).toBe(4));
  });

  it("says a version it replaces as the latest loses its pending approval", async () => {
    const { client } = project([
      { ...WELCOME, pendingApproval: { requestedAt: T0, expiresAt: T0 } },
    ]);
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toHaveTextContent(
      "The approval pending for v3 does not cover v4.",
    );
  });

  it("renames without a new version", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Welcome flow");
    await user.click(screen.getByRole("button", { name: "Save name (no new version)" }));
    expect(sent(save)).toMatchObject({ name: "Welcome flow", expectedLatestVersion: 3 });
    expect(await screen.findByRole("status", { name: "Name saved" })).toHaveTextContent(
      "No new version: v3 is still the latest.",
    );
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).name).toBe("Welcome flow");
  });

  it("says there was nothing to save when the server finds the same version", async () => {
    const { client, save } = project();
    // As the server does for a sender domain spelled in capitals: the same version.
    save.mockImplementation(async (projectId, input) => {
      const { pendingApproval: _pending, ...workflow } = await client.getWorkflow(
        projectId,
        input.id,
      );
      return { ...workflow, warnings: [] };
    });
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const from = await fromField();
    await user.clear(from);
    await user.type(from, "HELLO@EXAMPLE.TEST");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("status", { name: "No changes to save" })).toHaveTextContent(
      "the server found this the same as v3",
    );
    expect(screen.getByLabelText("From")).toHaveValue("hello@example.test");
  });

  it("says the name was saved when the server finds the steps the same as the latest", async () => {
    const { client, save } = project();
    // The server saves the name, and finds a sender in capitals the same as v3's.
    save.mockImplementation(async (projectId, input) => {
      const { pendingApproval: _pending, ...workflow } = await client.getWorkflow(
        projectId,
        input.id,
      );
      return { ...workflow, name: input.name, warnings: [] };
    });
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Welcome flow");
    const from = await fromField();
    await user.clear(from);
    await user.type(from, "HELLO@EXAMPLE.TEST");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("status", { name: "Name saved" })).toBeInTheDocument();
  });

  it("keeps a rename made since the page loaded when the person did not rename", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    // The assistant renames the workflow, which makes no version.
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Renamed by the assistant",
      definition: definition("signup.completed", "Welcome v3"),
      expectedLatestVersion: 3,
    });
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toBeInTheDocument();
    expect(sent(save, 1)).toMatchObject({ name: "Renamed by the assistant" });
    expect(screen.getByLabelText("Name")).toHaveValue("Renamed by the assistant");
  });

  it("does not overwrite a rename made since the page loaded with another name", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Name");
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Renamed by the assistant",
      definition: definition("signup.completed", "Welcome v3"),
      expectedLatestVersion: 3,
    });
    await user.clear(name);
    await user.type(name, "Mine");
    await user.click(screen.getByRole("button", { name: "Save name (no new version)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not saved: the workflow was renamed while you were editing",
    );
    expect(save).toHaveBeenCalledOnce();
    expect(name).toHaveValue("Mine");
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).name).toBe(
      "Renamed by the assistant",
    );

    await user.click(
      screen.getByRole("button", { name: "Discard my edits and load the workflow as it is now" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Discard and load the workflow as it is now" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Name")).toHaveValue("Renamed by the assistant"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends one save at a time", async () => {
    const { client, save } = project();
    const pending = deferred<SavedWorkflow>();
    save.mockReturnValueOnce(pending.promise);
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    const form = screen.getByRole("button", { name: "Save as v4" }).closest("form")!;
    // Each save starts by reading the workflow's name again.
    const read = vi.spyOn(client, "getWorkflow");
    fireEvent.submit(form);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(read).toHaveBeenCalledOnce();
    pending.resolve(await client.saveWorkflow(PROJECT.id, sent(save)));
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toBeInTheDocument();
  });

  it("keeps edits made while the save was on its way", async () => {
    const { client, save } = project();
    const pending = deferred<SavedWorkflow>();
    save.mockReturnValueOnce(pending.promise);
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    await user.type(subject, "?");
    pending.resolve(await client.saveWorkflow(PROJECT.id, sent(save)));
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toBeInTheDocument();
    expect(subject).toHaveValue("Welcome v3!?");
    expect(screen.getByRole("button", { name: "Save as v5" })).toBeEnabled();
  });

  it("keeps a rename made by someone else when the person edits while saving", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Renamed by the assistant",
      definition: definition("signup.completed", "Welcome v3"),
      expectedLatestVersion: 3,
    });
    const pending = deferred<SavedWorkflow>();
    save.mockReturnValueOnce(pending.promise);
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await user.type(subject, "?");
    pending.resolve(await client.saveWorkflow(PROJECT.id, sent(save, 1)));
    await screen.findByRole("status", { name: "Saved as v4" });
    expect(screen.getByLabelText("Name")).toHaveValue("Renamed by the assistant");
    expect(screen.getByRole("button", { name: "Save as v5" })).toBeEnabled();
  });

  it("changes the trigger event, and adds, moves and removes steps", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await openTrigger();
    const event = await screen.findByLabelText("Event name");
    await user.clear(event);
    await user.type(event, "signup.verified");
    await user.click(screen.getByRole("button", { name: "Add a step after step 2" }));
    await user.click(screen.getByRole("button", { name: "Exit" }));
    // The new step is selected, so Move up is its own.
    await user.click(screen.getByRole("button", { name: "Move up" }));
    await openStep(1);
    await user.click(screen.getByRole("button", { name: "Remove step" }));
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(sent(save).definition).toEqual({
      trigger: { type: "event", event: "signup.verified" },
      steps: [
        { id: "exit-1", type: "exit" },
        expect.objectContaining({ id: "send", type: "send_email" }),
      ],
    });
  });

  it("does not give a new step the ID of a step of the live version", async () => {
    const live = definition("signup.completed", "Welcome v2");
    const withExit = { ...live, steps: [...live.steps, { id: "exit-1", type: "exit" as const }] };
    const [v1, , v3] = WELCOME.versions;
    const { client, save } = project([
      { ...WELCOME, versions: [v1!, { createdAt: T0, definition: withExit }, v3!] },
    ]);
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add a step after step 2" }));
    await user.click(screen.getByRole("button", { name: "Exit" }));
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(sent(save).definition.steps.at(-1)).toEqual({ id: "exit-2", type: "exit" });
  });

  // ADR 0054: editing another field of a send step keeps its html as it is.
  it("keeps a send step's html when another field is edited and saved", async () => {
    const html = '<p style="color: red">Hi.</p>\n<a href="https://shop.example.test">Shop</a>';
    const base = definition("signup.completed", "Welcome v3");
    const withHtml = {
      ...base,
      steps: base.steps.map((step) => (step.type === "send_email" ? { ...step, html } : step)),
    };
    const { client, save } = project([
      {
        ...WELCOME,
        versions: [...WELCOME.versions.slice(0, 2), { createdAt: T0, definition: withHtml }],
      },
    ]);
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    expect(screen.getByLabelText("HTML body")).toHaveValue(html);
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(sent(save).definition.steps.at(-1)).toEqual({
      id: "send",
      type: "send_email",
      from: "hello@example.test",
      subject: "Welcome v3!",
      body: "Hi.",
      html,
    });
  });

  it("keeps a step and fields it does not know when it saves", async () => {
    const unknown = { id: "sms", type: "send_sms", to: "+1", nested: { keep: true } };
    const base = definition("signup.completed", "Welcome v3");
    const odd = {
      ...base,
      future: "kept",
      steps: [...base.steps, unknown],
    } as unknown as FakeWorkflow["versions"][number]["definition"];
    const { client, save } = project([
      {
        ...WELCOME,
        versions: [...WELCOME.versions.slice(0, 2), { createdAt: T0, definition: odd }],
      },
    ]);
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    const saved = sent(save).definition as unknown as Record<string, unknown>;
    expect(saved.future).toBe("kept");
    expect((saved.steps as unknown[]).at(-1)).toEqual(unknown);
  });

  it("puts the server's issues next to their fields, and says nothing was saved", async () => {
    const { client } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await user.clear(subject);
    await user.clear(screen.getByLabelText("Name"));
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not saved: the server found 2 problems");
    await waitFor(() => expect(alert).toHaveFocus());
    expect(subject).toHaveAttribute("aria-invalid", "true");
    expect(subject).toHaveAccessibleDescription(/expected string/);
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).latestVersion).toBe(3);
  });

  it("routes a one-line issue from the server to the subject", async () => {
    const { client, save } = project();
    save.mockRejectedValueOnce(
      Object.assign(new Error("invalid input"), {
        code: "validation_error",
        body: {
          error: {
            code: "validation_error",
            message: "invalid input",
            issues: [{ path: "definition.steps.1.subject", message: "must be one line" }],
          },
        },
      }),
    );
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    await waitFor(() => expect(subject).toHaveAccessibleDescription(/must be one line/));
  });

  it("keeps the edits when a newer version was saved meanwhile, and overwrites nothing", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    // The assistant saves v4 while the page is open.
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Welcome series",
      definition: definition("signup.completed", "From the assistant"),
      expectedLatestVersion: 3,
    });
    await user.clear(subject);
    await user.type(subject, "Mine");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not saved: v4 was saved while you were editing");
    expect(sent(save, 1).expectedLatestVersion).toBe(3);
    expect(subject).toHaveValue("Mine");
    expect((await client.getWorkflow(PROJECT.id, "wf_welcome")).latestVersion).toBe(4);
    expect(within(alert).getByRole("link", { name: /View v4/ })).toHaveAttribute(
      "target",
      "_blank",
    );

    await user.click(within(alert).getByRole("button", { name: "Discard my edits and load v4" }));
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(subject).toHaveValue("Mine");
    await user.click(screen.getByRole("button", { name: "Discard my edits and load v4" }));
    await user.click(screen.getByRole("button", { name: "Discard and load v4" }));
    expect(await screen.findByText(/Editing v4, the latest version/)).toBeInTheDocument();
    expect(await subjectField()).toHaveValue("From the assistant");
  });

  it("lets a member save", async () => {
    const { client, save } = project();
    renderAt("/workflows/wf_welcome/edit", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: client,
    });
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toBeInTheDocument();
    expect(save).toHaveBeenCalledOnce();
  });

  it("lists an issue about a field the page does not show", async () => {
    const { client, save } = project();
    save.mockRejectedValueOnce(
      new ProjectError("validation_error", { issues: [{ path: "id", message: "Bad ID" }] }),
    );
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("listitem")).toHaveTextContent("id: Bad ID");
    expect(within(alert).getByText("id")).toHaveAttribute("data-author-text", "tinted");
  });

  it("lists an issue about the whole input as (input)", async () => {
    const { client, save } = project();
    save.mockRejectedValueOnce(
      new ProjectError("validation_error", { issues: [{ path: "", message: "Bad input" }] }),
    );
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("listitem")).toHaveTextContent("(input): Bad input");
  });

  it.each([
    ["forbidden", /your role in this workspace may have changed/],
    ["not_found", /you may no longer be in this workspace/],
  ] as const)("explains %s and reads the workspaces again", async (code, message) => {
    const { client, save } = project();
    save.mockRejectedValueOnce(new ProjectError(code));
    const workspaces = withProject();
    const listWorkspaces = vi.spyOn(workspaces, "listWorkspaces");
    renderAt("/workflows/wf_welcome/edit", { workspaces, project: client });
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    const reads = listWorkspaces.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    await waitFor(() => expect(listWorkspaces.mock.calls.length).toBeGreaterThan(reads));
  });

  it("says the session ended, then that it has not once the session is found valid", async () => {
    const { client, save } = project();
    save.mockRejectedValueOnce(new ProjectError("unauthorized"));
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toHaveTextContent(STILL_SIGNED_IN));
    expect(alert).not.toHaveTextContent(SESSION_ENDED);
  });

  it("says a save the server failed may have been written", async () => {
    const { client, save } = project();
    save.mockRejectedValueOnce(new ProjectError("internal_error"));
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/could not tell whether they were saved/);
    expect(alert).not.toHaveTextContent(/could not reach the server/);
  });

  it("says a failed save may not have been written", async () => {
    const { client, save } = project();
    save.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/may not have been saved/);
  });
});

describe("Editing in the chain of nodes", () => {
  it("keeps the save bar with a node's panel open, after the steps in the document", async () => {
    open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    const panel = screen.getByRole("region", { name: "Step 2: Send email" });
    const save = screen.getByRole("button", { name: "Save as v4" });
    expect(save).toBeEnabled();
    expect(save.closest(".save-bar")).toHaveAttribute("data-pinned");
    expect(panel.contains(save)).toBe(false);
    expect(panel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the workflow" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("tells the flow how tall the pinned save bar is, so a panel beside the chain ends above it", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("save-bar") ? 120 : 0;
    });
    open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    const subject = await subjectField();
    const form = subject.closest("form")!;
    // Nothing to save: the bar is not pinned, and takes none of the viewport.
    expect(form.style.getPropertyValue("--flow-below")).toBe("0px");
    await user.type(subject, "!");
    expect(form.style.getPropertyValue("--flow-below")).toBe("120px");
    await user.type(subject, "{Backspace}");
    expect(form.style.getPropertyValue("--flow-below")).toBe("0px");
    // jsdom lays nothing out, so the rules are read from the style sheet; browsers measure them.
    // The height in view takes it off, and the panel and the summary in its place keep to it.
    expect(componentsCss).toMatch(/--flow-in-view:[^;]*- var\(--flow-below, 0px\)/);
    for (const rule of ["flow-panel", "flow-summary"]) {
      expect(componentsCss).toMatch(
        new RegExp(`\\.${rule}\\s*\\{[^}]*max-height:\\s*var\\(--flow-in-view\\)`),
      );
    }
  });

  it("tells the flow again when the pinned save bar grows, as with a refused save's alert", async () => {
    let height = 120;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("save-bar") ? height : 0;
    });
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    const subject = await subjectField();
    const form = subject.closest("form")!;
    await user.type(subject, "!");
    expect(form.style.getPropertyValue("--flow-below")).toBe("120px");
    height = 200;
    act(() => resized.at(-1)!());
    expect(form.style.getPropertyValue("--flow-below")).toBe("200px");
  });

  it("sends on save the definition the chain shows, after an insert, an edit, a move, a removal and an Undo", async () => {
    const { client, save } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    // Insert a condition between the delay and the send step, and fill it in.
    await user.click(await screen.findByRole("button", { name: "Add a step after step 1" }));
    await user.click(screen.getByRole("button", { name: "Condition" }));
    await user.type(screen.getByLabelText("Attribute"), "plan");
    // Move the delay under it, remove the send step, and take that back.
    await openStep(1);
    await user.click(screen.getByRole("button", { name: "Move down" }));
    await openStep(3);
    await user.click(screen.getByRole("button", { name: "Remove step" }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await user.type(await subjectField(), "!");

    const shown = screen
      .getAllByRole("listitem")
      .filter((item) => item.dataset.stepId !== undefined)
      .map((item) => [item.dataset.stepId, item.dataset.stepType]);
    expect(shown).toEqual([
      ["condition-1", "condition"],
      ["wait", "delay"],
      ["send", "send_email"],
    ]);
    expect(
      screen.getByRole("button", { name: /^Step 1\. Condition\. If plan has a value/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Step 3. Send email. Welcome v3!" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(sent(save).definition).toEqual({
      trigger: { type: "event", event: "signup.completed" },
      steps: [
        { id: "condition-1", type: "condition", attribute: "plan", operator: "exists" },
        { id: "wait", type: "delay", seconds: 86_400 },
        {
          id: "send",
          type: "send_email",
          from: "hello@example.test",
          subject: "Welcome v3!",
          body: "Hi.",
        },
      ],
    });
    expect(await screen.findByRole("status", { name: "Saved as v4" })).toBeInTheDocument();
  });

  it("flags what differs from the version the edit is based on, and nothing once it is saved", async () => {
    open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Add a step after step 2" }));
    await user.click(screen.getByRole("button", { name: "Exit" }));
    const flags = () =>
      [...document.querySelectorAll(".flow-node-flag")].map((flag) => flag.textContent);
    expect(flags()).toEqual(["Edited", "New"]);
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    await screen.findByRole("status", { name: "Saved as v4" });
    expect(flags()).toEqual([]);
    // The next edit is compared with the version just saved.
    await user.type(await subjectField(), "?");
    expect(flags()).toEqual(["Edited"]);
  });

  it("puts no flag on the steps of a workflow not saved yet", async () => {
    open("/workflows/_new");
    const user = userEvent.setup();
    await screen.findByLabelText("ID");
    await fillFirstStep(user, { event: "e", from: "a@example.test", subject: "s", body: "b" });
    await user.click(screen.getByRole("button", { name: "Add a step after step 1" }));
    await user.click(screen.getByRole("button", { name: "Delay" }));
    expect(document.querySelector(".flow-node-flag")).toBeNull();
  });

  it("marks the node of a refused save's issue, and lists it in the summary once the panel is closed", async () => {
    const { client } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await user.clear(subject);
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    await screen.findByRole("alert");
    const node = screen.getByRole("button", { name: "Step 2. Send email. No subject" });
    await waitFor(() => expect(node).toHaveAccessibleDescription(/1 issue .*expected string/));
    await user.click(screen.getByRole("button", { name: "Close step 2" }));
    const summary = screen.getByRole("group", { name: "Summary of these steps" });
    await user.click(within(summary).getByRole("button", { name: /^Step 2: / }));
    expect(screen.getByLabelText("Subject")).toHaveAttribute("aria-invalid", "true");
  });

  it("keeps the open panel and its edits through a conflict", async () => {
    const { client } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    const subject = await subjectField();
    await client.saveWorkflow(PROJECT.id, {
      id: "wf_welcome",
      name: "Welcome series",
      definition: definition("signup.completed", "From the assistant"),
      expectedLatestVersion: 3,
    });
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not saved: v4 was saved");
    expect(screen.getByRole("region", { name: "Step 2: Send email" })).toBeInTheDocument();
    expect(screen.getByLabelText("Subject")).toHaveValue("Welcome v3!");
    expect(screen.getByRole("button", { name: "Discard my edits and load v4" })).toBeEnabled();
  });

  it("shows the workflow's ID in the header as tinted author text, not as a boxed chip", async () => {
    open("/workflows/wf_welcome/edit");
    const context = await screen.findByText(/Editing v3, the latest version/);
    const id = within(context.parentElement!).getByText("wf_welcome");
    expect(id).toHaveAttribute("data-author-text", "tinted");
    expect(id.tagName).toBe("BDI");
    expect(document.querySelector("main code, form code")).toBeNull();
  });
});

describe("Unsaved edits", () => {
  it("asks before leaving for another page, and stays on request", async () => {
    const view = open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("link", { name: "Workflows" }));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("You have edits that are not saved");
    const stay = within(banner).getByRole("button", { name: "Stay on this page" });
    await waitFor(() => expect(stay).toHaveFocus());
    await user.click(stay);
    expect(view.location()).toBe("/workflows/wf_welcome/edit");
    expect(await subjectField()).toHaveValue("Welcome v3!");

    await user.click(screen.getByRole("link", { name: "Workflows" }));
    await user.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(view.location()).toBe("/workflows"));
  });

  it("asks before switching workspace, which would drop the edits", async () => {
    const { client } = project();
    renderAt("/workflows/wf_welcome/edit", {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve([TEST_WORKSPACE, { ...TEST_WORKSPACE, id: "ws_2", name: "Side" }]),
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: client,
    });
    const user = userEvent.setup();
    const subject = await subjectField();
    await user.type(subject, "!");
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Switch workspace and lose them?");
    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(screen.getByRole("button", { name: /Acme/, expanded: true })).toBeInTheDocument();
    // Closed and opened again, the switcher has forgotten the question.
    await user.click(screen.getByRole("button", { name: "Side" }));
    await user.click(screen.getByRole("button", { name: /Acme/, expanded: true }));
    await user.click(screen.getByRole("button", { name: /Acme/, expanded: false }));
    expect(screen.queryByText(/Switch workspace and lose them/)).toBeNull();
    expect(subject).toHaveValue("Welcome v3!");

    await user.click(screen.getByRole("button", { name: "Side" }));
    await user.click(await screen.findByRole("button", { name: "Switch without saving" }));
    expect(
      await screen.findByRole("button", { name: /Side/, expanded: false }),
    ).toBeInTheDocument();
  });

  it("stays when Escape is pressed on the question", async () => {
    const view = open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("link", { name: "Workflows" }));
    const stay = await screen.findByRole("button", { name: "Stay on this page" });
    await waitFor(() => expect(stay).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(view.location()).toBe("/workflows/wf_welcome/edit");
  });

  it("leaves without asking when nothing changed or once it is saved", async () => {
    const view = open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    await user.type(await subjectField(), "!");
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    await screen.findByRole("status", { name: "Saved as v4" });
    await user.click(screen.getByRole("link", { name: "Workflows" }));
    await waitFor(() => expect(view.location()).toBe("/workflows"));
  });

  it("asks the browser to warn before the tab closes while edits are not saved", async () => {
    open("/workflows/wf_welcome/edit");
    const user = userEvent.setup();
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await subjectField();
    expect(unload()).toBe(false);
    await user.type(await subjectField(), "!");
    expect(unload()).toBe(true);
  });
});

describe("The way in", () => {
  it("edits and saves a draft from the Workflow tab without a separate edit action", async () => {
    const view = open("/workflows");
    const user = userEvent.setup();
    expect(await screen.findByRole("link", { name: "New workflow" })).toHaveAttribute(
      "href",
      "/workflows/_new",
    );
    await view.navigate("/workflows/wf_welcome");
    const tab = await screen.findByRole("tab", { name: "Workflow" });
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
    await user.click(tab);
    expect(await screen.findByRole("toolbar", { name: "Diagram" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "List" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Summary" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Trigger\. / }));
    const event = screen.getByRole("textbox", { name: "Event name" });
    await user.clear(event);
    await user.type(event, "project.created");
    expect(event).toHaveValue("project.created");
    await user.click(await screen.findByRole("button", { name: /Add a step after the trigger/ }));
    await user.click(screen.getByRole("button", { name: "Wait 1 day" }));
    await user.click(screen.getByRole("button", { name: /save as v/i }));
    expect(await screen.findByText("Saved as v4")).toBeInTheDocument();
    expect(screen.getByText(/v2 is still live; v4 is not live/)).toBeInTheDocument();
    expect(view.location()).toBe("/workflows/wf_welcome?tab=steps");
  });

  it("keeps diagram edits when inspecting a saved version or switching tabs", async () => {
    open("/workflows/wf_welcome?tab=steps");
    const user = userEvent.setup();
    const node = () => screen.findByRole("button", { name: /^Step 2\. / });
    await user.click(await node());
    const subject = await screen.findByRole("textbox", { name: "Subject" });
    await user.type(subject, " draft");
    expect(await screen.findByRole("button", { name: "Save as v4" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "View saved version" }));
    expect(await screen.findByRole("list", { name: "Steps of version 3" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit latest draft" }));
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveValue("Welcome v3 draft");
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await user.click(screen.getByRole("tab", { name: "Workflow" }));
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveValue("Welcome v3 draft");
  });

  it("shows the unsaved draft warning when leaving from another tab", async () => {
    const view = open("/workflows/wf_welcome?tab=steps");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Step 2\. / }));
    await user.type(await screen.findByRole("textbox", { name: "Subject" }), " draft");
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    const nav = screen.getByRole("navigation", { name: "Main" });
    await user.click(within(nav).getByRole("link", { name: "Workflows" }));
    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent("You have edits that are not saved.");
    await user.click(within(warning).getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(view.location()).toBe("/workflows"));
  });

  it("shows a workflow the project does not have as not found", async () => {
    open("/workflows/wf_missing/edit");
    expect(await screen.findByRole("heading", { name: "Workflow not found" })).toBeInTheDocument();
  });
});

it.each(["HTML", "Preview"])(
  "opens and focuses the invalid plain-text body from %s",
  async (view) => {
    const { client } = project();
    open("/workflows/wf_welcome/edit", client);
    const user = userEvent.setup();
    await subjectField();
    await user.clear(screen.getByLabelText("Body"));
    await user.click(screen.getByRole("button", { name: "HTML" }));
    await user.click(screen.getByRole("button", { name: "Save as v4" }));
    expect(await screen.findByRole("alert")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: view }));
    const jump = screen.getByRole("button", { name: /^Step 2: .*expected string/ });
    jump.focus();
    await user.keyboard("{Enter}");
    const body = screen.getByRole("textbox", { name: "Body" });
    expect(body).toHaveFocus();
    expect(body).toHaveAttribute("aria-invalid", "true");
    expect(body).toHaveAccessibleDescription(/expected string/);
  },
);
