// SPDX-License-Identifier: AGPL-3.0-only
import { createFakeProjectClient } from "../src/project/fake-project-client";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt, stubWorkspaces } from "./render";
import {
  ADA,
  customerProject,
  event,
  expectCursorsFromEachPageBefore,
  SIGNUP,
  UPLOAD,
} from "./customer-fixtures";
import { expectNoAction } from "./empty-state";
import { PROJECT, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = "/events";

async function rows() {
  const table = await screen.findByRole("table", { name: "Events" });
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBeGreaterThan(1));
  return within(table).getAllByRole("row").slice(1);
}

function cells(row: HTMLElement) {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

describe("Events", () => {
  it("lists each event, newest first, with its customer and properties", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject() });
    const table = await screen.findByRole("table", { name: "Events" });
    const [upload, signup] = await rows();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Event", "Customer", "Received", "Properties", "Workflow uses"]);
    // On a narrow frame each event is a block, its values after their column's name.
    expect(table.closest(".table-wrap")).toHaveClass("table-stack");
    expect(within(upload!).getAllByRole("cell")[1]).toHaveAttribute("data-label", "Customer");
    expect(cells(upload!)[0]).toBe("file.uploaded");
    expect(within(upload!).getByRole("link", { name: "user_ben" })).toHaveAttribute(
      "href",
      "/customers/user_ben",
    );
    expect(cells(upload!)[3]).toBe("Too large to show");
    expect(
      screen.getByText("Properties longer than 2,048 characters are not listed."),
    ).toBeInTheDocument();
    expect(within(signup!).getByText("signup.completed")).toHaveAttribute("data-author-text");
    expect(within(signup!).getByText("2 properties")).toBeInTheDocument();
    // JSON says what it is, so it is not tinted.
    expect(signup!.querySelector("details")).toHaveTextContent('"source": "ads"');
    expect(table.querySelector(".tag, .chip, [data-author-text='tinted'], code")).toBeNull();
    expect(screen.getByRole("main").querySelector(".page-header p")).toBeNull();
  });

  it("says None for an event with no properties", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ events: [{ ...SIGNUP, properties: {} }] }),
    });
    const [row] = await rows();
    expect(cells(row!)[3]).toBe("None");
  });

  it("never renders an event's name or property values as HTML", async () => {
    renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({
        events: [{ ...SIGNUP, name: "<b>bold</b>", properties: { html: "<img src=x>" } }],
      }),
    });
    const [row] = await rows();
    expect(row!.querySelector("img, b")).toBeNull();
    expect(within(row!).getByText("<b>bold</b>")).toBeInTheDocument();
  });

  it("reads the next page of events by its cursor", async () => {
    const user = userEvent.setup();
    const client = customerProject({
      events: Array.from({ length: 3 }, (_, n) => event(n)),
      pageSize: 2,
    });
    const listEvents = vi.fn(client.listEvents);
    renderAt(PAGE, { workspaces: withProject(), project: { ...client, listEvents } });
    await rows();
    await user.click(screen.getByRole("button", { name: "Load more events" }));
    await waitFor(() => expect(screen.getByText("All 3 events shown.")).toBeInTheDocument());
    expect((await rows()).map((row) => cells(row)[0])).toHaveLength(3);
    expect(
      listEvents.mock.calls.map(([projectId, options]) => [projectId, options?.customerId]),
    ).toEqual([
      [PROJECT.id, undefined],
      [PROJECT.id, undefined],
    ]);
    await expectCursorsFromEachPageBefore(listEvents, ([, options]) => options?.cursor);
  });

  it("says how events appear when there is none, and offers no action", async () => {
    renderAt(PAGE, { workspaces: withProject(), project: customerProject({ events: [] }) });
    const title = await screen.findByText("No events yet");
    expect(title.closest(".state")).toHaveTextContent(
      /^No events yet\s*Your app records events with events\.track, after it adds the customer\.$/,
    );
    expectNoAction("No events yet");
  });

  it("says the workspace has no project yet", async () => {
    renderAt(PAGE, { workspaces: stubWorkspaces(), project: customerProject() });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
  });

  it("links each event to its customer", async () => {
    const user = userEvent.setup();
    const view = renderAt(PAGE, {
      workspaces: withProject(),
      project: customerProject({ events: [UPLOAD, SIGNUP] }),
    });
    await rows();
    await user.click(screen.getByRole("link", { name: ADA.id }));
    await waitFor(() => expect(view.location()).toBe(`/customers/${ADA.id}`));
  });
});

it("opens an observed event's live trigger and distinguishes events without workflow uses", async () => {
  const user = userEvent.setup();
  const project = createFakeProjectClient({
    events: { [PROJECT.id]: [SIGNUP, UPLOAD] },
    workflows: { [PROJECT.id]: [WELCOME] },
  });
  renderAt(PAGE, { workspaces: withProject(), project });
  const [upload, signup] = await rows();
  await user.click(
    within(upload!).getByRole("button", { name: "View workflow uses of file.uploaded" }),
  );
  expect(await screen.findByText("No matching workflows found.")).toBeVisible();
  await user.click(
    within(signup!).getByRole("button", { name: "View workflow uses of signup.completed" }),
  );
  const link = await screen.findByRole("link", { name: "Welcome series · Live v2" });
  expect(link).toHaveAttribute("href", "/workflows/wf_welcome?version=2&node=trigger");
  await user.click(link);
  expect(await screen.findByRole("region", { name: "Trigger" })).toBeVisible();
});

it("checks later pages for event uses and retains a matching draft when the published version cannot be read", async () => {
  const user = userEvent.setup();
  const client = createFakeProjectClient({
    pageSize: 1,
    events: { [PROJECT.id]: [SIGNUP] },
    workflows: {
      [PROJECT.id]: [
        {
          ...WELCOME,
          id: "z-newest",
          liveVersion: null,
          versions: WELCOME.versions.map((v) => ({
            ...v,
            definition: { ...v.definition, trigger: { type: "event", event: "other" } },
          })),
        },
        WELCOME,
      ],
    },
  });
  vi.spyOn(client, "getWorkflowVersion").mockRejectedValueOnce(new Error("unavailable"));
  renderAt(PAGE, { project: client, workspaces: withProject() });
  await user.click(
    await screen.findByRole("button", { name: "View workflow uses of signup.completed" }),
  );
  expect(await screen.findByText("No matching workflows in the pages checked.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Load more workflows" }));
  expect(await screen.findByRole("link", { name: "Welcome series · Draft v3" })).toBeVisible();
  expect(screen.getByText("Some published versions could not be read.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Check workflows again" }));
  await user.click(await screen.findByRole("button", { name: "Load more workflows" }));
  expect(await screen.findByRole("link", { name: "Welcome series · Draft v3" })).toBeVisible();
  expect(screen.queryByText("Some published versions could not be read.")).toBeNull();
});
