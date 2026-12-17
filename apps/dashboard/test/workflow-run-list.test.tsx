// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Page, Run } from "../src/project/project-client";
import { formatDateTime } from "../src/ui/format";
import { deferred, renderAt } from "./render";
import {
  BEN,
  COMPLETED_RUN,
  EXITED_RUN,
  expectCursorsFromEachPageBefore,
  QUARANTINED_RUN,
  run,
  WAITING_RUN,
} from "./customer-fixtures";
import { emptyStateAction, expectNoAction } from "./empty-state";
import { DAY, PROJECT, T0, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// The Runs section of the workflow page (DESIGN.md, "Workflows and Workflow"): who is in the
// workflow now, and who was, with a status filter that reads and writes the link.

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const WORKFLOW = `/workflows/${WELCOME.id}`;
/** The workflow's page on its Runs tab. */
const PAGE = `${WORKFLOW}?tab=runs`;
const CAPTION = `Runs of ${WELCOME.name}`;

/** A run of welcome, as `of` is but in WELCOME. */
function inWelcome(of: Run, changes: Partial<Run> = {}): Run {
  return { ...of, workflowId: WELCOME.id, ...changes };
}

const WAITING = inWelcome(WAITING_RUN, { version: 2 });
const STUCK = inWelcome(QUARANTINED_RUN, { version: 2, customerId: BEN.id });
const COMPLETED = inWelcome(COMPLETED_RUN);
const EXITED = inWelcome(EXITED_RUN);

function project(
  runs: Run[],
  { pageSize, runScanLimit }: { pageSize?: number; runScanLimit?: number } = {},
) {
  return createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, TRIAL] },
    runs: { [PROJECT.id]: runs },
    ...(pageSize === undefined ? {} : { pageSize }),
    ...(runScanLimit === undefined ? {} : { runScanLimit }),
  });
}

function open(path = PAGE, client = project([WAITING, STUCK, COMPLETED, EXITED])) {
  return renderAt(path, { workspaces: withProject(), project: client });
}

const section = () => screen.findByRole("region", { name: "Runs" }, { timeout: 5000 });

function rows() {
  return within(screen.getByRole("table", { name: CAPTION }))
    .getAllByRole("row")
    .slice(1);
}

function cells(row: HTMLElement) {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

async function listed() {
  await section();
  await screen.findByRole("table", { name: CAPTION });
  return rows().map(cells);
}

describe("the workflow page's Runs tab", () => {
  it("is a tab between Metrics and Versions, named in the link, which #runs opens too", async () => {
    const view = open(`${WORKFLOW}#runs`);
    await section();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Overview",
      "Workflow",
      "Metrics",
      "Runs",
      "Versions",
      "Settings",
    ]);
    expect(screen.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
    // The address names the tab, keeping the fragment, as #241's earlier links do.
    await waitFor(() => expect(view.location()).toBe(`${PAGE}#runs`));
  });

  it("lists who is in the workflow now by default, the quarantined among them", async () => {
    const client = project([WAITING, STUCK, COMPLETED, EXITED]);
    const listRuns = vi.fn(client.listRuns);
    open(PAGE, { ...client, listRuns });
    await section();
    expect(await listed()).toEqual([
      [
        BEN.id,
        "Quarantined",
        "wait-a-day, in wf_welcome v2",
        "None",
        formatDateTime(T0 + 5 * DAY),
        "v2",
      ],
      [
        WAITING.customerId,
        "Waiting",
        "wait-a-day, in wf_welcome v2",
        formatDateTime(T0 + 5 * DAY),
        formatDateTime(T0 + 4 * DAY),
        "v2",
      ],
    ]);
    expect(
      within(screen.getByRole("table", { name: CAPTION }))
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Customer", "Status", "Step", "Waiting until", "Started", "Version"]);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveDisplayValue(
      "In the workflow now",
    );
    expect(listRuns).toHaveBeenCalledWith(PROJECT.id, {
      workflowId: WELCOME.id,
      status: "waiting",
    });
    expect(screen.getByText(/stopped advancing after repeated failures/)).toBeInTheDocument();
  });

  it("links each customer to their page, and each step to the version the run pinned", async () => {
    open();
    await listed();
    const [first] = rows();
    expect(within(first!).getByRole("link", { name: BEN.id })).toHaveAttribute(
      "href",
      `/customers/${BEN.id}`,
    );
    expect(
      within(first!).getByRole("link", { name: "wait-a-day, in wf_welcome v2" }),
    ).toHaveAttribute("href", `/workflows/${WELCOME.id}?version=2&step=wait-a-day`);
  });

  it("writes another status to the link, and drops it again for the default", async () => {
    const user = userEvent.setup();
    const view = open();
    await listed();
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Completed");
    await waitFor(() => expect(view.location()).toBe(`${PAGE}&runStatus=completed`));
    await waitFor(() => expect(rows().map((row) => cells(row)[1])).toEqual(["Completed"]));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "In the workflow now",
    );
    await waitFor(() => expect(view.location()).toBe(PAGE));
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it("lists every status, with the reason a run exited, for Any status", async () => {
    open(`${PAGE}&runStatus=all`);
    await section();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(rows().map((row) => cells(row)[1])).toEqual([
      "Quarantined",
      "Waiting",
      "Exited: condition not met",
      "Completed",
    ]);
  });

  it("says the list does not take a status it does not know, with no read and no Try again", async () => {
    const client = project([WAITING]);
    const listRuns = vi.fn(client.listRuns);
    open(`${PAGE}&runStatus=paused`, { ...client, listRuns });
    const runs = await section();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("paused");
    const title = "The list does not take these filters";
    expect(within(runs).getByText(title).closest(".state")).toHaveTextContent(/under Status/);
    expectNoAction(title);
    expect(listRuns).not.toHaveBeenCalled();
  });

  it("says so too when the server refuses the filter, with no Try again", async () => {
    const client = project([WAITING]);
    const listRuns = vi.fn(client.listRuns).mockRejectedValue(new ProjectError("validation_error"));
    open(`${PAGE}&runStatus=failed`, { ...client, listRuns });
    const runs = await section();
    const title = "The list does not take these filters";
    await within(runs).findByText(title);
    expectNoAction(title);
    expect(within(runs).queryByRole("alert")).toBeNull();
  });

  it("shows the loading status, not the runs of the filter before, until the new answer", async () => {
    const user = userEvent.setup();
    const client = project([WAITING, STUCK, COMPLETED, EXITED]);
    const later = deferred<Page<Run>>();
    const listRuns = vi.fn(client.listRuns);
    open(PAGE, { ...client, listRuns });
    await listed();
    listRuns.mockReturnValueOnce(later.promise);
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "Completed");
    const runs = await section();
    await waitFor(() =>
      expect(within(runs).getByRole("status")).toHaveTextContent("Loading the runs"),
    );
    expect(screen.queryByRole("table", { name: CAPTION })).toBeNull();
    later.resolve({ items: [COMPLETED], nextCursor: null });
    await waitFor(() => expect(rows().map((row) => cells(row)[1])).toEqual(["Completed"]));
  });

  it("opens the step a run is at on this page, keeping the period and the filter", async () => {
    const user = userEvent.setup();
    const atSend = inWelcome(WAITING_RUN, { version: 1, currentStepId: "send" });
    const view = open(`${PAGE}&period=7d&runStatus=all`, project([atSend]));
    await section();
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.click(screen.getByRole("link", { name: "send, in wf_welcome v1" }));
    expect(await screen.findByRole("region", { name: "Step 2: Send email" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Steps of version 1" })).toBeInTheDocument();
    // On Steps, as a link to a version opens it, with the rest of the page's link kept.
    await waitFor(() =>
      expect(view.location()).toBe(`${WORKFLOW}?period=7d&runStatus=all&tab=steps`),
    );
    expect(screen.getByRole("tab", { name: "Workflow" })).toHaveAttribute("aria-selected", "true");
    // Back on Runs, the same link opens the step again, its panel open afresh.
    await user.click(screen.getByRole("tab", { name: "Runs" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.click(screen.getByRole("link", { name: "send, in wf_welcome v1" }));
    expect(await screen.findByRole("region", { name: "Step 2: Send email" })).toBeInTheDocument();
  });

  it("says no one is in the workflow now, and Show all runs moves the focus to the filter", async () => {
    const user = userEvent.setup();
    const view = open(PAGE, project([COMPLETED]));
    await section();
    const show = emptyStateAction(await findTitle("No one is in the workflow now"), {
      button: "Show all runs",
    });
    await user.click(show);
    await waitFor(() => expect(view.location()).toBe(`${PAGE}&runStatus=all`));
    await waitFor(() => expect(rows()).toHaveLength(1));
    const filter = screen.getByRole("combobox", { name: "Status" });
    expect(filter).toHaveDisplayValue("Any status");
    expect(filter).toHaveFocus();
  });

  it("says no run has the status chosen, with Show all runs", async () => {
    open(`${PAGE}&runStatus=failed`, project([COMPLETED]));
    await section();
    emptyStateAction(await findTitle("No runs are failed"), { button: "Show all runs" });
  });

  it("says how a run starts when there is none, with no action that could send", async () => {
    open(`${PAGE}&runStatus=all`, project([]));
    await section();
    const title = await findTitle("No runs yet");
    expectNoAction(title);
    expect(screen.getByText(title).closest(".state")).toHaveTextContent(
      /trigger event of the live version, v2, arrives/,
    );
  });

  it("says no run starts while no version is live", async () => {
    open(`/workflows/${TRIAL.id}?tab=runs&runStatus=all`, project([]));
    await screen.findByRole("region", { name: "Runs" }, { timeout: 5000 });
    expect((await screen.findByText("No runs yet")).closest(".state")).toHaveTextContent(
      "No version is live, so no run starts.",
    );
  });

  it("reads more runs a page at a time with the cursor of the page before", async () => {
    const user = userEvent.setup();
    const client = project(
      [1, 2, 3].map((n) => inWelcome(run(n), { status: "waiting", waitingUntil: T0 + DAY })),
      { pageSize: 2 },
    );
    const listRuns = vi.fn(client.listRuns);
    open(PAGE, { ...client, listRuns });
    await listed();
    expect(screen.getByText("Showing 2 runs.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more runs" }));
    await waitFor(() => expect(screen.getByText("All 3 runs shown.")).toBeInTheDocument());
    expect(rows()).toHaveLength(3);
    await expectCursorsFromEachPageBefore(listRuns, ([, query]) => query.cursor);
  });

  it("says a page read outside the list's order held none, and reads on with Load more", async () => {
    const user = userEvent.setup();
    const runs = [
      inWelcome(run(1)),
      ...[2, 3, 4].map((n) => inWelcome(run(n), { status: "waiting" })),
    ];
    open(`${PAGE}&runStatus=completed`, project(runs, { runScanLimit: 2 }));
    await section();
    await findTitle("None of the runs read so far are completed");
    await user.click(screen.getByRole("button", { name: "Load more runs" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.getByText("All 1 run shown.")).toBeInTheDocument();
  });

  it("says what Load more read when it added none while none are shown, and keeps the focus", async () => {
    const user = userEvent.setup();
    const runs = [
      ...[1, 2, 3].map((n) => inWelcome(run(n), { status: "waiting" })),
      inWelcome(run(4), { status: "waiting" }),
      inWelcome(run(0)),
    ];
    open(`${PAGE}&runStatus=completed`, project(runs, { runScanLimit: 2 }));
    await section();
    await findTitle("None of the runs read so far are completed");
    const more = screen.getByRole("button", { name: "Load more runs" });
    await user.click(more);
    expect(await screen.findByText("Read the next older runs.")).toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it("shows its own error with Try again, and the rest of the page stays", async () => {
    const user = userEvent.setup();
    const client = project([WAITING]);
    const listRuns = vi
      .fn(client.listRuns)
      .mockRejectedValueOnce(new ProjectError("internal_error"));
    open(PAGE, { ...client, listRuns });
    const runs = await section();
    expect(await within(runs).findByRole("alert")).toHaveTextContent("Could not load the runs");
    expect(screen.getByRole("tablist", { name: "Workflow" })).toBeInTheDocument();
    await user.click(within(runs).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
  });

  it("reads the runs again on Refresh", async () => {
    const user = userEvent.setup();
    const client = project([WAITING]);
    const listRuns = vi.fn(client.listRuns);
    open(PAGE, { ...client, listRuns });
    const runs = await section();
    await listed();
    await user.click(within(runs).getByRole("button", { name: "Refresh runs" }));
    await waitFor(() => expect(listRuns).toHaveBeenCalledTimes(2));
  });
});

/** The empty state's title, once it shows. */
async function findTitle(title: string): Promise<string> {
  await screen.findByText(title, {}, { timeout: 5000 });
  return title;
}

it("shows only matching waiting rows, even when a newer version reuses the step ID or pages start empty", async () => {
  const user = userEvent.setup();
  const waiting = (id: string, version: number, step: string, startedAt: number): Run =>
    inWelcome(WAITING_RUN, { id, customerId: id, version, currentStepId: step, startedAt });
  const runs = [
    waiting("new-version", 3, "pause", 200),
    waiting("other-step", 2, "pause-again", 180),
    waiting("in-scope", 2, "pause", 100),
    waiting("too-early", 2, "pause", 99),
  ];
  open(
    PAGE + "&runVersion=2&runStep=pause&startedFrom=100&startedTo=200",
    project(runs, { pageSize: 2 }),
  );
  expect(await screen.findByText("Waiting at pause on v2")).toBeVisible();
  expect(await screen.findByText(/No matching waiting runs on this page/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Load more/i }));
  expect(await screen.findByRole("link", { name: "in-scope" })).toBeVisible();
  for (const id of ["new-version", "other-step", "too-early"]) {
    expect(screen.queryByRole("link", { name: id })).toBeNull();
  }
});

it("lets the reader clear an invalid step filter without listing an unrelated status", async () => {
  const user = userEvent.setup();
  const client = project([WAITING]);
  const read = vi.spyOn(client, "listRuns");
  open(PAGE + "&runStep=pause&runVersion=invalid", client);
  expect(await screen.findByText("This step filter is unavailable")).toBeVisible();
  expect(read).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Remove step filter" }));
  await waitFor(() => expect(read).toHaveBeenCalled());
});
