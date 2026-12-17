// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { customerProject, ADA, DELIVERED } from "./customer-fixtures";
import { withProject, WELCOME, PROJECT } from "./workflow-fixtures";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { deferred, renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";

it("opens search with the keyboard and finds a customer without putting the email in a result URL", async () => {
  const user = userEvent.setup();
  const project = customerProject();
  const lookup = vi.spyOn(project, "getCustomerByEmail");
  renderAt("/events", { workspaces: withProject(), project });
  await screen.findByRole("link", { name: "Search workspace" });
  await user.keyboard("{Meta>}k{/Meta}");
  const input = await screen.findByRole("searchbox", { name: /Customer email/ });
  expect(input).toHaveFocus();
  await user.type(input, ADA.email! + "{Enter}");
  const link = await screen.findByRole("link", { name: ADA.id });
  expect(link).toHaveAttribute("href", "/customers/" + ADA.id);
  expect(lookup).toHaveBeenCalledWith(PROJECT.id, ADA.email);
});

it("shows matching workflows by name and opens a message by exact ID", async () => {
  const user = userEvent.setup();
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, { ...WELCOME, id: "wf_other" }] },
    messages: { [PROJECT.id]: [{ ...DELIVERED, id: "msg_" + "a".repeat(32) }] },
  });
  renderAt("/search", { workspaces: withProject(), project });
  const input = await screen.findByRole("searchbox", { name: /Customer email/ });
  await user.type(input, "WELCOME{Enter}");
  const matches = await screen.findAllByRole("link", { name: /Welcome series/ });
  expect(matches.map((link) => link.getAttribute("href")).sort()).toEqual([
    "/workflows/wf_other",
    "/workflows/wf_welcome",
  ]);
  await user.clear(input);
  await user.type(input, "msg_" + "a".repeat(32) + "{Enter}");
  expect(await screen.findByRole("link", { name: "msg_" + "a".repeat(32) })).toHaveAttribute(
    "href",
    "/messages/msg_" + "a".repeat(32),
  );
});

it("opens a customer whose identifier is their email without exposing it in a result URL", async () => {
  const user = userEvent.setup();
  const customer = { ...ADA, id: ADA.email! };
  renderAt("/search", {
    workspaces: withProject(),
    project: customerProject({ customers: [customer] }),
  });
  await user.type(await screen.findByRole("searchbox"), customer.id + "{Enter}");
  const open = await screen.findByRole("button", { name: customer.id });
  await user.click(open);
  expect(await screen.findByText("Subscribed")).toBeInTheDocument();
});

it("clears a pending result when the query is edited", async () => {
  const user = userEvent.setup();
  const project = customerProject();
  const pending = deferred<typeof ADA>();
  const lookup = vi.spyOn(project, "getCustomerByEmail").mockReturnValue(pending.promise);
  renderAt("/search", { workspaces: withProject(), project });
  const input = await screen.findByRole("searchbox");
  await user.type(input, ADA.email! + "{Enter}");
  expect(lookup).toHaveBeenCalled();
  await user.clear(input);
  pending.resolve(ADA);
  await user.type(input, "missing workflow{Enter}");
  expect(await screen.findByText("No matches in this workspace.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: ADA.id })).toBeNull();
});

it("discards a lookup if its workspace changes before the customer answer arrives", async () => {
  const user = userEvent.setup();
  const second = { ...TEST_WORKSPACE, id: "ws_other", name: "Other workspace" };
  const project = customerProject();
  const pending = deferred<typeof ADA>();
  const lookup = vi.spyOn(project, "getCustomerByEmail").mockReturnValue(pending.promise);
  const workspaces = stubWorkspaces({
    listWorkspaces: async () => [TEST_WORKSPACE, second],
    listProjects: async (id) => [id === second.id ? { ...PROJECT, id: "prj_other" } : PROJECT],
  });
  renderAt("/search", { workspaces, project });
  await user.type(await screen.findByRole("searchbox"), ADA.email! + "{Enter}");
  await waitFor(() => expect(lookup).toHaveBeenCalledWith(PROJECT.id, ADA.email));
  await user.click(screen.getByRole("button", { name: /Acme/ }));
  await user.click(await screen.findByRole("button", { name: /Other workspace/ }));
  await act(async () => pending.resolve(ADA));
  expect(screen.queryByRole("link", { name: ADA.id })).toBeNull();
  expect(screen.queryByDisplayValue(ADA.email!)).toBeNull();
});

it("finds a workflow beyond the most recent hundred", async () => {
  const user = userEvent.setup();
  const project = createFakeProjectClient({
    workflows: {
      [PROJECT.id]: Array.from({ length: 101 }, (_, i) => ({
        ...WELCOME,
        id: "wf_" + i,
        name: i === 100 ? "Older than one hundred" : "Recent",
      })),
    },
  });
  renderAt("/search", { workspaces: withProject(), project });
  await user.type(await screen.findByRole("searchbox"), "Older than one hundred{Enter}");
  expect(await screen.findByRole("link", { name: /Older than one hundred/ })).toBeInTheDocument();
});

it("keeps the native editing shortcut in form fields", async () => {
  const user = userEvent.setup();
  renderAt("/customers", { workspaces: withProject(), project: customerProject() });
  const email = await screen.findByRole("textbox", { name: /email/i });
  await user.click(email);
  await user.keyboard("{Control>}k{/Control}");
  expect(email).toHaveFocus();
  expect(screen.queryByRole("searchbox", { name: /workflow name/i })).toBeNull();
});
