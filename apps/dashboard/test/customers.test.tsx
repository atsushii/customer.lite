// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Customer, Page, ProjectClient } from "../src/project/project-client";
import { deferred, leaveThenAnswer, renderAt, stubWorkspaces } from "./render";
import { SERVER_BUSY_TEXT, serverBusy } from "./server-busy";
import {
  ADA,
  BEN,
  customer,
  customerProject,
  expectCursorsFromEachPageBefore,
} from "./customer-fixtures";
import { expectNoAction } from "./empty-state";
import { PROJECT, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = "/customers";

async function rows() {
  const table = await screen.findByRole("table", { name: "Customers" });
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBeGreaterThan(1));
  return within(table).getAllByRole("row").slice(1);
}

function cells(row: HTMLElement) {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

describe("Customers", () => {
  it("lists each customer, newest first, with their email and subscription", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    const table = await screen.findByRole("table", { name: "Customers" });
    const [ben, ada] = await rows();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Customer", "Email", "Subscription", "Created", "Updated"]);
    // On a narrow frame each customer is a block, its values after their column's name.
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    expect(within(ben!).getAllByRole("cell")[1]).toHaveAttribute("data-label", "Email");
    expect(cells(ben!).slice(0, 3)).toEqual(["user_ben", "No email", "Unsubscribed"]);
    expect(cells(ada!).slice(0, 3)).toEqual(["user_ada", "ada@example.test", "Subscribed"]);
    expect(within(ada!).getByRole("link", { name: "user_ada" })).toHaveAttribute(
      "href",
      "/customers/user_ada",
    );
    expect(within(ada!).getByText("ada@example.test")).toHaveAttribute("data-author-text", "plain");
    expect(table.querySelector(".tag, .chip, [data-author-text='tinted'], code")).toBeNull();
  });

  it("reads the next page by its cursor, appends it, and says when all are shown", async () => {
    const user = userEvent.setup();
    const client = customerProject({
      customers: Array.from({ length: 5 }, (_, n) => customer(n)),
      pageSize: 2,
    });
    const listCustomers = vi.fn(client.listCustomers);
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, listCustomers } });
    expect((await rows()).map((row) => cells(row)[0])).toEqual(["user_004", "user_003"]);
    expect(screen.getByText("Showing 2 customers.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Load more customers" }));
    await waitFor(() => expect(screen.getByText("Showing 4 customers.")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Load more customers" }));
    await waitFor(() => expect(screen.getByText("All 5 customers shown.")).toBeInTheDocument());
    expect((await rows()).map((row) => cells(row)[0])).toEqual([
      "user_004",
      "user_003",
      "user_002",
      "user_001",
      "user_000",
    ]);
    expect(screen.queryByRole("button", { name: /Load more/ })).toBeNull();
    expect(screen.getByText("All 5 customers shown.")).toHaveFocus();
    expect(listCustomers.mock.calls.map(([projectId]) => projectId)).toEqual([
      PROJECT.id,
      PROJECT.id,
      PROJECT.id,
    ]);
    await expectCursorsFromEachPageBefore(listCustomers, ([, cursor]) => cursor);
  });

  it("keeps the rows and the focus when a page fails, and Load more reads the same cursor again", async () => {
    const user = userEvent.setup();
    const client = customerProject({
      customers: [ADA, BEN, customer(7), customer(8), customer(9)],
      pageSize: 2,
    });
    const listCustomers = vi
      .fn(client.listCustomers)
      .mockImplementationOnce(client.listCustomers)
      .mockRejectedValueOnce(new TypeError("network"));
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, listCustomers } });
    await rows();
    const button = screen.getByRole("button", { name: "Load more customers" });
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load more customers");
    expect(await rows()).toHaveLength(2);
    expect(button).toHaveFocus();
    await user.click(button);
    await waitFor(() => expect(screen.getByText("Showing 4 customers.")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button).toHaveFocus();
    const [, failed, retried] = listCustomers.mock.calls.map(([, cursor]) => cursor);
    expect(retried).toBe(failed);
  });

  it("reads a page once while it loads", async () => {
    const user = userEvent.setup();
    const client = customerProject({ customers: [ADA, BEN, customer(9)], pageSize: 2 });
    const next = deferred<Page<Customer>>();
    const listCustomers = vi
      .fn(client.listCustomers)
      .mockImplementationOnce(client.listCustomers)
      .mockReturnValueOnce(next.promise);
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, listCustomers } });
    await rows();
    const button = screen.getByRole("button", { name: "Load more customers" });
    await user.click(button);
    expect(button).toHaveTextContent("Loading more…");
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    expect(listCustomers).toHaveBeenCalledTimes(2);
    next.resolve({ items: [customer(9)], nextCursor: null });
    await waitFor(() => expect(screen.getByText("All 3 customers shown.")).toBeInTheDocument());
  });

  it("opens a customer by their exact ID", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    await rows();
    const open = screen.getByRole("button", { name: "Open" });
    expect(open).toBeDisabled();
    const field = screen.getByLabelText("Customer ID");
    expect(field).toHaveAttribute("maxlength", "256");
    // Beside the page heading, and it says the ID must be exact.
    expect(field.closest("header")).toContainElement(screen.getByRole("heading", { level: 1 }));
    expect(field).toHaveAccessibleDescription(/exact ID/);
    await user.type(screen.getByLabelText("Customer ID"), "   ");
    expect(open).toBeDisabled();
    await user.type(screen.getByLabelText("Customer ID"), "user/ben");
    await user.click(open);
    // Exactly as typed: an ID may start with a space.
    await waitFor(() => expect(view.location()).toBe("/customers/%20%20%20user%2Fben"));
  });

  it("opens the customer of an email, whatever its case, and keeps the email out of the URL", async () => {
    const user = userEvent.setup();
    const client = customerProject();
    const getCustomerByEmail = vi.spyOn(client, "getCustomerByEmail");
    const view = renderAt(PAGE, { workspaces: withProject(), project: client });
    await rows();
    const find = screen.getByRole("button", { name: "Find" });
    expect(find).toBeDisabled();
    const field = screen.getByLabelText("Email");
    expect(field).toHaveAttribute("type", "email");
    expect(field).toHaveAttribute("maxlength", "320");
    expect(field.closest("header")).toContainElement(screen.getByRole("heading", { level: 1 }));
    expect(field).toHaveAccessibleDescription(/newest/);
    await user.type(field, "  ");
    expect(find).toBeDisabled();
    await user.type(field, "ADA@example.test ");
    await user.click(find);
    await waitFor(() => expect(view.location()).toBe("/customers/user_ada"));
    // Trimmed, as a person may paste an address with a space around it.
    expect(getCustomerByEmail).toHaveBeenCalledWith(PROJECT.id, "ADA@example.test");
    expect(view.location()).not.toMatch(/example/i);
    // Personal data stays in the page's state (ADR 0032).
    for (const storage of [localStorage, sessionStorage]) {
      expect(JSON.stringify({ ...storage })).not.toMatch(/ada@example/i);
    }
  });

  it("says when no customer has the email, and clears it once the email changes", async () => {
    const user = userEvent.setup();
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    await rows();
    const field = screen.getByLabelText("Email");
    await user.type(field, "nobody@example.test");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("No customer has this email.")).toBeInTheDocument();
    // The answer is announced, and the email stays in the field to correct it.
    expect(screen.getByText("No customer has this email.").closest("[role=status]")).not.toBeNull();
    expect(field).toHaveValue("nobody@example.test");
    await user.type(field, "x");
    expect(screen.queryByText("No customer has this email.")).toBeNull();
  });

  it("says what an email the API refuses, or a failed lookup, means, and stays on the page", async () => {
    const user = userEvent.setup();
    const getCustomerByEmail = vi
      .fn<ProjectClient["getCustomerByEmail"]>()
      .mockRejectedValueOnce(new ProjectError("validation_error"))
      .mockRejectedValueOnce(new Error("network down"));
    const view = renderAt(PAGE, {
      workspaces: withProject(),
      project: { ...customerProject(), getCustomerByEmail },
    });
    await rows();
    await user.type(screen.getByLabelText("Email"), "ada@example");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText(/Enter one email address/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(
      await screen.findByText(
        "Could not look the email up. The dashboard could not reach the server.",
      ),
    ).toBeInTheDocument();
    expect(view.location()).toBe(PAGE);
  });

  it("opens only the answer to the email on screen when an earlier lookup answers late", async () => {
    const user = userEvent.setup();
    const late = deferred<Customer>();
    const getCustomerByEmail = vi
      .fn<ProjectClient["getCustomerByEmail"]>()
      .mockReturnValueOnce(late.promise)
      .mockResolvedValue(ADA);
    const view = renderAt(PAGE, {
      workspaces: withProject(),
      project: { ...customerProject(), getCustomerByEmail },
    });
    await rows();
    const field = screen.getByLabelText("Email");
    await user.type(field, "ben@example.test");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("Looking up…")).toBeInTheDocument();
    await user.clear(field);
    expect(screen.queryByText("Looking up…")).toBeNull();
    await act(async () => {
      late.resolve(BEN);
      await late.promise;
    });
    expect(view.location()).toBe(PAGE);
    await user.type(field, "ada@example.test");
    await user.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(view.location()).toBe("/customers/user_ada"));
  });

  it("opens no customer when the lookup answers after the page was left", async () => {
    const user = userEvent.setup();
    const late = deferred<Customer>();
    const view = renderAt(PAGE, {
      workspaces: withProject(),
      project: { ...customerProject(), getCustomerByEmail: () => late.promise },
    });
    await rows();
    const field = screen.getByLabelText("Email");
    await user.type(field, "ada@example.test");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("Looking up…")).toBeInTheDocument();
    await leaveThenAnswer(
      view,
      field,
      () => view.navigate("/events"),
      () => late.resolve(ADA),
    );
    expect(view.location()).toBe("/events");
  });

  it("says the workspace has no project when it is gone by the time of a lookup", async () => {
    const user = userEvent.setup();
    const listProjects = vi.fn().mockResolvedValueOnce([PROJECT]).mockResolvedValue([]);
    const getCustomerByEmail = vi.fn<ProjectClient["getCustomerByEmail"]>();
    renderAt(PAGE, {
      workspaces: stubWorkspaces({ listProjects }),
      project: { ...customerProject(), getCustomerByEmail },
    });
    await rows();
    await user.type(screen.getByLabelText("Email"), "ada@example.test");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("This workspace has no project yet.")).toBeInTheDocument();
    expect(getCustomerByEmail).not.toHaveBeenCalled();
  });

  it("never renders what the app sent as HTML, and has no line that explains its text", async () => {
    const id = '<img src=x onerror="alert(1)">';
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ customers: [{ ...ADA, id, email: "<b>x</b>@example.test" }] }),
    });
    const [row] = await rows();
    expect(row!.querySelector("img, b")).toBeNull();
    expect(within(row!).getByRole("link", { name: id })).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(within(main).queryByText(/text is your app.s data/i)).toBeNull();
    expect(main.querySelector(".page-header p")).toBeNull();
  });

  it("says how customers appear when there is none, and offers no action", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject({ customers: [] }) });
    const title = await screen.findByText("No customers yet");
    expect(title.closest(".state")).toHaveTextContent(
      /^No customers yet\s*Your app adds customers with customers\.upsert\.$/,
    );
    expectNoAction("No customers yet");
    expect(screen.queryByRole("status", { name: /Showing/ })).toBeNull();
  });

  it("says the workspace has no project yet, and reads no customers", async () => {
    const listCustomers = vi.fn(() => Promise.resolve({ items: [], nextCursor: null }));
    renderAt(PAGE, {
      workspaces: stubWorkspaces(),
      project: { ...customerProject(), listCustomers },
    });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
    expect(listCustomers).not.toHaveBeenCalled();
    // No project has a customer to open.
    expect(screen.queryByLabelText("Customer ID")).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it("shows loading, then an error with Try again that reads again", async () => {
    const user = userEvent.setup();
    const first = deferred<Page<Customer>>();
    const listCustomers = vi
      .fn<ProjectClient["listCustomers"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ items: [], nextCursor: null });
    renderAt(PAGE, { workspaces: withProject(), project: { ...customerProject(), listCustomers } });
    await waitFor(() => expect(listCustomers).toHaveBeenCalled());
    expect(screen.getByText("Loading the customers…")).toBeInTheDocument();
    // The lookup is there from the start: it needs no list, and the heading does not move.
    expect(screen.getByLabelText("Customer ID")).toBeInTheDocument();
    first.reject(new ProjectError("forbidden"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the customers");
    expect(screen.getByLabelText("Customer ID")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No customers yet")).toBeInTheDocument();
  });

  it("says the server is busy when the API answers temporarily_unavailable, and Try again reads again", async () => {
    const user = userEvent.setup();
    const listCustomers = vi
      .fn<ProjectClient["listCustomers"]>()
      .mockRejectedValueOnce(serverBusy())
      .mockResolvedValue({ items: [], nextCursor: null });
    renderAt(PAGE, { workspaces: withProject(), project: { ...customerProject(), listCustomers } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the customers");
    expect(alert).toHaveTextContent(SERVER_BUSY_TEXT);
    expect(alert).not.toHaveTextContent("could not reach");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No customers yet")).toBeInTheDocument();
  });

  it("reads the other workspace's project after a switch, and drops the pages read before", async () => {
    const user = userEvent.setup();
    const side = {
      id: "ws_2",
      name: "Side",
      createdAt: 0,
      role: "admin" as const,
      sendApprovalRequired: false,
    };
    const client = createFakeProjectClient({
      customers: { [PROJECT.id]: [ADA, customer(1), customer(2)], prj_2: [BEN] },
      pageSize: 2,
    });
    const listCustomers = vi.fn(client.listCustomers);
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve([
            { id: "ws_1", name: "Acme", createdAt: 0, role: "admin", sendApprovalRequired: false },
            side,
          ]),
        listProjects: (workspaceId) =>
          Promise.resolve([workspaceId === "ws_1" ? PROJECT : { id: "prj_2", createdAt: 0 }]),
      }),
      project: { ...client, listCustomers },
    });
    await rows();
    await user.click(screen.getByRole("button", { name: "Load more customers" }));
    expect(await screen.findByRole("link", { name: "user_ada" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    expect(await screen.findByRole("link", { name: "user_ben" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "user_ada" })).toBeNull();
    expect(screen.queryByRole("link", { name: "user_002" })).toBeNull();
    expect(listCustomers.mock.calls.map(([projectId]) => projectId)).toEqual([
      "prj_1",
      "prj_1",
      "prj_2",
    ]);
  });

  it("never shows a page that answers after a switch to another workspace", async () => {
    const user = userEvent.setup();
    const side = {
      id: "ws_2",
      name: "Side",
      createdAt: 0,
      role: "admin" as const,
      sendApprovalRequired: false,
    };
    const client = createFakeProjectClient({
      customers: { [PROJECT.id]: [ADA, customer(1), customer(2)], prj_2: [BEN] },
      pageSize: 2,
    });
    const late = deferred<Page<Customer>>();
    const listCustomers = vi
      .fn(client.listCustomers)
      .mockImplementationOnce(client.listCustomers)
      .mockReturnValueOnce(late.promise);
    renderAt(PAGE, {
      workspaces: stubWorkspaces({
        listWorkspaces: () =>
          Promise.resolve([
            { id: "ws_1", name: "Acme", createdAt: 0, role: "admin", sendApprovalRequired: false },
            side,
          ]),
        listProjects: (workspaceId) =>
          Promise.resolve([workspaceId === "ws_1" ? PROJECT : { id: "prj_2", createdAt: 0 }]),
      }),
      project: { ...client, listCustomers },
    });
    await rows();
    await user.click(screen.getByRole("button", { name: "Load more customers" }));
    await user.click(screen.getByRole("button", { name: /Acme/ }));
    await user.click(screen.getByRole("button", { name: "Side" }));
    expect(await screen.findByRole("link", { name: "user_ben" })).toBeInTheDocument();
    late.resolve({ items: [ADA], nextCursor: null });
    await late.promise;
    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(2));
    expect(screen.queryByRole("link", { name: "user_ada" })).toBeNull();
  });
});
