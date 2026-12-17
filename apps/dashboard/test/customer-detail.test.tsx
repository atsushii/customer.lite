// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectError } from "../src/project/fake-project-client";
import { renderAt, stubWorkspaces } from "./render";
import type { Message, Run } from "../src/project/project-client";
import componentsCss from "../src/ui/components.css?raw";
import { formatDateTime } from "../src/ui/format";
import { declarationsOf, TOUCH } from "./css";
import {
  activityLines,
  ADA,
  BEN,
  COMPLETED_RUN,
  customerProject,
  DELIVERED,
  DELIVERED_LINE,
  event,
  EXITED_RUN,
  expectCursorsFromEachPageBefore,
  FAILED_RUN,
  QUARANTINED_RUN,
  run,
  SIGNUP,
  SKIPPED,
  SKIPPED_LINE,
  UPLOAD,
  WAITING_RUN,
} from "./customer-fixtures";
import { emptyStateAction, expectNoAction } from "./empty-state";
import { SERVER_BUSY_UNCHANGED_TEXT, serverBusy } from "./server-busy";
import { DAY, PROJECT, T0, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function rowsOf(name: string) {
  return within(screen.getByRole("table", { name })).getAllByRole("row").slice(1);
}

function cells(row: HTMLElement) {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

async function shown(id = ADA.id) {
  return screen.findByRole("heading", { level: 1, name: id });
}

describe("Customer", () => {
  it("traces only the selected event's runs and their recorded delivery outcomes", async () => {
    const user = userEvent.setup();
    const first = { ...COMPLETED_RUN, eventId: SIGNUP.id };
    const second = { ...EXITED_RUN, eventId: SIGNUP.id };
    const unrelated = { ...FAILED_RUN, eventId: UPLOAD.id };
    const project = customerProject({
      events: [SIGNUP, { ...UPLOAD, customerId: ADA.id }],
      runs: [first, second, unrelated],
      messages: [
        { ...SKIPPED, runId: first.id },
        { ...DELIVERED, runId: unrelated.id },
      ],
    });
    renderAt(`/customers/${ADA.id}`, { workspaces: withProject(), project });
    await user.click(
      await screen.findByRole("button", { name: `Trace runs for event ${SIGNUP.id}` }),
    );
    const trace = within(await screen.findByRole("region", { name: "Event trace" }));
    const close = screen.getByRole("button", { name: `Hide trace for event ${SIGNUP.id}` });
    expect(close).toHaveTextContent("Hide trace");
    expect(close).toHaveAttribute("aria-expanded", "true");
    const time = close.closest("li")!.querySelector("time")!;
    expect(time.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await trace.findByText(first.id)).toBeVisible();
    expect(trace.getByText(second.id)).toBeVisible();
    expect(trace.queryByText(unrelated.id)).toBeNull();
    expect(trace.getByRole("link", { name: /Message of/ })).toHaveAttribute(
      "href",
      `/messages/${SKIPPED.id}`,
    );
    expect(trace.getByText("No message in the records read for this run.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: `Trace runs for event ${UPLOAD.id}` }));
    const other = within(await screen.findByRole("region", { name: "Event trace" }));
    expect(other.queryByText(first.id)).toBeNull();
    expect(other.getByRole("link", { name: /Message of/ })).toHaveAttribute(
      "href",
      `/messages/${DELIVERED.id}`,
    );
  });

  it("keeps incomplete pages distinct from a missing run or delivery", async () => {
    const user = userEvent.setup();
    const match = { ...COMPLETED_RUN, eventId: SIGNUP.id, startedAt: T0 + 4 * DAY };
    const later = { ...FAILED_RUN, eventId: "evt_elsewhere", startedAt: T0 + 5 * DAY };
    const project = customerProject({
      events: [{ ...SIGNUP, receivedAt: T0 + 4 * DAY }],
      runs: [match, later],
      messages: [
        { ...DELIVERED, runId: "run_previous" },
        { ...SKIPPED, runId: "run_previous" },
      ],
      pageSize: 1,
    });
    renderAt(`/customers/${ADA.id}`, { workspaces: withProject(), project });
    await user.click(
      await screen.findByRole("button", { name: `Trace runs for event ${SIGNUP.id}` }),
    );
    const trace = within(await screen.findByRole("region", { name: "Event trace" }));
    expect(await trace.findByText("No matching run among the records read so far.")).toBeVisible();
    expect(trace.getByRole("link", { name: "Read older runs" })).toHaveAttribute(
      "href",
      "#customer-runs",
    );
    await user.click(screen.getByRole("button", { name: "Load more runs" }));
    expect(await trace.findByText(match.id)).toBeVisible();
    expect(trace.getByText("No matching message among the records read so far.")).toBeVisible();
    expect(trace.getByRole("link", { name: "Read older activity" })).toHaveAttribute(
      "href",
      "#customer-activity-pages",
    );
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    expect(await trace.findByText("No message in the records read for this run.")).toBeVisible();
    expect(document.activeElement).toHaveAttribute("role", "status");
    expect(trace.queryByRole("link", { name: /Message of/ })).toBeNull();
  });
  it("shows the customer's ID as the tinted heading, and their email and subscription", async () => {
    renderAt(`/customers/${ADA.id}`, { workspaces: withProject(), project: customerProject() });
    expect((await shown()).querySelector("[data-author-text='tinted']")).toHaveTextContent(ADA.id);
    expect(screen.queryByText(/text is your app.s data/i)).toBeNull();
    expect(screen.getByText("ada@example.test")).toHaveAttribute("data-author-text");
    expect(screen.getByText("Subscribed")).toBeInTheDocument();
  });

  it("says when an unsubscribed customer unsubscribed, and that they have no email", async () => {
    renderAt(`/customers/${BEN.id}`, { workspaces: withProject(), project: customerProject() });
    await shown(BEN.id);
    expect(screen.getByText("No email")).toBeInTheDocument();
    expect(screen.getByText("Unsubscribed").closest("li")).toHaveTextContent(/Unsubscribed\s*on /);
    await userEvent.click(screen.getByRole("tab", { name: "Attributes" }));
    expect(screen.getByText("No attributes")).toBeInTheDocument();
  });

  it("lists the attributes, strings tinted and other values as JSON", async () => {
    renderAt(`/customers/${ADA.id}?tab=attributes`, {
      workspaces: withProject(),
      project: customerProject(),
    });
    await shown();
    expect(rowsOf("Attributes").map(cells)).toEqual([
      ["plan", "pro"],
      ["seats", "3"],
      ["trial", "false"],
      ["referrer", "null"],
    ]);
    expect(within(rowsOf("Attributes")[0]!).getByText("pro")).toHaveAttribute(
      "data-author-text",
      "tinted",
    );
  });

  it("opens a linkable Attributes tab and filters by attribute name", async () => {
    const user = userEvent.setup();
    const view = renderAt(`/customers/${ADA.id}`, {
      workspaces: withProject(),
      project: customerProject(),
    });
    const attributes = await screen.findByRole("tab", { name: "Attributes" });
    expect(attributes).toHaveAttribute("href", `/customers/${ADA.id}?tab=attributes`);
    expect(screen.queryByRole("table", { name: "Attributes" })).not.toBeInTheDocument();
    await user.click(attributes);
    const panel = await screen.findByRole("tabpanel", { name: "Attributes" });
    expect(view.location()).toBe(`/customers/${ADA.id}?tab=attributes`);
    const search = within(panel).getByRole("searchbox", { name: "Find by attribute name" });
    await user.type(search, "SEA");
    expect(rowsOf("Attributes").map(cells)).toEqual([["seats", "3"]]);
    await user.clear(search);
    await user.type(search, "not an attribute");
    expect(within(panel).getByText("No matching attributes")).toBeVisible();
    await user.clear(search);
    expect(rowsOf("Attributes")).toHaveLength(4);
  });

  it("sets optional standard and custom attributes without resending untouched values", async () => {
    const user = userEvent.setup();
    const project = customerProject({
      customers: [{ ...ADA, attributes: { firstName: "Ada", lastName: "Lovelace", seats: 3 } }],
    });
    const update = vi.spyOn(project, "updateCustomerAttributes");
    renderAt(`/customers/${ADA.id}?tab=attributes`, { workspaces: withProject(), project });
    await user.click(await screen.findByRole("button", { name: "Edit attributes" }));
    const form = screen.getByRole("form", { name: "Edit attributes" });
    for (const label of [
      "First name",
      "Last name",
      "Company",
      "Job title",
      "Phone",
      "Country",
      "Locale",
      "Time zone",
    ]) {
      expect(within(form).getByLabelText(label, { exact: true })).not.toBeRequired();
    }
    await user.clear(within(form).getByLabelText("Last name", { exact: true }));
    await user.type(within(form).getByLabelText("Company", { exact: true }), "Analytical Engines");
    const custom = within(form).getByLabelText("Custom attributes (JSON)");
    await user.clear(custom);
    await user.paste('{"tier":"team","seats":3}');
    await user.click(within(form).getByRole("button", { name: "Save attributes" }));
    expect(await screen.findByText("Attributes saved.")).toBeInTheDocument();
    expect(update).toHaveBeenCalledExactlyOnceWith(PROJECT.id, ADA.id, {
      lastName: null,
      company: "Analytical Engines",
      tier: "team",
    });
    expect(rowsOf("Attributes").map(cells)).toContainEqual(["tier", "team"]);
  });

  it("keeps loaded activity on an attribute save and accepts the next explicit refresh", async () => {
    const user = userEvent.setup();
    vi.spyOn(Date, "now").mockReturnValue(T0);
    const project = customerProject({
      events: [event(1), event(2), event(3)],
      messages: [],
      pageSize: 2,
    });
    const listEvents = vi.spyOn(project, "listEvents");
    renderAt(`/customers/${ADA.id}`, { workspaces: withProject(), project });
    await screen.findByRole("list", { name: "Activity" });
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    await waitFor(async () => expect(await activityLines()).toHaveLength(3));

    await user.click(screen.getByRole("tab", { name: "Attributes" }));
    await user.click(screen.getByRole("button", { name: "Edit attributes" }));
    await user.type(screen.getByLabelText("First name", { exact: true }), "Ada");
    await user.click(screen.getByRole("button", { name: "Save attributes" }));
    expect(await screen.findByText("Attributes saved.")).toBeInTheDocument();
    expect(rowsOf("Attributes").map(cells)).toContainEqual(["firstName", "Ada"]);
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    expect(await activityLines()).toHaveLength(3);
    expect(listEvents).toHaveBeenCalledTimes(2);

    await project.updateCustomerAttributes(PROJECT.id, ADA.id, { firstName: "Augusta" });
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await user.click(screen.getByRole("tab", { name: "Attributes" }));
    await waitFor(() =>
      expect(rowsOf("Attributes").map(cells)).toContainEqual(["firstName", "Augusta"]),
    );
  });

  it("moves keyboard focus into the attribute editor and back after cancelling", async () => {
    const user = userEvent.setup();
    renderAt(`/customers/${ADA.id}?tab=attributes`, {
      workspaces: withProject(),
      project: customerProject(),
    });
    const edit = await screen.findByRole("button", { name: "Edit attributes" });
    edit.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("form", { name: "Edit attributes" })).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText("First name", { exact: true })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit attributes" })).toHaveFocus();
  });

  it("keeps edits and refuses invalid custom attributes", async () => {
    const user = userEvent.setup();
    const project = customerProject();
    const update = vi.spyOn(project, "updateCustomerAttributes");
    renderAt(`/customers/${ADA.id}?tab=attributes`, { workspaces: withProject(), project });
    await user.click(await screen.findByRole("button", { name: "Edit attributes" }));
    const company = screen.getByLabelText("Company", { exact: true });
    await user.type(company, "Analytical Engines");
    const custom = screen.getByLabelText("Custom attributes (JSON)");
    for (const [json, message] of [
      [
        '{"plan":{"nested":true}}',
        "Use keys of 1–128 characters and text, numbers, booleans or null values.",
      ],
      ['{"company":"Duplicate"}', "Set standard attributes in the fields above."],
      ['{"__proto__":"User data"}', "The API does not support the __proto__ attribute."],
    ] as const) {
      await user.clear(custom);
      await user.paste(json);
      await user.click(screen.getByRole("button", { name: "Save attributes" }));
      expect(screen.getByText(message)).toBeVisible();
      expect(company).toHaveValue("Analytical Engines");
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps the attribute draft if the save fails, and lets the user retry", async () => {
    const user = userEvent.setup();
    const project = customerProject();
    const save = vi
      .spyOn(project, "updateCustomerAttributes")
      .mockRejectedValueOnce(new TypeError("network"));
    renderAt(`/customers/${ADA.id}?tab=attributes`, { workspaces: withProject(), project });
    await user.click(await screen.findByRole("button", { name: "Edit attributes" }));
    const company = screen.getByLabelText("Company", { exact: true });
    await user.type(company, "Analytical Engines");
    await user.click(screen.getByRole("button", { name: "Save attributes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not reach the server");
    expect(company).toHaveValue("Analytical Engines");
    await user.click(screen.getByRole("button", { name: "Save attributes" }));
    expect(await screen.findByText("Attributes saved.")).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(2);
    expect(rowsOf("Attributes").map(cells)).toContainEqual(["company", "Analytical Engines"]);
  });

  it("says nothing was saved when the server is busy, and keeps the draft", async () => {
    const user = userEvent.setup();
    const project = customerProject();
    vi.spyOn(project, "updateCustomerAttributes").mockRejectedValueOnce(serverBusy());
    renderAt(`/customers/${ADA.id}?tab=attributes`, { workspaces: withProject(), project });
    await user.click(await screen.findByRole("button", { name: "Edit attributes" }));
    const company = screen.getByLabelText("Company", { exact: true });
    await user.type(company, "Analytical Engines");
    await user.click(screen.getByRole("button", { name: "Save attributes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SERVER_BUSY_UNCHANGED_TEXT);
    expect(company).toHaveValue("Analytical Engines");
  });

  it("keeps the line breaks of a short value of more than one line", async () => {
    renderAt(`/customers/${ADA.id}?tab=attributes`, {
      workspaces: withProject(),
      project: customerProject({ customers: [{ ...ADA, attributes: { note: "a\nb" } }] }),
    });
    await shown();
    const valueCell = within(rowsOf("Attributes")[0]!).getAllByRole("cell")[1]!;
    const value = valueCell.querySelector("[data-author-text]");
    expect(value).toHaveClass("author-text-block");
    expect(value?.textContent).toBe("a\nb");
    expect(value).not.toHaveAttribute("data-clamped", "true");
  });

  it("never renders an attribute as HTML, and clamps a long one with Show full value", async () => {
    const user = userEvent.setup();
    const long = "x".repeat(300);
    renderAt(`/customers/${ADA.id}?tab=attributes`, {
      workspaces: withProject(),
      project: customerProject({
        customers: [{ ...ADA, attributes: { "<b>k</b>": "<img src=x onerror=alert(1)>", long } }],
      }),
    });
    await shown();
    const table = screen.getByRole("table", { name: "Attributes" });
    expect(table.querySelector("img, b")).toBeNull();
    expect(within(table).getByText("<b>k</b>")).toBeInTheDocument();
    const value = within(table).getByText(long).closest("[data-author-text]");
    expect(value).toHaveAttribute("data-clamped", "true");
    await user.click(within(table).getByRole("button", { name: "Show full value" }));
    expect(value).toHaveAttribute("data-clamped", "false");
  });

  // A test event could start a send to a real customer, and a test attribute would change them.
  it("offers no action on the customer's empty attributes", async () => {
    renderAt(`/customers/${BEN.id}?tab=attributes`, {
      workspaces: withProject(),
      project: customerProject({ events: [], messages: [] }),
    });
    await shown(BEN.id);
    expectNoAction("No attributes");
  });

  it("says the customer is not found, with a link to all customers", async () => {
    renderAt("/customers/nobody", { workspaces: withProject(), project: customerProject() });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Customer not found" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All customers" })).toHaveAttribute(
      "href",
      "/customers",
    );
  });

  it("says the workspace has no project yet", async () => {
    renderAt(`/customers/${ADA.id}`, { workspaces: stubWorkspaces(), project: customerProject() });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
  });

  it("shows an error with Try again when a read fails", async () => {
    const user = userEvent.setup();
    const client = customerProject();
    const listMessages = vi
      .fn(client.listMessages)
      .mockRejectedValueOnce(new ProjectError("forbidden"));
    renderAt(`/customers/${ADA.id}`, {
      workspaces: withProject(),
      project: { ...client, listMessages },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the customer");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await shown()).toBeInTheDocument();
  });

  it("reads the customer and their messages in the workspace's project", async () => {
    const client = customerProject();
    const getCustomer = vi.fn(client.getCustomer);
    const listMessages = vi.fn(client.listMessages);
    renderAt(`/customers/${ADA.id}`, {
      workspaces: withProject(),
      project: { ...client, getCustomer, listMessages },
    });
    await shown();
    expect(getCustomer).toHaveBeenCalledWith(PROJECT.id, ADA.id);
    expect(listMessages).toHaveBeenCalledWith(PROJECT.id, { customerId: ADA.id });
  });

  it("titles the tab Customer, never with the customer's ID", async () => {
    renderAt(`/customers/${ADA.id}`, { workspaces: withProject(), project: customerProject() });
    await shown();
    await waitFor(() => expect(document.title).toBe("Customer · Customer.lite"));
  });

  it("shows a refused read of an ID the API takes as an error, not as not found", async () => {
    renderAt(`/customers/${ADA.id}`, {
      workspaces: withProject(),
      project: {
        ...customerProject(),
        getCustomer: () => Promise.reject(new ProjectError("validation_error")),
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the customer");
  });

  it("says the customer is not found for an ID longer than the API takes", async () => {
    const client = customerProject();
    renderAt(`/customers/${"x".repeat(300)}`, {
      workspaces: withProject(),
      project: {
        ...client,
        getCustomer: () => Promise.reject(new ProjectError("validation_error")),
      },
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Customer not found" }),
    ).toBeInTheDocument();
  });
});

describe("Customer, Activity", () => {
  const PAGE = `/customers/${ADA.id}`;

  function rows() {
    return within(screen.getByRole("list", { name: "Activity" })).getAllByRole("listitem");
  }

  it("merges the customer's messages and events into one list, newest first, a sentence each", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    // SKIPPED was created on day 3; DELIVERED and SIGNUP share day 1, the message first.
    expect(await activityLines()).toEqual([
      SKIPPED_LINE,
      DELIVERED_LINE,
      "Event signup.completed received",
    ]);
    // Each row ends in when it happened: a message's creation, an event's arrival.
    expect(rows().map((row) => row.querySelector("time")?.getAttribute("dateTime"))).toEqual([
      new Date(SKIPPED.createdAt).toISOString(),
      new Date(DELIVERED.createdAt).toISOString(),
      new Date(SIGNUP.receivedAt).toISOString(),
    ]);
  });

  it("orders the Overview sections: activity, runs, then what is not shown yet", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    await shown();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(["Activity", "Runs", "Not shown yet"]);
    expect(screen.getByText(/suppressed/i)).toHaveTextContent(/no action reads it/i);
  });

  it("links a message to its page, its step to that step, and its workflow to the version its run pinned", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ messages: [{ ...SKIPPED, version: 3 }], events: [] }),
    });
    await activityLines();
    const row = rows()[0]!;
    const message = within(row).getByRole("link", { name: /^Message/ });
    expect(message).toHaveAttribute("href", `/messages/${SKIPPED.id}`);
    // Every row's link says "Message": the time and the step tell two apart for a screen reader.
    expect(message).toHaveAccessibleName(
      `Message of ${formatDateTime(SKIPPED.createdAt)}, step send-reminder`,
    );
    expect(within(row).getByRole("link", { name: "send-reminder" })).toHaveAttribute(
      "href",
      "/workflows/welcome?version=3&step=send-reminder",
    );
    expect(within(row).getByRole("link", { name: "welcome v3" })).toHaveAttribute(
      "href",
      "/workflows/welcome?version=3",
    );
  });

  it("tints the IDs and names the app sent, as they share the sentence with the dashboard's words", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    await activityLines();
    const [message, , event] = rows();
    for (const value of ["send-reminder", "welcome"]) {
      expect(within(message!).getByText(value).closest("[data-author-text]")).toHaveAttribute(
        "data-author-text",
        "tinted",
      );
    }
    expect(
      within(event!).getByText("signup.completed").closest("[data-author-text]"),
    ).toHaveAttribute("data-author-text", "tinted");
  });

  // A message whose run had ended before workflows were recorded has no workflow (messages.list).
  it("says plainly when a message's workflow was not recorded, and links no step", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [{ ...SKIPPED, workflowId: null, version: null }],
        events: [],
      }),
    });
    expect(await activityLines()).toEqual([
      "Message from send-reminder of a workflow not recorded · Not sent: unsubscribed",
    ]);
    expect(within(rows()[0]!).getAllByRole("link")).toHaveLength(1);
  });

  // ADR 0012: a message whose outcome is unknown is never shown as not sent.
  it("says a message of unknown outcome may have been sent, as the message's page does", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [
          { ...SKIPPED, id: "msg_u", state: "unknown", reason: null, createdAt: T0 + 3 },
          {
            ...SKIPPED,
            id: "msg_f",
            state: "failed",
            reason: "outcome_unknown",
            createdAt: T0 + 2,
          },
          {
            ...SKIPPED,
            id: "msg_r",
            state: "failed",
            reason: "rejected",
            createdAt: T0 + 1,
          },
        ],
        events: [],
      }),
    });
    expect((await activityLines()).map((line) => line.replace(/^.* · /, ""))).toEqual([
      "May have been sent",
      // The list has no step log, so a send the provider confirmed late is not claimed here.
      "May have been sent: the outcome stayed unknown",
      "Not sent: it was rejected",
    ]);
  });

  it("says each outcome in words beside its mark: green for delivered, danger for a failure", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [
          { ...DELIVERED, id: "msg_b", deliveryStatus: "bounced", createdAt: T0 + 3 },
          { ...DELIVERED, id: "msg_d", createdAt: T0 + 2 },
          {
            ...SKIPPED,
            id: "msg_s",
            reason: "new_reason",
            createdAt: T0 + 1,
          } as unknown as Message,
        ],
        events: [],
      }),
    });
    await activityLines();
    expect(
      rows().map((row) =>
        [...row.querySelectorAll("[data-tone]")].map((status) => [
          status.textContent,
          status.getAttribute("data-tone"),
        ]),
      ),
    ).toEqual([
      [["Not delivered:", "danger"]],
      [["Delivered", "success"]],
      [["Not sent:", "hollow"]],
    ]);
    // A reason the dashboard does not know is shown as the API gives it, in mono.
    expect(within(rows()[2]!).getByText("new_reason")).toHaveClass("mono");
    expect(screen.getByRole("main").querySelector(".tag, .chip, code")).toBeNull();
  });

  it("adds a message's strongest engagement after its outcome, an estimate, and says why under the list", async () => {
    const opened = { ...DELIVERED.facts, firstOpenAt: T0 + 5, firstHumanOpenAt: T0 + 5 };
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [
          { ...DELIVERED, id: "msg_o", facts: opened, createdAt: T0 + 2 },
          { ...DELIVERED, id: "msg_d", createdAt: T0 + 1 },
        ],
        events: [],
      }),
    });
    expect(await activityLines()).toEqual([
      `${DELIVERED_LINE} · opened (human, est.)`,
      DELIVERED_LINE,
    ]);
    const engagement = rows()[0]!.querySelector(".activity-engagement")!;
    expect(engagement).toHaveClass("muted");
    // Seen words and their dot are hidden from a screen reader, which hears the words once.
    expect(engagement.querySelector("[aria-hidden='true']")?.textContent).toBe(
      "opened (human, est.)",
    );
    expect(engagement.previousElementSibling).toHaveAttribute("aria-hidden", "true");
    expect(engagement.previousElementSibling?.textContent).toBe("·");
    // Heard without the abbreviation.
    expect(engagement.querySelector(".visually-hidden")?.textContent).toBe(
      ", opened (human, estimate)",
    );
    expect(screen.getByText(/^"est." marks an estimate/)).toHaveClass("muted");
  });

  it("says nothing of estimates when no listed message shows engagement", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ messages: [DELIVERED], events: [] }),
    });
    await activityLines();
    expect(screen.queryByText(/marks an estimate/)).toBeNull();
  });

  it("folds an event's properties under the sentence, and says when there are none or they are too large", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [],
        events: [
          { ...UPLOAD, customerId: ADA.id, receivedAt: T0 + 3 },
          { ...SIGNUP, id: "evt_none", properties: {}, receivedAt: T0 + 2 },
          { ...SIGNUP, receivedAt: T0 + 1 },
        ],
      }),
    });
    expect(await activityLines()).toEqual([
      "Event file.uploaded received; its properties are too large to show",
      "Event signup.completed received with no properties",
      "Event signup.completed received",
    ]);
    const folded = within(rows()[2]!).getByText("2 properties");
    await user.click(folded);
    expect(folded.closest("details")).toHaveAttribute("open");
    // No event has a page, so the event links nowhere.
    expect(within(rows()[2]!).queryByRole("link")).toBeNull();
  });

  it("links to the customer's messages on Messages, to filter them", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    await activityLines();
    expect(screen.getByRole("link", { name: "List this customer's messages" })).toHaveAttribute(
      "href",
      `/messages?customerId=${ADA.id}`,
    );
  });

  // A busy list of events can hold the messages back: the way to them does not wait.
  it("offers the messages' list once a message is read, and says how many rows read wait", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [{ ...DELIVERED, createdAt: T0 }],
        events: [30, 20, 10].map((n) => ({ ...SIGNUP, id: `evt_${n}`, receivedAt: T0 + n })),
        pageSize: 2,
      }),
    });
    expect(await activityLines()).toHaveLength(2);
    expect(screen.getByRole("link", { name: "List this customer's messages" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "1 older entry is read but not shown yet: newer ones not read yet may come before it. Load more reads it.",
      ),
    ).toBeInTheDocument();
  });

  it("does not offer the messages' list when the customer has no message", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject({ messages: [] }) });
    await activityLines();
    expect(screen.queryByRole("link", { name: "List this customer's messages" })).toBeNull();
  });

  it("says how activity appears, ending in a link to all workflows", async () => {
    renderAt(`/customers/${BEN.id}`, {
      workspaces: withProject(),
      project: customerProject({ events: [], messages: [] }),
    });
    await shown(BEN.id);
    expect(screen.getByText("No activity yet").closest(".state")).toHaveTextContent(
      /live workflow sends to this customer.*events\.track/,
    );
    expect(emptyStateAction("No activity yet", { link: "All workflows" })).toHaveAttribute(
      "href",
      "/workflows",
    );
  });

  // A row may be placed only once every row newer than it has been read.
  it("shows no row older than the oldest read of a list with more, and Load more reads that list", async () => {
    const user = userEvent.setup();
    const client = customerProject({
      // Two a page: the messages' first page reaches back to T0 + 50, the events' to T0 + 20.
      messages: [60, 50, 10].map((n) => ({ ...DELIVERED, id: `msg_${n}`, createdAt: T0 + n })),
      events: [40, 20, 15, 5].map((n) => ({ ...SIGNUP, id: `evt_${n}`, receivedAt: T0 + n })),
      pageSize: 2,
    });
    const listMessages = vi.fn(client.listMessages);
    const listEvents = vi.fn(client.listEvents);
    renderAt(PAGE, {
      workspaces: withProject(),
      project: { ...client, listMessages, listEvents },
    });
    const order = () => rows().map((row) => row.querySelector("time")!.getAttribute("dateTime"));
    const at = (...ns: number[]) => ns.map((n) => new Date(T0 + n).toISOString());

    // Messages older than T0 + 50 are not read yet, so the events at 40 and 20 wait.
    await activityLines();
    expect(order()).toEqual(at(60, 50));
    expect(screen.getByText("Showing 2 entries.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    // The messages are read to their end: every event read so far is placed.
    await waitFor(() => expect(order()).toEqual(at(60, 50, 40, 20)));
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    await waitFor(() => expect(screen.getByText("All 7 entries shown.")).toBeInTheDocument());
    expect(order()).toEqual(at(60, 50, 40, 20, 15, 10, 5));

    expect(listMessages.mock.calls).toEqual([
      [PROJECT.id, { customerId: ADA.id }],
      [PROJECT.id, { customerId: ADA.id, cursor: "fake:2" }],
    ]);
    expect(listEvents.mock.calls).toEqual([
      [PROJECT.id, { customerId: ADA.id }],
      [PROJECT.id, { customerId: ADA.id, cursor: "fake:2" }],
    ]);
  });

  it("keeps the rows and says why when Load more fails, and reads the same page again", async () => {
    const user = userEvent.setup();
    const client = customerProject({
      messages: [],
      events: [3, 2, 1].map((n) => ({ ...SIGNUP, id: `evt_${n}`, receivedAt: T0 + n })),
      pageSize: 2,
    });
    const listEvents = vi
      .fn(client.listEvents)
      .mockImplementationOnce(client.listEvents)
      .mockRejectedValueOnce(new TypeError("network"));
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, listEvents } });
    await activityLines();
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load more entries.");
    expect(rows()).toHaveLength(2);
    // A failed read places nothing, and says so only in the alert.
    expect(screen.queryByText(/could be placed/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    await waitFor(() => expect(screen.getByText("All 3 entries shown.")).toBeInTheDocument());
    expect(listEvents.mock.calls.slice(1).map(([, options]) => options?.cursor)).toEqual([
      "fake:2",
      "fake:2",
    ]);
  });

  it("keeps the page that arrived when one of two lists read together fails, and reads only the other again", async () => {
    const user = userEvent.setup();
    // The first pages end at the same instant, so neither row can be placed yet, and Load more
    // reads both lists.
    const client = customerProject({
      messages: [10, 5].map((n) => ({ ...DELIVERED, id: `msg_${n}`, createdAt: T0 + n })),
      events: [10, 3].map((n) => ({ ...SIGNUP, id: `evt_${n}`, receivedAt: T0 + n })),
      pageSize: 1,
    });
    const listMessages = vi
      .fn(client.listMessages)
      .mockImplementationOnce(client.listMessages)
      .mockRejectedValueOnce(new TypeError("network"));
    const listEvents = vi.fn(client.listEvents);
    renderAt(PAGE, {
      workspaces: withProject(),
      project: { ...client, listMessages, listEvents },
    });
    const more = await screen.findByRole("button", { name: "Load more entries" });
    expect(screen.queryByText("No activity yet")).toBeNull();
    await user.click(more);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load more entries.");
    // The events were read to their end, so the message at 10 is placed; the event at 10 waits
    // for the messages, which may hold more of that instant.
    expect(rows()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    await waitFor(() => expect(screen.getByText("All 4 entries shown.")).toBeInTheDocument());
    expect(listEvents).toHaveBeenCalledTimes(2);
    expect(listMessages.mock.calls.map(([, query]) => query.cursor)).toEqual([
      undefined,
      "fake:1",
      "fake:1",
    ]);
  });

  it("says when a Load more placed nothing, as the lists meet at one instant", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [10, 10, 5].map((n, i) => ({ ...DELIVERED, id: `msg_${i}`, createdAt: T0 + n })),
        events: [10, 10, 3].map((n, i) => ({ ...SIGNUP, id: `evt_${i}`, receivedAt: T0 + n })),
        pageSize: 1,
      }),
    });
    await user.click(await screen.findByRole("button", { name: "Load more entries" }));
    expect(
      await screen.findByText(
        "No new entry could be placed yet: the next ones share their time with entries not read yet.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    await waitFor(() => expect(screen.getByText("All 6 entries shown.")).toBeInTheDocument());
  });

  it("says properties longer than the list shows are not listed", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ events: [{ ...UPLOAD, customerId: ADA.id }] }),
    });
    await activityLines();
    expect(
      screen.getByText("Properties longer than 2,048 characters are not listed."),
    ).toBeInTheDocument();
  });

  it("gives each link in a row a 44px press area on touch, and keeps the time whole", () => {
    // Padding, which each line fragment of a wrapped link takes: 13px above and below a line.
    expect(declarationsOf(componentsCss, ".activity-what a", TOUCH)).toMatch(
      /padding-block:\s*0\.8125rem;/,
    );
    expect(declarationsOf(componentsCss, ".event-trace a", TOUCH)).toMatch(/min-height:\s*2.75rem/);
    expect(declarationsOf(componentsCss, ".activity-messages a", TOUCH)).toMatch(
      /min-height:\s*2\.75rem;/,
    );
    expect(declarationsOf(componentsCss, ".activity-when")).toMatch(/white-space:\s*nowrap;/);
    // A sentence's lines are as tall as the press areas, so two lines' links never overlap.
    expect(declarationsOf(componentsCss, ".activity-what p", TOUCH)).toMatch(
      /line-height:\s*2\.75rem;/,
    );
  });

  it("drops the activity read for one customer when another opens", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        messages: [],
        events: [event(1), event(2), event(3), event(4, BEN.id)],
        pageSize: 2,
      }),
    });
    await activityLines();
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    await waitFor(() => expect(screen.getByText("All 3 entries shown.")).toBeInTheDocument());
    await view.navigate(`/customers/${BEN.id}`);
    await shown(BEN.id);
    expect(await activityLines()).toHaveLength(1);
  });
});

describe("Customer", () => {
  describe("Runs", () => {
    const caption = `Runs of ${ADA.id}`;
    /** The Runs section once its own read has answered with runs. */
    async function runsShown() {
      await shown();
      return screen.findByRole("table", { name: caption }, { timeout: 5000 });
    }
    const runsRegion = () => screen.getByRole("region", { name: "Runs" });

    it("lists the workflows the customer is or was in, newest started first", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [COMPLETED_RUN, WAITING_RUN, EXITED_RUN] }),
      });
      await runsShown();
      expect(
        within(screen.getByRole("table", { name: caption }))
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual(["Workflow", "Status", "Step", "Waiting until", "Started"]);
      expect(rowsOf(caption).map(cells)).toEqual([
        [
          "trial v2",
          "Waiting",
          "wait-a-day, in trial v2",
          formatDateTime(T0 + 5 * DAY),
          formatDateTime(T0 + 4 * DAY),
        ],
        [
          "welcome v1",
          "Exited: condition not met",
          "check-plan, in welcome v1",
          "None",
          formatDateTime(T0 + 2 * DAY),
        ],
        ["welcome v1", "Completed", "send-reminder, in welcome v1", "None", formatDateTime(T0)],
      ]);
    });

    it("links each run's workflow to the version it pinned, and its step to that step", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [WAITING_RUN] }),
      });
      await runsShown();
      const [row] = rowsOf(caption);
      expect(within(row!).getByRole("link", { name: "trial v2" })).toHaveAttribute(
        "href",
        "/workflows/trial?version=2",
      );
      expect(within(row!).getByRole("link", { name: "wait-a-day, in trial v2" })).toHaveAttribute(
        "href",
        "/workflows/trial?version=2&step=wait-a-day",
      );
    });

    it("marks a quarantined run with the danger dot, never as waiting, and says what it means", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [QUARANTINED_RUN, WAITING_RUN] }),
      });
      await runsShown();
      const [stuck, waiting] = rowsOf(caption);
      expect(cells(stuck!).slice(1, 4)).toEqual(["Quarantined", "wait-a-day, in trial v2", "None"]);
      expect(within(stuck!).getByText("Quarantined").closest("[data-tone]")).toHaveAttribute(
        "data-tone",
        "danger",
      );
      expect(within(waiting!).getByText("Waiting").closest("[data-tone]")).toHaveAttribute(
        // Not a ring, which is Draft's (DESIGN.md, Shape): a neutral dot, as an ended run has.
        "data-tone",
        "filled",
      );
      expect(screen.getByText(/stopped advancing after repeated failures/)).toBeInTheDocument();
    });

    it("says nothing of quarantine while no run listed is quarantined", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [WAITING_RUN] }),
      });
      await runsShown();
      expect(screen.queryByText(/repeated failures/)).toBeNull();
    });

    it("says why a run exited or failed, with the danger dot for a failure only", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [FAILED_RUN, EXITED_RUN, COMPLETED_RUN] }),
      });
      await runsShown();
      expect(
        rowsOf(caption).map((row) =>
          [...row.querySelectorAll("[data-tone]")].map((status) => [
            status.closest("td")?.textContent,
            status.getAttribute("data-tone"),
          ]),
        ),
      ).toEqual([
        [["Failed: step missing", "danger"]],
        [["Exited: condition not met", "filled"]],
        [["Completed", "filled"]],
      ]);
    });

    it("shows a reason or status the dashboard does not know as the API gives it", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({
          runs: [{ ...EXITED_RUN, reason: "goal_reached" }],
        }),
      });
      await runsShown();
      expect(within(rowsOf(caption)[0]!).getByText("goal_reached")).toHaveClass("mono");
    });

    it("says a run that ended at its first step before steps were recorded names no step", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [{ ...EXITED_RUN, currentStepId: null }] }),
      });
      await runsShown();
      expect(cells(rowsOf(caption)[0]!)[2]).toBe("Not recorded");
      expect(screen.getByText(/ended at its first step/)).toBeInTheDocument();
    });

    it("reads more runs a page at a time with the cursor of the page before", async () => {
      const user = userEvent.setup();
      const client = customerProject({
        runs: [run(1), run(2), run(3), run(4, BEN.id)],
        pageSize: 2,
      });
      const listRuns = vi.fn(client.listRuns);
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: { ...client, listRuns },
      });
      await runsShown();
      expect(rowsOf(caption)).toHaveLength(2);
      expect(screen.getByText("Showing 2 runs.")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Load more runs" }));
      await waitFor(() => expect(screen.getByText("All 3 runs shown.")).toBeInTheDocument());
      expect(rowsOf(caption)).toHaveLength(3);
      expect(listRuns.mock.calls.map(([, query]) => query.customerId)).toEqual([ADA.id, ADA.id]);
      await expectCursorsFromEachPageBefore(listRuns, ([, query]) => query.cursor);
    });

    it("makes every link in a list of runs 44px tall on touch", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [WAITING_RUN] }),
      });
      await runsShown();
      expect(screen.getByRole("table", { name: caption }).closest(".run-table")).not.toBeNull();
      // A box would take the table's width and widen the page on a phone.
      expect(declarationsOf(componentsCss, ".run-table")).toMatch(/display:\s*contents;/);
      expect(declarationsOf(componentsCss, ".run-table a", TOUCH)).toMatch(
        /min-height:\s*2\.75rem;/,
      );
    });

    it("says how a run starts when the customer is in no workflow, with no second All workflows", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ messages: [], events: [] }),
      });
      const title = "Not in any workflow yet";
      expect(
        (await screen.findByText(title, {}, { timeout: 5000 })).closest(".state"),
      ).toHaveTextContent(/trigger event while a version is live/);
      expectNoAction(title);
      // The Activity section's empty state above already offers it.
      expect(screen.getAllByRole("link", { name: "All workflows" })).toHaveLength(1);
    });

    it("shows Waiting until as None for a quarantined run, whatever the API holds", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [{ ...QUARANTINED_RUN, waitingUntil: T0 + 9 * DAY }] }),
      });
      await runsShown();
      expect(cells(rowsOf(caption)[0]!)[3]).toBe("None");
    });

    it("keeps a space between the workflow and its version, also where its link is a flex box on touch", () => {
      expect(declarationsOf(componentsCss, ".workflow-version")).toMatch(/column-gap:/);
    });

    it("says every exit and failure reason runs.list gives in words", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({
          runs: [
            { ...EXITED_RUN, id: "run_a", reason: "condition_not_met" },
            { ...EXITED_RUN, id: "run_b", reason: "exit_step" },
            { ...EXITED_RUN, id: "run_c", reason: "workflow_stopped" },
            { ...FAILED_RUN, id: "run_d", reason: "version_missing" },
            { ...FAILED_RUN, id: "run_e", reason: "step_missing" },
          ],
        }),
      });
      await runsShown();
      expect(
        rowsOf(caption)
          .map((row) => cells(row)[1])
          .sort(),
      ).toEqual([
        "Exited: condition not met",
        "Exited: exit step",
        "Exited: workflow stopped",
        "Failed: step missing",
        "Failed: version missing",
      ]);
    });

    it("shows a status the dashboard does not know as the API gives it, in mono", async () => {
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: customerProject({ runs: [{ ...WAITING_RUN, status: "paused" as Run["status"] }] }),
      });
      await runsShown();
      expect(within(rowsOf(caption)[0]!).getByText("paused")).toHaveClass("mono");
    });

    it("reads the runs on their own: a failure is the section's alert, with Try again", async () => {
      const user = userEvent.setup();
      const client = customerProject({ runs: [WAITING_RUN] });
      const listRuns = vi
        .fn(client.listRuns)
        .mockRejectedValueOnce(new ProjectError("internal_error"));
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: { ...client, listRuns },
      });
      await shown();
      expect(await within(runsRegion()).findByRole("alert")).toHaveTextContent(
        "Could not load the runs",
      );
      // The rest of the page stays.
      expect(screen.getByRole("region", { name: "Activity" })).toBeInTheDocument();
      await user.click(within(runsRegion()).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(rowsOf(caption)).toHaveLength(1));
    });

    it("says it is loading the runs while their read is out", async () => {
      const client = customerProject({ runs: [WAITING_RUN] });
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: { ...client, listRuns: () => new Promise<never>(() => {}) },
      });
      await shown();
      expect(within(runsRegion()).getByRole("status")).toHaveTextContent("Loading the runs");
    });

    it("reads the runs again on Refresh", async () => {
      const user = userEvent.setup();
      const client = customerProject({ runs: [WAITING_RUN] });
      const listRuns = vi.fn(client.listRuns);
      renderAt(`/customers/${ADA.id}`, {
        workspaces: withProject(),
        project: { ...client, listRuns },
      });
      await runsShown();
      // Named for what it reads, so the page has one button named "Refresh", the page's own.
      expect(screen.getAllByRole("button", { name: "Refresh" })).toHaveLength(1);
      await user.click(within(runsRegion()).getByRole("button", { name: "Refresh runs" }));
      await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
    });
  });
});
