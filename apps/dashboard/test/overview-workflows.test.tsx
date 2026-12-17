// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { MetricsQuery } from "../src/project/project-client";
import { byWorkflow, figures, type WorkflowGroup } from "./metrics-fixtures";
import { deferred, renderAt, stubWorkspaces } from "./render";
import { readMessagesLink } from "../src/pages/messages/message-list-link";
import { shownText } from "./text";
import { PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// The Overview's last 30 days (DESIGN.md, "Figures and the chart"): a sentence and one table of
// the workflows, with the Delivery section's figures as its columns. Its chart, and the opens and
// clicks, are in overview-chart.test.tsx.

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

/** Welcome: 3 of 120 bounced (2.5%), High. Trial: 1 of 20 (5%), too few for a mark. */
const GROUPS: WorkflowGroup[] = [
  { ...figures({ ok: 19, bounced: 1 }), workflowId: TRIAL.id },
  { ...figures({ ok: 116, pending: 1, bounced: 3, inProgress: 4 }), workflowId: WELCOME.id },
  { ...figures({ ok: 2 }), workflowId: null },
];

function seeded(groups: WorkflowGroup[] = GROUPS) {
  const asked: MetricsQuery[] = [];
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, TRIAL] },
    metrics: {
      [PROJECT.id]: (query) => {
        asked.push(query);
        return byWorkflow(query, groups);
      },
    },
  });
  return { project, asked };
}

/** The table of the workflows; the chart has its own, of the days. */
const BY_WORKFLOW = { name: "Messages sent in the last 30 days, by workflow" };

const lastDays = async () =>
  within(await screen.findByRole("region", { name: "Sending" })).findByRole("region", {
    name: "Last 30 days",
  });

describe("the Overview's last 30 days, by workflow", () => {
  it("asks metrics.get for the last 30 days by workflow, in the browser's zone", async () => {
    const { project, asked } = seeded();
    renderAt("/", { workspaces: withProject(), project });
    await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    // Strictly, so a field the Overview does not ask for, even one left undefined, fails, and
    // so the ranged read is asked exactly once.
    expect(asked.filter((query) => query.from !== undefined)).toStrictEqual([
      {
        from: Date.UTC(2026, 9, 24),
        to: Date.UTC(2026, 10, 23),
        timezone: "UTC",
        groupBy: "workflow",
        interval: "day",
      },
    ]);
  });

  it("says the period, and how many were sent and delivered in all", async () => {
    const { project } = seeded();
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    await within(section).findByRole("table", BY_WORKFLOW);
    expect(section).toHaveTextContent(
      "Oct 24 to Nov 22, 2026 · days in UTC · by the day each message was first attempted, or created if it never was",
    );
    expect(section).toHaveTextContent(
      "142 sent of 146 messages created · 97.3%. List the delivered messages: 137 delivered of 142 sent · 96.5%.",
    );
  });

  // DESIGN.md, Figures and the chart (The Overview): the delivered of sent is the delivery rate's
  // count. A delivery reported for a message with no Send event is in `delivered` but not in the
  // rate, and a message delivered and then complained about is in the rate but not in
  // `delivered_ok`, so the three differ here.
  it("says the delivered of sent from the rate, not the delivered of every message", async () => {
    const { project } = seeded([
      {
        ...figures({ ok: 20, pending: 1, bounced: 1, deliveredThenComplained: 2 }),
        workflowId: WELCOME.id,
      },
    ]);
    const answer = project.getMetrics.bind(project);
    const withUnsent = <F extends { delivered: number }>(f: F): F => ({
      ...f,
      delivered: f.delivered + 5,
    });
    vi.spyOn(project, "getMetrics").mockImplementation(async (id, query) => {
      const metrics = await answer(id, query);
      if (metrics.report === null) return metrics;
      const { total, groups } = metrics.report;
      return {
        ...metrics,
        report: { ...metrics.report, total: withUnsent(total), groups: groups.map(withUnsent) },
      };
    });
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    const table = await within(section).findByRole("table", BY_WORKFLOW);
    // delivered 27, delivered_ok 20, the rate's count 22. The cells: Workflow, Sent, Delivered.
    expect(section).toHaveTextContent("22 delivered of 24 sent · 91.7%.");
    expect(within(table).getAllByRole("row")[1]!.querySelectorAll("td")[2]).toHaveTextContent(
      "22 of 24 sent · 91.7%",
    );
  });

  it("lists the workflows, the most sent first, each with its shares of sent", async () => {
    const { project } = seeded();
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", {
      name: "Messages sent in the last 30 days, by workflow",
    });
    expect(
      within(table)
        .getAllByRole("row")
        .map((row) => shownText(row)),
    ).toEqual([
      "WorkflowSentDeliveredBouncedComplained",
      `Welcome series${WELCOME.id}High` +
        "List the sent messages of Welcome series: 120 of 124 messages created · 96.8%" +
        "List the delivered messages of Welcome series: 116 of 120 sent · 96.7%List the bounced messages of Welcome series: 3 of 120 sent · 2.5%High0 of 120 sent · 0.0%",
      `Trial ending${TRIAL.id}` +
        "List the sent messages of Trial ending: 20 of 20 messages created · 100.0%" +
        "List the delivered messages of Trial ending: 19 of 20 sent · 95.0%List the bounced messages of Trial ending: 1 of 20 sent · 5.0%0 of 20 sent · 0.0%",
      "Not from a workflow" + "2 of 2 messages created" + "2 of 2 sent0 of 2 sent0 of 2 sent",
    ]);
  });

  it("does not link the bounced or complained of messages from no workflow", async () => {
    // messages.list has no filter for them: a link without a workflow would list the whole project's.
    const { project } = seeded([
      { ...figures({ ok: 19, bounced: 1 }), workflowId: TRIAL.id },
      { ...figures({ ok: 5, bounced: 2, complained: 1 }), workflowId: null },
    ]);
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    const row = within(table).getByRole("row", { name: /^Not from a workflow/ });
    expect(row).toHaveTextContent("5 of 8 sent2 of 8 sent1 of 8 sent");
    expect(within(row).queryByRole("link")).toBeNull();
  });

  // DESIGN.md: 2% or more of at least 100 sent; a hint that pauses nothing.
  it("marks a bounce share of 2% or more as High only from 100 sent, and says what it means", async () => {
    const { project } = seeded();
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    const table = await within(section).findByRole("table", BY_WORKFLOW);
    // In the Bounced cell; a copy beside the name, hidden from screen readers, shows where the table scrolls.
    const high = table.querySelectorAll(".overview-bounced .status");
    expect(high).toHaveLength(1);
    expect(high[0]).toHaveTextContent("High");
    expect(high[0]).toHaveAttribute("data-tone", "danger");
    expect(table.querySelector(".overview-high-narrow")).toHaveAttribute("aria-hidden", "true");
    expect(section).toHaveTextContent(
      '"High" marks a bounce share of 2% or more once at least 100 were sent. It is a hint and pauses nothing.',
    );
  });

  it("links each workflow to its Delivery section on the same days", async () => {
    const { project } = seeded();
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    expect(within(table).getByRole("link", { name: "Welcome series" })).toHaveAttribute(
      "href",
      `/workflows/${WELCOME.id}?period=30d&interval=day&tz=UTC&tab=metrics#delivery`,
    );
  });

  it("names a workflow by its ID when the workflows could not be read", async () => {
    const { project } = seeded();
    vi.spyOn(project, "listWorkflows").mockRejectedValue(new ProjectError("internal_error"));
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    expect(within(table).getByRole("link", { name: WELCOME.id })).toBeInTheDocument();
  });

  it("says when no message was created in the period, with no table", async () => {
    const { project } = seeded([]);
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    expect(
      await within(section).findByText("No messages were created from Oct 24 to Nov 22, 2026."),
    ).toBeInTheDocument();
    expect(within(section).queryByRole("table", BY_WORKFLOW)).toBeNull();
  });

  it("says why when it cannot be read, politely, and Try again reads again", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    const answer = project.getMetrics.bind(project);
    let fail = true;
    vi.spyOn(project, "getMetrics").mockImplementation((id, query) => {
      if (query === undefined || !fail) return answer(id, query);
      fail = false;
      return Promise.reject(new ProjectError("forbidden"));
    });
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    const line = await within(section).findByText(/^Could not read the last 30 days\./);
    expect(line).toHaveAttribute("role", "status");
    expect(within(section).queryByRole("alert")).toBeNull();
    await user.click(within(section).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(within(section).getByRole("table", BY_WORKFLOW)).toBeInTheDocument(),
    );
  });

  it("marks 2 bounced of 100 sent, but not 2 of 99 or 1 of 100", async () => {
    const { project } = seeded([
      { ...figures({ ok: 98, bounced: 2 }), workflowId: WELCOME.id },
      { ...figures({ ok: 97, bounced: 2 }), workflowId: TRIAL.id },
      { ...figures({ ok: 99, bounced: 1 }), workflowId: "nudge" },
    ]);
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.querySelector(".overview-bounced .status") !== null)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("says None sent for a workflow whose messages were all skipped or failed", async () => {
    const { project } = seeded([
      { ...figures({ skipped: { unsubscribed: 3 } }), workflowId: WELCOME.id },
    ]);
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    const table = await within(section).findByRole("table", BY_WORKFLOW);
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent(
      `Welcome series${WELCOME.id}0 of 3 messages created${"None sent".repeat(3)}`,
    );
    expect(section).toHaveTextContent("0 sent of 3 messages created.");
    expect(section).not.toHaveTextContent("delivered of");
  });

  it("waits for the workflows' names, so a row is never named by its ID and then renamed", async () => {
    const { project } = seeded();
    const summaries = await project.listWorkflows(PROJECT.id);
    const listed = deferred<typeof summaries>();
    vi.spyOn(project, "listWorkflows").mockReturnValue(listed.promise);
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    // The figures are read: the all-time totals, read by the same client, are on screen.
    await screen.findByRole("list", { name: "Sending totals" });
    expect(within(section).getByText("Loading the last 30 days…")).toBeInTheDocument();
    expect(within(section).queryByRole("table", BY_WORKFLOW)).toBeNull();
    listed.resolve(summaries);
    const table = await within(section).findByRole("table", BY_WORKFLOW);
    expect(within(table).getByRole("link", { name: "Welcome series" })).toBeInTheDocument();
  });

  it("shows no last 30 days when there is no project", async () => {
    renderAt("/", { workspaces: stubWorkspaces({ listProjects: () => Promise.resolve([]) }) });
    expect(
      await screen.findByText("No project yet, so nothing has been sent."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Last 30 days" })).toBeNull();
  });

  it("names by its ID a workflow beyond those Needs attention read", async () => {
    const { project } = seeded([{ ...figures({ ok: 5 }), workflowId: "wf_older" }]);
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    expect(within(table).getByRole("link", { name: "wf_older" })).toBeInTheDocument();
  });

  it("says the server may not know the browser's zone when it refuses the period", async () => {
    const { project } = seeded();
    const answer = project.getMetrics.bind(project);
    vi.spyOn(project, "getMetrics").mockImplementation((id, query) =>
      query === undefined
        ? answer(id, query)
        : Promise.reject(new ProjectError("validation_error")),
    );
    renderAt("/", { workspaces: withProject(), project });
    expect(
      await within(await lastDays()).findByText(
        "Could not read the last 30 days. The server refused the period or the time zone. This browser's time zone may be one the server does not know.",
      ),
    ).toBeInTheDocument();
  });

  it("opens a workflow's page at its Delivery section", async () => {
    const user = userEvent.setup();
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const { project } = seeded();
      renderAt("/", { workspaces: withProject(), project });
      const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
      await user.click(within(table).getByRole("link", { name: "Welcome series" }));
      const delivery = await screen.findByRole("region", { name: "Delivery" });
      await waitFor(() => expect(scrolled).toContain(delivery));
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("links a workflow's figures with the period metrics.get was asked for, and the row's workflow", async () => {
    const { project, asked } = seeded([
      { ...figures({ ok: 10, bounced: 1, deliveredThenComplained: 1 }), workflowId: WELCOME.id },
    ]);
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    const query = asked.find((one) => one.from !== undefined)!;
    const links = within(table).getAllByRole("link", { name: /^List the/ });
    expect(links).toHaveLength(4);
    for (const link of links) {
      const { filters } = readMessagesLink(
        new URL(link.getAttribute("href")!, "http://x").searchParams,
      );
      expect([filters.workflowId, filters.from, filters.to]).toEqual([
        WELCOME.id,
        query.from,
        query.to,
      ]);
    }
  });

  it("links a workflow's bounced and complained messages of the 30 days, and no count of none", async () => {
    const { project } = seeded([
      {
        ...figures({ ok: 116, pending: 1, bounced: 3, deliveredThenComplained: 1 }),
        workflowId: WELCOME.id,
      },
      { ...figures({ ok: 2 }), workflowId: null },
    ]);
    renderAt("/", { workspaces: withProject(), project });
    const table = await within(await lastDays()).findByRole("table", BY_WORKFLOW);
    const period = `from=${Date.UTC(2026, 9, 24)}&to=${Date.UTC(2026, 10, 23)}&tz=UTC`;
    expect(
      within(table)
        .getAllByRole("link")
        .filter((link) => link.getAttribute("href")!.startsWith("/messages"))
        .map((link) => [shownText(link), link.getAttribute("href")]),
    ).toEqual([
      [
        "List the sent messages of Welcome series: 121 of 121 messages created · 100.0%",
        `/messages?engagement=sent&workflowId=${WELCOME.id}&${period}`,
      ],
      [
        "List the delivered messages of Welcome series: 117 of 121 sent · 96.7%",
        `/messages?engagement=sent_delivered&workflowId=${WELCOME.id}&${period}`,
      ],
      [
        "List the bounced messages of Welcome series: 3 of 121 sent · 2.5%",
        `/messages?engagement=sent_bounced&workflowId=${WELCOME.id}&${period}`,
      ],
      [
        "List the complained messages of Welcome series: 1 of 121 sent · 0.8%",
        `/messages?engagement=sent_complained&workflowId=${WELCOME.id}&${period}`,
      ],
    ]);
  });
});
