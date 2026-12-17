// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page, TrackedEvent } from "../src/project/project-client";
import { ProjectError } from "../src/project/fake-project-client";
import { formatTime } from "../src/ui/format";
import { deferred, renderAt, stubWorkspaces } from "./render";
import {
  activityLines as activity,
  ADA,
  BEN,
  customer,
  customerProject,
  DELIVERED,
  DELIVERED_LINE,
  event,
  SIGNUP,
  SKIPPED,
  SKIPPED_LINE,
  UPLOAD,
} from "./customer-fixtures";
import { PROJECT, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const MINUTE = 60_000;
/** When the first answer arrives, when Refresh is pressed, and when its answer arrives. */
const FIRST = Date.UTC(2026, 10, 22, 9, 5);
const PRESSED = FIRST + 3 * MINUTE;
const LATER = FIRST + 7 * MINUTE;

function answersArriveAt(epochMs: number) {
  return vi.spyOn(Date, "now").mockReturnValue(epochMs);
}

async function names(table: string) {
  const found = await screen.findByRole("table", { name: table });
  return within(found)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]!.textContent);
}

const refreshButton = () => screen.getByRole("button", { name: "Refresh" });
// The page's own, the first: a section that reads on its own, such as Customer's Runs, has
// another below it.
const readLine = () => screen.getAllByText(/^Read at /)[0]!;

describe("the time of day a page was read", () => {
  it("is hours and minutes, without seconds or a date", () => {
    expect(formatTime(FIRST + 20_000)).toBe(formatTime(FIRST));
    expect(formatTime(FIRST + 24 * 60 * MINUTE)).toBe(formatTime(FIRST));
    expect(formatTime(LATER)).not.toBe(formatTime(FIRST));
  });
});

describe("Refresh on Events", () => {
  it("says when the events on screen were read", async () => {
    answersArriveAt(FIRST);
    renderAt("/events", { workspaces: withProject(), project: customerProject() });
    await names("Events");
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(FIRST)}`);
    expect(readLine()).toHaveAttribute("role", "status");
    expect(readLine()).toHaveClass("numeric");
    // Refresh is not the page's primary action.
    expect(refreshButton()).not.toHaveClass("button-primary");
  });

  it("reads the first page again, and changes the time only when the answer arrives", async () => {
    const user = userEvent.setup();
    const now = answersArriveAt(FIRST);
    const client = customerProject({ events: [SIGNUP] });
    const again = deferred<Page<TrackedEvent>>();
    const listEvents = vi
      .fn(client.listEvents)
      .mockImplementationOnce(client.listEvents)
      .mockReturnValueOnce(again.promise);
    renderAt("/events", { workspaces: withProject(), project: { ...client, listEvents } });
    expect(await names("Events")).toEqual(["signup.completed"]);

    now.mockReturnValue(PRESSED);
    await user.click(refreshButton());
    // While it reads: the rows and their time stay, and the button keeps the focus.
    await waitFor(() => expect(readLine()).toHaveTextContent("Reading again…"));
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(FIRST)}`);
    expect(await names("Events")).toEqual(["signup.completed"]);
    expect(refreshButton()).toHaveAttribute("aria-disabled", "true");
    expect(refreshButton()).not.toBeDisabled();
    expect(refreshButton()).toHaveFocus();
    // A second press while it reads does not read again.
    await user.click(refreshButton());
    expect(listEvents).toHaveBeenCalledTimes(2);
    expect(listEvents.mock.calls[1]).toEqual([PROJECT.id, {}]);

    // The time is the answer's, not the press's.
    now.mockReturnValue(LATER);
    again.resolve({ items: [UPLOAD, SIGNUP], nextCursor: null });
    await waitFor(async () =>
      expect(await names("Events")).toEqual(["file.uploaded", "signup.completed"]),
    );
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(LATER)}`);
    expect(readLine()).not.toHaveTextContent("Reading again…");
    expect(refreshButton()).toHaveAttribute("aria-disabled", "false");
    expect(refreshButton()).toHaveFocus();
    expect(screen.getByText("All 2 events shown.")).toBeInTheDocument();
  });

  it("keeps the rows and their time when a refresh fails, and says so", async () => {
    const user = userEvent.setup();
    const now = answersArriveAt(FIRST);
    const client = customerProject({ events: [SIGNUP] });
    const listEvents = vi
      .fn(client.listEvents)
      .mockImplementationOnce(client.listEvents)
      .mockRejectedValueOnce(new TypeError("network"));
    renderAt("/events", { workspaces: withProject(), project: { ...client, listEvents } });
    await names("Events");

    now.mockReturnValue(LATER);
    await user.click(refreshButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not refresh the events. The dashboard could not reach the server.",
    );
    expect(await names("Events")).toEqual(["signup.completed"]);
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(FIRST)}`);
    expect(refreshButton()).toHaveFocus();

    // Refresh reads again, and its answer takes the alert away.
    await user.click(refreshButton());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(LATER)}`);
    expect(refreshButton()).toHaveFocus();
  });

  it("says why a refused refresh failed", async () => {
    const user = userEvent.setup();
    const client = customerProject({ events: [SIGNUP] });
    const listEvents = vi
      .fn(client.listEvents)
      .mockImplementationOnce(client.listEvents)
      .mockRejectedValueOnce(new ProjectError("forbidden"));
    renderAt("/events", { workspaces: withProject(), project: { ...client, listEvents } });
    await names("Events");
    await user.click(refreshButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not refresh the events. Your role in this workspace may have changed.",
    );
    expect(await names("Events")).toEqual(["signup.completed"]);
  });

  it("drops the pages read after the first, and a page that answers after the refresh", async () => {
    const user = userEvent.setup();
    const client = customerProject({ events: [event(1), event(2), event(3)], pageSize: 2 });
    const stale = deferred<Page<TrackedEvent>>();
    const listEvents = vi
      .fn(client.listEvents)
      .mockImplementationOnce(client.listEvents)
      .mockReturnValueOnce(stale.promise);
    renderAt("/events", { workspaces: withProject(), project: { ...client, listEvents } });
    await names("Events");
    await user.click(screen.getByRole("button", { name: "Load more events" }));
    expect(screen.getByRole("button", { name: "Loading more…" })).toBeInTheDocument();

    await user.click(refreshButton());
    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Load more events" })).toBeInTheDocument(),
    );
    await act(async () => {
      stale.resolve({ items: [{ ...event(0), name: "stale.page" }], nextCursor: null });
      await stale.promise;
    });
    expect(screen.getByText("Showing 2 events.")).toBeInTheDocument();
    expect(screen.queryByText("stale.page")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is there for an empty list, where a refresh shows the first event", async () => {
    const user = userEvent.setup();
    const now = answersArriveAt(FIRST);
    const events: TrackedEvent[] = [];
    renderAt("/events", { workspaces: withProject(), project: customerProject({ events }) });
    expect(await screen.findByText("No events yet")).toBeInTheDocument();
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(FIRST)}`);

    events.push(SIGNUP);
    now.mockReturnValue(LATER);
    await user.click(refreshButton());
    await waitFor(async () => expect(await names("Events")).toEqual(["signup.completed"]));
    expect(screen.queryByText("No events yet")).toBeNull();
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(LATER)}`);
  });

  it("is not there while the page loads, after it failed, or with no project", async () => {
    const first = deferred<Page<TrackedEvent>>();
    const client = customerProject();
    const listEvents = vi.fn(() => first.promise);
    const view = renderAt("/events", {
      workspaces: withProject(),
      project: { ...client, listEvents },
    });
    expect(await screen.findByText("Loading the events…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    await waitFor(() => expect(listEvents).toHaveBeenCalled());
    first.reject(new TypeError("network"));
    expect(await screen.findByText("Could not load the events")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(screen.queryByText(/^Read at /)).toBeNull();
    view.unmount();

    renderAt("/events", { workspaces: stubWorkspaces(), project: client });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("reads again only when asked: nothing polls", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const workspaces = withProject();
    const listProjects = vi.spyOn(workspaces, "listProjects");
    const client = customerProject();
    const listEvents = vi.fn(client.listEvents);
    renderAt("/events", { workspaces, project: { ...client, listEvents } });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole("table", { name: "Events" })).toBeInTheDocument();
    const reads = [listProjects.mock.calls.length, listEvents.mock.calls.length];
    await act(() => vi.advanceTimersByTimeAsync(60 * MINUTE));
    expect([listProjects.mock.calls.length, listEvents.mock.calls.length]).toEqual(reads);
    expect(listEvents).toHaveBeenCalledTimes(1);
  });
});

describe("Refresh on Customers", () => {
  it("reads the first page of customers again and says when", async () => {
    const user = userEvent.setup();
    const now = answersArriveAt(FIRST);
    const customers = [ADA];
    const client = customerProject({ customers });
    const listCustomers = vi.fn(client.listCustomers);
    renderAt("/customers", { workspaces: withProject(), project: { ...client, listCustomers } });
    expect(await names("Customers")).toEqual([ADA.id]);
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(FIRST)}`);

    customers.push(BEN);
    now.mockReturnValue(LATER);
    await user.click(refreshButton());
    await waitFor(async () => expect(await names("Customers")).toEqual([BEN.id, ADA.id]));
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(LATER)}`);
    expect(refreshButton()).toHaveFocus();
    expect(listCustomers.mock.calls).toEqual([[PROJECT.id], [PROJECT.id]]);
  });

  it("keeps the customers when a refresh fails", async () => {
    const user = userEvent.setup();
    const client = customerProject({ customers: [ADA, BEN, customer(9)], pageSize: 2 });
    const listCustomers = vi
      .fn(client.listCustomers)
      .mockImplementationOnce(client.listCustomers)
      .mockRejectedValueOnce(new TypeError("network"));
    renderAt("/customers", { workspaces: withProject(), project: { ...client, listCustomers } });
    await names("Customers");
    await user.click(refreshButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh the customers.");
    expect(await names("Customers")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Load more customers" })).toBeInTheDocument();
  });
});

describe("Refresh on a customer's page", () => {
  const PAGE = `/customers/${ADA.id}`;

  it("reads the customer, their messages and their events again, and says when", async () => {
    const user = userEvent.setup();
    const now = answersArriveAt(FIRST);
    const customers = [ADA];
    const events = [SIGNUP];
    const messages = [DELIVERED];
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ customers, events, messages }),
    });
    expect(await activity()).toEqual([DELIVERED_LINE, "Event signup.completed received"]);
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(FIRST)}`);

    customers[0] = { ...ADA, email: "ada@new.example.test" };
    events.push({ ...UPLOAD, customerId: ADA.id });
    messages.push(SKIPPED);
    now.mockReturnValue(LATER);
    await user.click(refreshButton());
    await waitFor(async () =>
      expect(await activity()).toEqual([
        SKIPPED_LINE,
        "Event file.uploaded received; its properties are too large to show",
        DELIVERED_LINE,
        "Event signup.completed received",
      ]),
    );
    expect(screen.getByText("ada@new.example.test")).toBeInTheDocument();
    expect(readLine()).toHaveTextContent(`Read at ${formatTime(LATER)}`);
    expect(refreshButton()).toHaveFocus();
  });

  it("drops the activity read after the first pages, and a page that answers after the refresh", async () => {
    const user = userEvent.setup();
    const client = customerProject({
      messages: [],
      events: [event(1), event(2), event(3)],
      pageSize: 2,
    });
    const stale = deferred<Page<TrackedEvent>>();
    const listEvents = vi
      .fn(client.listEvents)
      .mockImplementationOnce(client.listEvents)
      .mockReturnValueOnce(stale.promise);
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, listEvents } });
    await activity();
    await user.click(screen.getByRole("button", { name: "Load more entries" }));
    expect(screen.getByRole("button", { name: "Loading more…" })).toBeInTheDocument();

    await user.click(refreshButton());
    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Load more entries" })).toBeInTheDocument(),
    );
    await act(async () => {
      stale.resolve({ items: [{ ...event(0), name: "stale.page" }], nextCursor: null });
      await stale.promise;
    });
    expect(screen.getByText("Showing 2 entries.")).toBeInTheDocument();
    expect(screen.queryByText("stale.page")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the customer on screen when a refresh fails", async () => {
    const user = userEvent.setup();
    const client = customerProject();
    const getCustomer = vi
      .fn(client.getCustomer)
      .mockImplementationOnce(client.getCustomer)
      .mockRejectedValueOnce(new ProjectError("not_found"));
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, getCustomer } });
    await activity();
    await user.click(refreshButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh the customer.");
    expect(screen.getByText(ADA.email!)).toBeInTheDocument();
    expect(await activity()).toHaveLength(3);
  });
});
