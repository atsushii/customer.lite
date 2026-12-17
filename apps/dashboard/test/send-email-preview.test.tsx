// SPDX-License-Identifier: AGPL-3.0-only
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeProjectClient,
  ProjectError,
  type FakeWorkflow,
} from "../src/project/fake-project-client";
import type { Customer, EmailPreviewInput, TrackedEvent } from "../src/project/project-client";
// Read as text: vitest.config.ts keeps this stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import { EMAIL_FRAME_PATH } from "../src/ui/email-frame-path";
import { StepContent } from "../src/workflows/step-views";
import { deferred, renderAt } from "./render";
import { DAY, PROJECT, T0, withProject } from "./workflow-fixtures";

// A send step's preview in the editor (ADR 0072; DESIGN.md, "Workflow editor"): the email as one
// customer would get it, from `emails.preview` (faked here), for a sample customer or a real one
// found by ID or email, with its variables, its problems, and its HTML only in a sandboxed frame.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const STEP = {
  id: "send",
  type: "send_email",
  from: "hello@example.test",
  subject: 'Hi {{ customer.first_name | default: "there" }}',
  body: "Your plan: {{ customer.plan }}. Source: {{ event.source }}.",
  html: "<p>Hi {{ customer.first_name }}</p>",
} as const;

function workflow(step: Record<string, unknown> = STEP): FakeWorkflow {
  return {
    id: "wf_welcome",
    name: "Welcome",
    status: "draft",
    liveVersion: null,
    versions: [
      {
        createdAt: T0,
        definition: {
          trigger: { type: "event", event: "signup.completed" },
          steps: [step as never],
        },
      },
    ],
  };
}

const ADA: Customer = {
  id: "user_ada",
  email: "ada@example.test",
  attributes: { first_name: "Ada", plan: "pro" },
  unsubscribed: false,
  unsubscribedAt: null,
  createdAt: T0,
  updatedAt: T0,
};

const SIGNUP: TrackedEvent = {
  id: "evt_signup",
  customerId: ADA.id,
  name: "signup.completed",
  properties: { source: "ads" },
  propertiesOmitted: false,
  receivedAt: T0 + DAY,
};

const OTHER: TrackedEvent = { ...SIGNUP, id: "evt_other", name: "file.uploaded" };

function project(step?: Record<string, unknown>) {
  const client = createFakeProjectClient({
    workflows: { [PROJECT.id]: [workflow(step)] },
    customers: { [PROJECT.id]: [ADA] },
    events: { [PROJECT.id]: [SIGNUP, OTHER] },
    now: () => T0,
  });
  const preview = vi.spyOn(client, "previewEmail");
  return { client, preview };
}

/** Opens the editor on the send step's panel, with Preview chosen. */
async function openPreview(step?: Record<string, unknown>, setup = project(step)) {
  renderAt("/workflows/wf_welcome/edit", { workspaces: withProject(), project: setup.client });
  fireEvent.click(await screen.findByRole("button", { name: /^Step 1\. Send email\. / }));
  fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
  return setup;
}

const lastInput = (preview: { mock: { calls: unknown[][] } }) =>
  preview.mock.calls.at(-1)?.[1] as EmailPreviewInput;

/** The header's value of `term`: From, To or Subject. */
function header(term: string) {
  const dt = screen.getByText(term, { selector: "dt" });
  return dt.nextElementSibling as HTMLElement;
}

describe("a send step's preview", () => {
  it("identifies a preview from editable content as a draft", async () => {
    await openPreview();
    expect(screen.getByRole("heading", { name: "Draft email preview" })).toBeVisible();
  });

  it("previews the version and step pinned by a historical link after another draft was saved", async () => {
    const historical = workflow({
      ...STEP,
      subject: "Subject from the pinned version",
      html: "<p>{{ firstName }}</p>",
    });
    const later = workflow({ ...STEP, subject: "Subject from a later draft" });
    const nextVersion: FakeWorkflow["versions"][number] = {
      ...later.versions[0]!,
      definition: {
        ...later.versions[0]!.definition,
        trigger: { type: "event", event: OTHER.name },
      },
    };
    const client = createFakeProjectClient({
      workflows: { [PROJECT.id]: [{ ...later, versions: [...historical.versions, nextVersion] }] },
      customers: { [PROJECT.id]: [ADA] },
      events: { [PROJECT.id]: [SIGNUP, OTHER] },
      now: () => T0,
    });
    const preview = vi.spyOn(client, "previewEmail");
    renderAt("/workflows/wf_welcome?version=1&step=send", {
      workspaces: withProject(),
      project: client,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    expect(
      await screen.findByRole("heading", { name: "Reconstructed preview of v1" }),
    ).toBeVisible();
    expect(screen.getByText("Preview generated with the current sample data.")).toBeVisible();
    await waitFor(() =>
      expect(header("Rendered subject")).toHaveTextContent("Subject from the pinned version"),
    );
    expect(await screen.findByText("These tags appear as written in this preview.")).toBeVisible();
    expect(within(screen.getByRole("list", { name: "Problems" })).queryByRole("button")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "A customer" }));
    await user.type(screen.getByLabelText("Customer ID or email"), "user_ada{Enter}");
    await waitFor(() =>
      expect(lastInput(preview)).toMatchObject({ customerId: ADA.id, eventId: SIGNUP.id }),
    );
    expect(
      screen.getByText("Preview generated with current customer and event data."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Saved content" }));
    expect(screen.queryByLabelText("Subject")).toBeNull();
  });

  it("is a choice beside the fields, which stay as they were", async () => {
    await openPreview();
    expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByLabelText("Subject")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Subject")).toHaveValue(STEP.subject);
  });

  it("fills the email in for a sample customer by default, with its header", async () => {
    const { preview } = await openPreview();
    expect(screen.getByRole("radio", { name: "A sample customer" })).toBeChecked();
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi there"));
    expect(header("From")).toHaveTextContent("hello@example.test");
    expect(header("To")).toHaveTextContent("sample@example.test");
    expect(lastInput(preview)).toEqual({
      includeLocations: true,
      content: { subject: STEP.subject, body: STEP.body, html: STEP.html },
      sample: { email: "sample@example.test", attributes: {}, event: {} },
    });
  });

  it("says how its variables were filled, the empty ones first, and that there are no problems", async () => {
    await openPreview();
    const status = await screen.findByText("No template errors. 3 variables: 3 empty.");
    expect(status.closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review variables" }));
    expect(screen.getByRole("heading", { name: "Variables" })).toHaveFocus();
    const list = screen.getByRole("list", { name: "Variables" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "customer.first_nameEmptySubjectHTML",
      "customer.planEmptyBody",
      "event.sourceEmptyBody",
    ]);
  });

  it("opens the second occurrence of a diagnostic in the body and keeps the preview choice", async () => {
    const tag = "{{ event.missing }}";
    const body = "Hi 📬\r\n" + tag + ", again\r\n" + tag;
    await openPreview({ ...STEP, body });
    await screen.findByText(/^No template errors\./);
    fireEvent.change(screen.getByLabelText("Attributes"), {
      target: { value: '{"first_name":"Ada"}' },
    });
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi Ada"));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Body occurrence 2 of event.missing" }),
    );
    const field = screen.getByLabelText("Body") as HTMLTextAreaElement;
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe(field.value.lastIndexOf(tag));
    expect(field.selectionEnd).toBe(field.value.length);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi Ada"));
    expect(header("Preview for")).toHaveTextContent("Sample customer");
  });

  it("selects the exact invalid HTML tag, or focuses the field for a whole-part problem", async () => {
    const tag = "{{ unknown.field }}";
    const html = "<p>" + tag + "</p>";
    const { preview } = await openPreview({ ...STEP, html });
    const problems = await screen.findByRole("list", { name: "Problems" });
    fireEvent.click(within(problems).getByRole("button"));
    const field = screen.getByLabelText("HTML body") as HTMLTextAreaElement;
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(tag);
    preview.mockResolvedValueOnce({
      subject: "",
      text: "",
      html: null,
      variables: [],
      problems: [{ part: "subject", tag: null, reason: "Too many variables" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Subject for Too many variables" }),
    );
    expect(screen.getByLabelText("Subject")).toHaveFocus();
  });
  it("fills the sample's attributes and event properties in as they are edited", async () => {
    const { preview } = await openPreview();
    await screen.findByText(/^No template errors\./);
    fireEvent.change(screen.getByLabelText("Attributes"), {
      target: { value: '{ "first_name": "Bo", "plan": "free" }' },
    });
    fireEvent.change(screen.getByLabelText("Event properties"), {
      target: { value: '{ "source": "mail" }' },
    });
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi Bo"));
    expect(lastInput(preview)).toMatchObject({
      sample: { attributes: { first_name: "Bo", plan: "free" }, event: { source: "mail" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    expect(screen.getByTestId("email-text")).toHaveTextContent("Your plan: free. Source: mail.");
    expect(
      await screen.findByText("No template errors. 3 variables, all filled."),
    ).toBeInTheDocument();
  });

  it("asks for a JSON object of flat values and sends nothing until it is one", async () => {
    const { preview } = await openPreview();
    await screen.findByText(/^No template errors\./);
    const calls = preview.mock.calls.length;
    for (const value of ["{ first_name: Bo }", "[1]", '{ "a": { "b": 1 } }']) {
      fireEvent.change(screen.getByLabelText("Attributes"), { target: { value } });
      expect(
        await screen.findByText(
          "Attributes must be a JSON object of strings, numbers, true, false or null.",
        ),
      ).toBeInTheDocument();
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(preview.mock.calls.length).toBe(calls);
    expect(screen.queryByText("Rendered subject", { selector: "dt" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Variables" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Attributes"), {
      target: { value: '{"first_name":"Bo"}' },
    });
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi Bo"));
  });

  it("loads the next page when newer customer events do not match the trigger", async () => {
    const { client } = await openPreview();
    const read = vi
      .spyOn(client, "listEvents")
      .mockResolvedValueOnce({ items: [{ ...SIGNUP, name: "other" }], nextCursor: "older" })
      .mockResolvedValueOnce({ items: [SIGNUP], nextCursor: null });
    fireEvent.click(screen.getByRole("radio", { name: "A customer" }));
    const query = screen.getByLabelText("Customer ID or email");
    fireEvent.change(query, { target: { value: ADA.id } });
    fireEvent.keyDown(query, { key: "Enter" });
    expect(await screen.findByLabelText("Event")).toHaveValue(SIGNUP.id);
    expect(read).toHaveBeenLastCalledWith(PROJECT.id, { customerId: ADA.id, cursor: "older" });
  });

  it("keeps newer typing when an older customer's events arrive and clears failed replacements", async () => {
    const { client } = await openPreview();
    const pending = deferred<Awaited<ReturnType<typeof client.listEvents>>>();
    const reading = vi.spyOn(client, "listEvents").mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("radio", { name: "A customer" }));
    const query = screen.getByLabelText("Customer ID or email");
    const enter = (value: string) => {
      fireEvent.change(query, { target: { value } });
      fireEvent.keyDown(query, { key: "Enter" });
    };
    enter(ADA.id);
    await waitFor(() => expect(reading).toHaveBeenCalled());
    fireEvent.change(query, { target: { value: "new" } });
    await act(async () => pending.resolve({ items: [SIGNUP], nextCursor: null }));
    expect(query).toHaveValue("new");
    expect(screen.queryByLabelText("Event")).toBeNull();
    enter(ADA.id);
    expect(await screen.findByLabelText("Event")).toHaveValue(SIGNUP.id);
    enter("missing");
    expect(
      await screen.findByText("No customer with that ID or email in this project."),
    ).toBeVisible();
    expect(screen.queryByText("Rendered subject", { selector: "dt" })).toBeNull();
  });

  it("names each problem's tag when the API returns the same reason for different tags", async () => {
    const setup = project();
    const tags = ["{{{ a }}}", "{{{ b }}}"];
    setup.preview.mockResolvedValue({
      subject: "",
      text: "",
      html: null,
      variables: [],
      problems: tags.map((tag) => ({ part: "body", tag, reason: "Triple braces" })),
    });
    renderAt("/workflows/wf_welcome/edit", { workspaces: withProject(), project: setup.client });
    fireEvent.click(await screen.findByRole("button", { name: /^Step 1\. Send email\. / }));
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    const list = await screen.findByRole("list", { name: "Problems" });
    for (const tag of tags) {
      expect(within(list).getByText(tag)).toBeVisible();
      expect(within(list).getByRole("button", { name: "Edit Body for " + tag })).toBeVisible();
    }
  });

  it("previews for a customer found by email, with their newest event of the trigger", async () => {
    const user = userEvent.setup();
    const { preview } = await openPreview();
    await user.click(screen.getByRole("radio", { name: "A customer" }));
    await user.type(screen.getByLabelText("Customer ID or email"), "ada@example.test{Enter}");
    await waitFor(() => expect(header("Event source")).toHaveTextContent(SIGNUP.id));
    const event = screen.getByLabelText("Event");
    expect(
      within(event)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([expect.stringMatching(/^signup\.completed, /), "No event"]);
    await waitFor(() =>
      expect(lastInput(preview)).toEqual({
        includeLocations: true,
        content: { subject: STEP.subject, body: STEP.body, html: STEP.html },
        customerId: "user_ada",
        eventId: "evt_signup",
      }),
    );
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi Ada"));
    expect(header("To")).toHaveTextContent("ada@example.test");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(header("Preview for")).toHaveTextContent(ADA.id));
    expect(screen.getByLabelText("Event")).toHaveValue(SIGNUP.id);
    // Enter found the customer: it did not save the workflow.
    expect(screen.queryByText(/^Saved as v2/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Event"), { target: { value: "" } });
    await waitFor(() =>
      expect(lastInput(preview)).toEqual({ ...lastInput(preview), eventId: undefined }),
    );
    expect(lastInput(preview)).not.toHaveProperty("eventId");
    await waitFor(() =>
      expect(header("Event source")).toHaveTextContent("No matching event selected"),
    );
    expect(header("Preview for")).toHaveTextContent(ADA.id);
  });

  it("keeps the sample chosen while a previous customer lookup is reading events", async () => {
    const user = userEvent.setup();
    const { client } = await openPreview();
    const pending = deferred<Awaited<ReturnType<typeof client.listEvents>>>();
    const reading = vi.spyOn(client, "listEvents").mockReturnValueOnce(pending.promise);
    await user.click(screen.getByRole("radio", { name: "A customer" }));
    await user.type(screen.getByLabelText("Customer ID or email"), "user_ada{Enter}");
    await waitFor(() => expect(reading).toHaveBeenCalled());
    await user.click(screen.getByRole("radio", { name: "A sample customer" }));
    fireEvent.change(screen.getByLabelText("Attributes"), {
      target: { value: '{"first_name":"Sample"}' },
    });
    await act(async () => pending.resolve({ items: [SIGNUP], nextCursor: null }));
    expect(screen.getByRole("radio", { name: "A sample customer" })).toBeChecked();
    expect(screen.getByLabelText("Attributes")).toHaveValue('{"first_name":"Sample"}');
  });

  it("finds a customer by ID too, and says when the project has no such customer", async () => {
    const user = userEvent.setup();
    await openPreview();
    await user.click(screen.getByRole("radio", { name: "A customer" }));
    const query = screen.getByLabelText("Customer ID or email");
    await user.type(query, "nobody@example.test");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(
      await screen.findByText("No customer with that ID or email in this project."),
    ).toBeInTheDocument();
    await user.clear(query);
    await user.type(query, "user_ada");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("ada@example.test", { selector: "dd *, dd" })).toBeTruthy();
  });

  it("shows the HTML only in the sandboxed email frame, posted to it once it has loaded", async () => {
    await openPreview();
    await screen.findByText(/^No template errors\./);
    const frame = screen.getByTitle("HTML part of the email") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe(EMAIL_FRAME_PATH);
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    expect(post).toHaveBeenLastCalledWith({ html: "<p>Hi </p>" }, "*");
    // The HTML is never in the dashboard's own document.
    expect(document.body.innerHTML).not.toContain("<p>Hi </p>");
  });

  it("switches the frame between a desktop and a mobile width", async () => {
    await openPreview();
    const frame = await screen.findByTitle("HTML part of the email");
    const frameBox = frame.closest("[data-width]")!;
    expect(screen.getByRole("button", { name: "Desktop" })).toHaveAttribute("aria-pressed", "true");
    expect(frameBox).toHaveAttribute("data-width", "desktop");
    fireEvent.click(screen.getByRole("button", { name: "Mobile" }));
    expect(frameBox).toHaveAttribute("data-width", "mobile");
    expect(componentsCss).toMatch(/\[data-width="desktop"\][^{]*\{[^}]*600px/);
    expect(componentsCss).toMatch(/\[data-width="mobile"\][^{]*\{[^}]*375px/);
  });

  it("shows a text-only step's text, and says it has no HTML part", async () => {
    const { html: _html, ...textOnly } = STEP;
    await openPreview(textOnly);
    expect(await screen.findByTestId("email-text")).toHaveTextContent("Your plan: . Source: .");
    expect(screen.getByRole("button", { name: "HTML" })).toBeDisabled();
    expect(screen.getByText("No HTML part: this step sends plain text only.")).toBeInTheDocument();
    expect(screen.queryByTitle("HTML part of the email")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mobile" })).toBeNull();
  });

  it("lists the tags a save would refuse by part, rendered as written", async () => {
    await openPreview({ ...STEP, subject: "Hi {{ firstName }}" });
    expect(await screen.findByText(/^1 template error\. /)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review problems" }));
    expect(screen.getByRole("heading", { name: "Problems" })).toHaveFocus();
    const list = screen.getByRole("list", { name: "Problems" });
    expect(list).toHaveTextContent(
      "Subject{{ firstName }} This renderer cannot fill in this variable.",
    );
    expect(header("Rendered subject")).toHaveTextContent("Hi {{ firstName }}");
  });

  it("says when it could not render, keeps the last email, and tries again", async () => {
    const { preview } = await openPreview();
    await screen.findByText(/^No template errors\./);
    preview.mockRejectedValueOnce(new ProjectError("internal_error"));
    fireEvent.change(screen.getByLabelText("Attributes"), {
      target: { value: '{ "first_name": "Bo" }' },
    });
    expect(await screen.findByText(/^Could not render the preview\./)).toBeInTheDocument();
    expect(header("Rendered subject")).toHaveTextContent("Hi there");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(header("Rendered subject")).toHaveTextContent("Hi Bo"));
    expect(screen.queryByText(/^Could not render the preview\./)).toBeNull();
  });

  it("is not there where no page gives the step a preview, as in view mode", () => {
    render(<StepContent step={STEP} mode="edit" onChange={() => {}} />);
    expect(screen.getByLabelText("Subject")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  });
});

it("shows an insertion example from the selected sample and inserts the expression into the selected part", async () => {
  const user = userEvent.setup();
  await openPreview();
  fireEvent.change(screen.getByLabelText("Event properties"), {
    target: { value: '{"source":"sample campaign"}' },
  });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Field source" }), "event");
  await user.type(screen.getByLabelText("Field key"), "source");
  expect(screen.getByText("sample campaign")).toBeVisible();
  expect(screen.getByText("Sample event properties")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Insert into body" }));
  expect(screen.getByRole("textbox", { name: "Body" })).toHaveValue(
    STEP.body + "{{ event.source }}",
  );
});

it("uses only the selected event when two events share field names and distinguishes missing, empty and defaulted fields", async () => {
  const user = userEvent.setup();
  const setup = project();
  vi.spyOn(setup.client, "listEvents").mockResolvedValue({
    items: [
      SIGNUP,
      { ...SIGNUP, id: "evt_second", properties: { source: "newsletter", empty: "" } },
    ],
    nextCursor: null,
  });
  await openPreview(undefined, setup);
  await user.click(screen.getByRole("radio", { name: "A customer" }));
  await user.type(screen.getByLabelText("Customer ID or email"), "user_ada{Enter}");
  await screen.findByText("user_ada");
  await user.selectOptions(screen.getByLabelText("Event"), "evt_second");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.selectOptions(screen.getByLabelText("Field source"), "event");
  const key = screen.getByLabelText("Field key");
  await user.type(key, "source");
  expect(screen.getByText("Selected event evt_second")).toBeVisible();
  expect(screen.getByText("newsletter")).toBeVisible();
  expect(screen.queryByText("ads")).toBeNull();
  fireEvent.change(key, { target: { value: "empty" } });
  expect(screen.getByRole("status", { name: "Variable example" })).toHaveTextContent("Empty value");
  fireEvent.change(key, { target: { value: "other" } });
  expect(screen.getByRole("status", { name: "Variable example" })).toHaveTextContent(
    "Missing field",
  );
  await user.type(screen.getByLabelText("Default text (optional)"), "friend");
  expect(screen.getByRole("status", { name: "Variable example" })).toHaveTextContent(
    "Missing field · Default used: friend",
  );
});

it("inserts and renders a quoted key containing an opening brace", async () => {
  const user = userEvent.setup();
  await openPreview();
  fireEvent.change(screen.getByLabelText("Event properties"), {
    target: { value: '{"a{b":"brace value"}' },
  });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.selectOptions(await screen.findByLabelText("Field source"), "event");
  fireEvent.change(screen.getByLabelText("Field key"), { target: { value: "a{b" } });
  await user.click(screen.getByRole("button", { name: "Insert into body" }));
  expect((screen.getByRole("textbox", { name: /^Body$/ }) as HTMLTextAreaElement).value).toContain(
    '{{ event["a{b"] }}',
  );
  await user.click(screen.getByRole("button", { name: "Preview" }));
  await user.click(await screen.findByRole("button", { name: "Text" }));
  expect(await screen.findByTestId("email-text")).toHaveTextContent("brace value");
});

it("keeps a denied customer read out of insertion examples", async () => {
  const user = userEvent.setup();
  const setup = project();
  vi.spyOn(setup.client, "getCustomer").mockRejectedValue(new ProjectError("forbidden"));
  await openPreview(undefined, setup);
  await user.click(screen.getByRole("radio", { name: "A customer" }));
  await user.type(screen.getByLabelText("Customer ID or email"), "user_ada{Enter}");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.type(screen.getByLabelText("Field key"), "plan");
  expect(screen.getByRole("status", { name: "Variable example" })).toHaveTextContent(
    "Example unavailable",
  );
  expect(screen.queryByText("pro")).toBeNull();
});

it("keeps Enter inside the picker from submitting a dirty draft", async () => {
  const user = userEvent.setup();
  const { client } = await openPreview();
  const save = vi.spyOn(client, "saveWorkflow");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.type(screen.getByRole("textbox", { name: "Body" }), "changed");
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.type(await screen.findByLabelText("Field key"), "email");
  await user.type(screen.getByLabelText("Default text (optional)"), "friend{Enter}");
  expect(save).not.toHaveBeenCalled();
});

it("shows the same default for a blank sample email in Edit and Preview", async () => {
  const user = userEvent.setup();
  await openPreview();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "   " } });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.type(await screen.findByLabelText("Field key"), "email");
  await user.type(screen.getByLabelText("Default text (optional)"), "friend");
  expect(screen.getByRole("status", { name: "Variable example" })).toHaveTextContent(
    "Default used: friend",
  );
  await user.click(screen.getByRole("button", { name: "Insert into body" }));
  await user.click(screen.getByRole("button", { name: "Preview" }));
  await user.click(await screen.findByRole("button", { name: "Text" }));
  expect(await screen.findByTestId("email-text")).toHaveTextContent(/friend$/);
});

it("reveals the insertion target and preserves the selected text across a format switch", async () => {
  const user = userEvent.setup();
  await openPreview({ ...STEP, body: "First\r\nDear name!" });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const body = screen.getByRole("textbox", { name: "Body" }) as HTMLTextAreaElement;
  body.focus();
  body.setSelectionRange(11, 15);
  await user.click(screen.getByRole("button", { name: "HTML" }));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  const target = await screen.findByLabelText("Insert into");
  expect(target).toHaveValue("html");
  await user.selectOptions(target, "body");
  await user.type(screen.getByLabelText("Field key"), "name");
  await user.click(screen.getByRole("button", { name: "Insert into body" }));
  await waitFor(() => expect(body).toHaveFocus());
  expect(body).toBeVisible();
  expect(body.value).toBe("First\nDear {{ customer.name }}!");
  expect(screen.queryByRole("textbox", { name: "HTML body" })).toBeNull();
});

it("inserts at the selected body range with the keyboard and previews a quoted default", async () => {
  const user = userEvent.setup();
  const { preview } = await openPreview({ ...STEP, body: "First\r\nDear name!" });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const body = screen.getByRole("textbox", { name: "Body" }) as HTMLTextAreaElement;
  body.focus();
  body.setSelectionRange(11, 15);
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  await user.type(screen.getByLabelText("Field key"), "missing");
  await user.type(screen.getByLabelText("Default text (optional)"), 'a "friend"');
  const insert = screen.getByRole("button", { name: "Insert into body" });
  insert.focus();
  await user.keyboard("{Enter}");
  expect(body.value).toBe(`First\nDear {{ customer.missing | default: 'a "friend"' }}!`);
  await user.click(screen.getByRole("button", { name: "Preview" }));
  await user.click(await screen.findByRole("button", { name: "Text" }));
  expect(await screen.findByText('First Dear a "friend"!')).toBeVisible();
  expect(lastInput(preview).content.body).toMatch(/^First\r\nDear /);
});

it("keeps insertion unavailable if the backend cannot render a variable", async () => {
  const user = userEvent.setup();
  const { preview } = await openPreview();
  await screen.findByText(/^No template errors\./);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  preview.mockRejectedValueOnce(new ProjectError("not_found"));
  await user.click(screen.getByRole("button", { name: "Insert variable" }));
  expect(
    await screen.findByText(
      "Variable insertion is unavailable because this server could not render a sample variable.",
    ),
  ).toBeVisible();
  expect(screen.queryByLabelText("Field key")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Body" })).toHaveValue(STEP.body);
});
