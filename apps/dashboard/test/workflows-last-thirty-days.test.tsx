// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Metrics, MetricsQuery } from "../src/project/project-client";
import { byWorkflow, figures, type WorkflowGroup } from "./metrics-fixtures";
import { deferred, renderAt } from "./render";
import { cellUnder } from "./table-cell";
import { shownText } from "./text";
import { expectFiguresCount } from "./figures-count";
// Read as text: vitest.config.ts keeps this stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import { PENDING, PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// The last 30 days on Workflows (DESIGN.md, "Workflows and Workflow"): each workflow's Sent, of
// the messages created, and Delivered, of sent, as the Overview and the Delivery section count
// them, each linking to that workflow's Delivery section on the same days.

// 22 Nov 2026, noon UTC: the last 30 days in UTC are 24 Oct to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  // The browser's zone: UTC.
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...resolvedOptions.call(this), timeZone: "UTC" };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = "/workflows";
const DELIVERY = "?period=30d&interval=day&tz=UTC&tab=metrics#delivery";

/** Welcome: 120 sent of 124 created, 116 delivered. Messages of no workflow are no row here. */
const GROUPS: WorkflowGroup[] = [
  { ...figures({ ok: 116, pending: 1, bounced: 3, inProgress: 4 }), workflowId: WELCOME.id },
  { ...figures({ ok: 2 }), workflowId: null },
];

function seeded(groups: WorkflowGroup[] = GROUPS, workflows = [WELCOME, TRIAL]) {
  const asked: MetricsQuery[] = [];
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: workflows },
    metrics: {
      [PROJECT.id]: (query) => {
        asked.push(query);
        return byWorkflow(query, groups);
      },
    },
  });
  return { project, asked };
}

async function table() {
  const found = await screen.findByRole("table", { name: "Workflows" });
  await waitFor(() => expect(within(found).getAllByRole("row").length).toBeGreaterThan(1));
  return found;
}

/** The row of the workflow named `name`. */
async function row(name: string) {
  const link = await within(await table()).findByRole("link", { name });
  return link.closest("tr")!;
}

/**
 * The row of `name` once its figures have arrived. The row is found once, then its cells are
 * waited on, with room for a loaded machine: a find inside a wait restarts on every retry.
 */
async function withFigures(name: string) {
  const tr = await row(name);
  await waitFor(() => expect(lastThirtyDays(tr)[0]).not.toBe(""), { timeout: 5000 });
  return tr;
}

/** The text of the row's Sent and Delivered cells, as it reads. */
function lastThirtyDays(tr: HTMLElement): string[] {
  return ["Sent, last 30 days", "Delivered, last 30 days"].map((header) =>
    shownText(cellUnder(tr, header)),
  );
}

describe("the last 30 days on Workflows", () => {
  it("asks metrics.get once for the last 30 days by workflow, in the browser's zone", async () => {
    const { project, asked } = seeded();
    renderAt(PAGE, { workspaces: withProject(), project });
    await withFigures("Welcome series");
    expect(asked).toStrictEqual([
      {
        from: Date.UTC(2026, 9, 24),
        to: Date.UTC(2026, 10, 23),
        timezone: "UTC",
        groupBy: "workflow",
      },
    ]);
  });

  it("gives each workflow its Sent, of the messages created, and Delivered, of sent", async () => {
    const { project } = seeded();
    renderAt(PAGE, { workspaces: withProject(), project });
    expect(lastThirtyDays(await withFigures("Welcome series"))).toEqual([
      "Delivery of Welcome series, sent: 120 of 124 messages created · 96.8%",
      "Delivery of Welcome series, delivered: 116 of 120 sent · 96.7%",
    ]);
  });

  // Issue #192: the delivered count can hold a message with no Send event; its rate of sent
  // counts sent messages only, so the share is the rate's.
  it("shows the delivery rate's count, not the delivered total, over sent", async () => {
    const welcome = { ...figures({ ok: 40 }), workflowId: WELCOME.id };
    const { project } = seeded([{ ...welcome, delivered: 41 }]);
    renderAt(PAGE, { workspaces: withProject(), project });
    expect(lastThirtyDays(await withFigures("Welcome series"))[1]).toBe(
      "Delivery of Welcome series, delivered: 40 of 40 sent · 100.0%",
    );
  });

  it("links each figure to the workflow's Delivery section on the same days", async () => {
    const { project } = seeded();
    renderAt(PAGE, { workspaces: withProject(), project });
    const welcome = await withFigures("Welcome series");
    const links = within(welcome).getAllByRole("link", { name: /^Delivery of Welcome series, / });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/workflows/${WELCOME.id}${DELIVERY}`,
      `/workflows/${WELCOME.id}${DELIVERY}`,
    ]);
    // Underlined, as every figure one can open, and as tall as a button on touch: the stylesheet
    // has both rules for the link's class, so a renamed class cannot drop them unnoticed.
    const css = componentsCss.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const link of links) {
      const name = link.className;
      expect(css).toMatch(
        new RegExp(
          `\\.${name},\\s*\\.${name}:visited\\s*\\{[^}]*text-decoration-line:\\s*underline`,
        ),
      );
      expect(css).toMatch(new RegExp(`\\.table \\.${name},[^{]*\\{[^}]*min-height:\\s*2\\.75rem`));
    }
    // The share wraps between its words in this table, so the figures fit beside the versions.
    const sent = links[0]!;
    expect(sent.querySelector(".muted.numeric")).toHaveTextContent(/of 124 messages created/);
    expect(css).toMatch(
      new RegExp(
        `\\.workflows-table td \\.${sent.className} \\.muted\\.numeric\\s*\\{[^}]*white-space:\\s*normal`,
      ),
    );
  });

  it("says None for a workflow with no message in the period, linked to nothing", async () => {
    const { project } = seeded();
    renderAt(PAGE, { workspaces: withProject(), project });
    await withFigures("Welcome series");
    const trial = await row("Trial ending");
    expect(lastThirtyDays(trial)).toEqual(["None", "None sent"]);
    expect(within(trial).queryByRole("link", { name: /^Delivery of/ })).toBeNull();
  });

  it("gives the sent share of a workflow that sent none, and no delivered share", async () => {
    const { project } = seeded([
      { ...figures({ skipped: { unsubscribed: 3 } }), workflowId: TRIAL.id },
    ]);
    renderAt(PAGE, { workspaces: withProject(), project });
    expect(lastThirtyDays(await withFigures("Trial ending"))).toEqual([
      "Delivery of Trial ending, sent: 0 of 3 messages created",
      "None sent",
    ]);
  });

  it("says the period and how it is counted under the table", async () => {
    const { project } = seeded();
    renderAt(PAGE, { workspaces: withProject(), project });
    await table();
    expect(
      await screen.findByText(
        "Last 30 days: Oct 24 to Nov 22, 2026 · days in UTC · by the day each message was first attempted, or created if it never was",
      ),
    ).toHaveClass("muted");
  });

  it("shows the workflows before the figures arrive, and says it is reading them", async () => {
    const answer = deferred<Metrics>();
    const { project } = seeded();
    vi.spyOn(project, "getMetrics").mockReturnValue(answer.promise);
    renderAt(PAGE, { workspaces: withProject(), project });
    const welcome = await row("Welcome series");
    expect(lastThirtyDays(welcome)).toEqual(["", ""]);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the last 30 days…");
    // What the figures count shows with them, not before.
    expect(screen.queryByText("How delivery and engagement are counted")).toBeNull();
    answer.resolve(byWorkflow({ from: 0, to: 1, timezone: "UTC" }, GROUPS));
    await waitFor(() => expect(lastThirtyDays(welcome)[0]).toMatch(/created/), { timeout: 5000 });
    expect(screen.queryByText("Loading the last 30 days…")).toBeNull();
  });

  it("says why when the figures cannot be read, politely, and Try again reads again", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const answer = project.getMetrics.bind(project);
    let fail = true;
    vi.spyOn(project, "getMetrics").mockImplementation((id, query) => {
      if (!fail) return answer(id, query);
      fail = false;
      return Promise.reject(new ProjectError("validation_error"));
    });
    renderAt(PAGE, { workspaces: withProject(), project });
    const status = await screen.findByText(/^Could not read the last 30 days\./);
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(
      "Could not read the last 30 days. The server refused the period or the time zone. This browser's time zone may be one the server does not know.",
    );
    // The workflows stay, and the page has no alert: the figures are not what it lists.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(lastThirtyDays(await row("Welcome series"))).toEqual(["", ""]);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await withFigures("Welcome series");
    expect(screen.queryByText(/Could not read/)).toBeNull();
  });

  // After what a reviewer acts on, the status, approval and versions, and before the trigger
  // event and the date; Status and Pending approval stay first, so their copies keep their widths.
  it("puts the figures after the live and latest versions", async () => {
    const { project } = seeded(GROUPS, [{ ...WELCOME, pendingApproval: PENDING }]);
    renderAt(PAGE, { workspaces: withProject(), project });
    const found = await table();
    expect(
      within(found)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual([
      "Workflow",
      "Status",
      "Pending approval",
      "Live version",
      "Latest version",
      "Sent, last 30 days",
      "Delivered, last 30 days",
      "Trigger event",
      "Updated",
    ]);
  });

  // DESIGN.md: "High" marks a bounced figure; Workflows shows none, so it has no mark and no copy.
  it("has no High mark: the list shows no bounced figure", async () => {
    const welcome = { ...figures({ ok: 100, bounced: 10 }), workflowId: WELCOME.id };
    const { project } = seeded([welcome]);
    renderAt(PAGE, { workspaces: withProject(), project });
    await withFigures("Welcome series");
    expect(within(await table()).queryByText("High")).toBeNull();
  });

  it("explains under the table what Sent and Delivered count, in a native disclosure", async () => {
    const { project } = seeded();
    renderAt(PAGE, { workspaces: withProject(), project });
    await withFigures("Welcome series");
    expectFiguresCount(document.body);
  });

  it("has no disclosure while no workflow is listed", async () => {
    const { project } = seeded(GROUPS, []);
    renderAt(PAGE, { workspaces: withProject(), project });
    await screen.findByText("No workflows yet");
    expect(screen.queryByText("How delivery and engagement are counted")).toBeNull();
  });
});
