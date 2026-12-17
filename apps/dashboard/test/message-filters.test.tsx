// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliveryPeriod } from "../src/metrics/period";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import type { Message, Page } from "../src/project/project-client";
import { ADA, DELIVERED, SKIPPED } from "./customer-fixtures";
import { deferred, renderAt } from "./render";
import { PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// The filter controls of Messages (DESIGN.md, "Customers, Customer, Message and Events"): they
// show the link's filters, and a change writes a new link, read afresh from its first page.

// 22 Nov 2026, noon UTC, in a browser in Auckland.
const NOW = Date.UTC(2026, 10, 22, 12);
const BROWSER_ZONE = "Pacific/Auckland";

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...resolvedOptions.call(this), timeZone: BROWSER_ZONE };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function seeded(messages: Message[] = [DELIVERED, SKIPPED]) {
  const project = createFakeProjectClient({
    messages: { [PROJECT.id]: messages },
    workflows: { [PROJECT.id]: [WELCOME, TRIAL] },
  });
  const listMessages = vi.spyOn(project, "listMessages");
  const asked = () => listMessages.mock.calls.map(([, query]) => query);
  return { project, asked };
}

const filters = () => screen.findByRole("group", { name: "Filters" });

function select(name: string) {
  return screen.getByRole("combobox", { name });
}

/** The words of a select's options. */
function options(name: string) {
  return within(select(name))
    .getAllByRole("option")
    .map((option) => option.textContent);
}

/** The words of a select's chosen option. */
function chosen(name: string) {
  const element = select(name) as HTMLSelectElement;
  return element.selectedOptions[0]!.textContent;
}

describe("the filters of Messages", () => {
  it("has a labelled select for each filter, and Step only once a workflow is chosen", async () => {
    const { project } = seeded();
    renderAt("/messages", { workspaces: withProject(), project });
    const group = await filters();
    // Each has a visible label.
    expect(
      within(group)
        .getAllByRole("combobox")
        .map((control) => document.querySelector(`label[for="${control.id}"]`)?.textContent),
    ).toEqual(["State", "Reason", "Delivery or engagement", "Workflow", "Period"]);
    expect(chosen("State")).toBe("Any state");
    expect(chosen("Reason")).toBe("Any reason");
    expect(chosen("Delivery or engagement")).toBe("Any delivery or engagement");
    expect(chosen("Workflow")).toBe("Any workflow");
    expect(chosen("Period")).toBe("Any time");
    expect(screen.queryByRole("combobox", { name: "Step" })).toBeNull();
  });

  it("offers the API's states, reasons and engagements in words, and the project's workflows", async () => {
    const { project } = seeded();
    renderAt("/messages", { workspaces: withProject(), project });
    await filters();
    expect(options("State")).toEqual([
      "Any state",
      "Queued",
      "Waiting",
      "Sending",
      "Accepted",
      "Outcome unknown",
      "Failed",
      "Skipped",
    ]);
    expect(options("Reason")).toContain("Unsubscribed");
    expect(options("Reason")).toContain("The outcome stayed unknown");
    expect(options("Delivery or engagement")).toEqual([
      "Any delivery or engagement",
      "Sent",
      "Sent and reported delivered",
      "Sent and bounced",
      "Sent and complained about",
      "Sent with open tracking and opened by a person (estimate)",
      "Sent with a tracked link and clicked by a person (estimate)",
      "Bounced",
      "Complained",
      "Unsubscribed by its own link",
      "Clicked, a machine's click included",
      "Clicked, not by a machine (an estimate)",
      "Opened, a machine's open included (an estimate)",
      "Opened, not by a machine (an estimate)",
    ]);
    await waitFor(() =>
      expect(options("Workflow")).toEqual(["Any workflow", "Trial ending", "Welcome series"]),
    );
    expect(options("Period")).toEqual(["Any time", "Last 7 days", "Last 30 days", "Last 90 days"]);
  });

  it("shows a drill-down link's filters, and a period no preset matches in words", async () => {
    const { project } = seeded();
    const from = Date.UTC(2026, 9, 23, 22);
    const to = Date.UTC(2026, 10, 21, 23);
    renderAt(
      `/messages?engagement=bounced&workflowId=${WELCOME.id}&stepId=send&from=${from}&to=${to}&tz=Europe/Berlin`,
      { workspaces: withProject(), project },
    );
    await filters();
    expect(chosen("Delivery or engagement")).toBe("Bounced");
    await waitFor(() => expect(chosen("Workflow")).toBe("Welcome series"));
    expect(chosen("Period")).toBe("Oct 24 to Nov 21, 2026");
    expect(options("Period")).toEqual([
      "Any time",
      "Last 7 days",
      "Last 30 days",
      "Last 90 days",
      "Oct 24 to Nov 21, 2026",
    ]);
    await waitFor(() => expect(chosen("Step")).toBe("send"));
  });

  it("shows a preset when the link's period is one, in the link's zone", async () => {
    const { project } = seeded();
    const { from, to } = deliveryPeriod("30d", "Europe/Berlin", NOW);
    renderAt(`/messages?from=${from}&to=${to}&tz=Europe/Berlin`, {
      workspaces: withProject(),
      project,
    });
    await filters();
    expect(chosen("Period")).toBe("Last 30 days");
    expect(options("Period")).toHaveLength(4);
  });

  it("writes a change to the link, reads afresh from the first page, and Back returns to the last filters", async () => {
    const user = userEvent.setup();
    const { project, asked } = seeded();
    const view = renderAt(`/messages?customerId=${ADA.id}`, { workspaces: withProject(), project });
    await filters();
    await user.selectOptions(select("State"), "skipped");
    expect(view.location()).toBe(`/messages?state=skipped&customerId=${ADA.id}`);
    await waitFor(() => expect(asked().at(-1)).toEqual({ state: "skipped", customerId: ADA.id }));
    await user.selectOptions(select("Reason"), "unsubscribed");
    expect(view.location()).toBe(
      `/messages?state=skipped&reason=unsubscribed&customerId=${ADA.id}`,
    );

    await view.back();
    await waitFor(() => expect(chosen("Reason")).toBe("Any reason"));
    expect(chosen("State")).toBe("Skipped");
    expect(view.location()).toBe(`/messages?state=skipped&customerId=${ADA.id}`);
  });

  it("writes a preset's days in the browser's zone, and Any time drops the period", async () => {
    const user = userEvent.setup();
    const { project, asked } = seeded();
    const view = renderAt("/messages", { workspaces: withProject(), project });
    await filters();
    await user.selectOptions(select("Period"), "7d");
    const { from, to } = deliveryPeriod("7d", BROWSER_ZONE, NOW);
    expect(view.location()).toBe(
      `/messages?from=${from}&to=${to}&tz=${encodeURIComponent(BROWSER_ZONE)}`,
    );
    await waitFor(() => expect(asked().at(-1)).toEqual({ from, to }));
    expect(chosen("Period")).toBe("Last 7 days");
    await user.selectOptions(select("Period"), "");
    expect(view.location()).toBe("/messages");
  });

  it("replaces a drill-down's own period when another is chosen", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const view = renderAt(
      `/messages?from=${Date.UTC(2026, 9, 1)}&to=${Date.UTC(2026, 9, 5)}&tz=UTC`,
      { workspaces: withProject(), project },
    );
    await filters();
    expect(chosen("Period")).toBe("Oct 1 to Oct 4, 2026");
    await user.selectOptions(select("Period"), "30d");
    const { from, to } = deliveryPeriod("30d", BROWSER_ZONE, NOW);
    expect(view.location()).toBe(
      `/messages?from=${from}&to=${to}&tz=${encodeURIComponent(BROWSER_ZONE)}`,
    );
    expect(options("Period")).toHaveLength(4);
  });

  it("offers the chosen workflow's steps, and a change of workflow drops its step and version", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const view = renderAt("/messages", { workspaces: withProject(), project });
    await filters();
    await waitFor(() => expect(options("Workflow")).toHaveLength(3));
    await user.selectOptions(select("Workflow"), WELCOME.id);
    expect(view.location()).toBe(`/messages?workflowId=${WELCOME.id}`);
    await waitFor(() => expect(options("Step")).toEqual(["Any step", "wait", "send"]));
    await user.selectOptions(select("Step"), "send");
    expect(view.location()).toBe(`/messages?workflowId=${WELCOME.id}&stepId=send`);

    await view.navigate(`/messages?workflowId=${WELCOME.id}&version=2&stepId=send`);
    await filters();
    await user.selectOptions(select("Workflow"), TRIAL.id);
    expect(view.location()).toBe(`/messages?workflowId=${TRIAL.id}`);
    await user.selectOptions(select("Workflow"), "");
    expect(view.location()).toBe("/messages");
    expect(screen.queryByRole("combobox", { name: "Step" })).toBeNull();
  });

  it("keeps a code or workflow the link names that it does not offer, as given", async () => {
    const { project } = seeded();
    renderAt("/messages?workflowId=wf_gone&stepId=old-step", {
      workspaces: withProject(),
      project,
    });
    await filters();
    await waitFor(() => expect(chosen("Workflow")).toBe("wf_gone"));
    await waitFor(() => expect(chosen("Step")).toBe("old-step"));
  });

  it("shows Step for a link with a step and no workflow, so the refused step can be taken off", async () => {
    const user = userEvent.setup();
    const { project, asked } = seeded();
    const view = renderAt("/messages?stepId=send", { workspaces: withProject(), project });
    expect(await screen.findByText("The list does not take these filters")).toBeInTheDocument();
    expect(chosen("Step")).toBe("send");
    await user.selectOptions(select("Step"), "");
    expect(view.location()).toBe("/messages");
    await screen.findByRole("table", { name: "Messages" });
    // Step is gone with the step: the focus goes to Workflow, beside where it was, not the page.
    expect(select("Workflow")).toHaveFocus();
    expect(asked().at(-1)).toEqual({});
  });

  it("labels Step once a workflow is chosen", async () => {
    const { project } = seeded();
    renderAt(`/messages?workflowId=${WELCOME.id}`, { workspaces: withProject(), project });
    await filters();
    const step = select("Step");
    expect(document.querySelector(`label[for="${step.id}"]`)?.textContent).toBe("Step");
  });

  it("stays usable on a refused link: a change reads the list", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const view = renderAt("/messages?engagement=converted", { workspaces: withProject(), project });
    expect(await screen.findByText("The list does not take these filters")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Filters" })).toBeInTheDocument();
    await user.selectOptions(select("Delivery or engagement"), "bounced");
    expect(view.location()).toBe("/messages?engagement=bounced");
    expect(await screen.findByText("No messages match these filters")).toBeInTheDocument();
    expect(screen.queryByText("The list does not take these filters")).toBeNull();
  });

  it("never adds a page of the last filters, still being read, to the list of new ones", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const older = deferred<Page<Message>>();
    vi.spyOn(project, "listMessages").mockImplementation(async (_, query) => {
      if (query.state === "skipped") return { items: [SKIPPED], nextCursor: null };
      if (query.cursor !== undefined) return older.promise;
      return { items: [DELIVERED], nextCursor: "c1" };
    });
    renderAt("/messages", { workspaces: withProject(), project });
    await user.click(await screen.findByRole("button", { name: "Load more messages" }));
    await user.selectOptions(select("State"), "skipped");
    await waitFor(() => expect(chosen("State")).toBe("Skipped"));
    const table = await screen.findByRole("table", { name: "Messages" });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    older.resolve({ items: [{ ...DELIVERED, id: "msg_old" }], nextCursor: null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const rows = within(screen.getByRole("table", { name: "Messages" })).getAllByRole("row");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent("Skipped: unsubscribed");
    expect(screen.queryByRole("link", { name: /msg_old/ })).toBeNull();
    expect(document.querySelector('a[href="/messages/msg_old"]')).toBeNull();
  });

  it("stays above the list while another link is read, and Show all messages clears it", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const view = renderAt("/messages?state=skipped", { workspaces: withProject(), project });
    await screen.findByRole("table", { name: "Messages" });
    await user.click(screen.getByRole("link", { name: "Show all messages" }));
    expect(view.location()).toBe("/messages");
    await waitFor(() => expect(chosen("State")).toBe("Any state"));
  });
});
