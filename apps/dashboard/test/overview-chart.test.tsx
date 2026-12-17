// SPDX-License-Identifier: AGPL-3.0-only
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import type { DeliveryFigures, MetricsQuery } from "../src/project/project-client";
import { readMessagesLink } from "../src/pages/messages/message-list-link";
import { byWorkflow, figures, withEngagement, type WorkflowGroup } from "./metrics-fixtures";
import { renderAt } from "./render";
import { PROJECT, WELCOME, withProject } from "./workflow-fixtures";

// The Overview's last 30 days by day (DESIGN.md, "Figures and the chart"): the one chart of
// message counts, by delivery result, for the whole project; and the human opens and clicks,
// each with its denominator, the opens always with their caveat.

// 22 Nov 2026, noon UTC: the last 30 days in UTC are 24 Oct to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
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

// Fewer had open tracking than were sent, so a share of the sent would show.
const ENGAGED = withEngagement(figures({ ok: 380, pending: 10, bounced: 10 }), {
  openTracked: 360,
  opens: 250,
  humanOpens: 120,
  clickTracked: 380,
  clicks: 50,
  humanClicks: 40,
});

/**
 * Nothing on the first 28 days, then 6 and 4 sent. The days do not add up to the groups' figures:
 * they are independent, so a chart drawn from the totals, or a table from the days, would show.
 */
const DAYS: DeliveryFigures[] = [
  ...Array.from({ length: 28 }, () => figures({})),
  figures({ ok: 5, bounced: 1 }),
  figures({ ok: 3, pending: 1 }),
];

function seeded(groups: WorkflowGroup[], days: DeliveryFigures[] = DAYS) {
  const asked: MetricsQuery[] = [];
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME] },
    metrics: {
      [PROJECT.id]: (query) => {
        asked.push(query);
        return byWorkflow(query, groups, days);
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

describe("the Overview's chart of the last 30 days", () => {
  it("draws a column for each day, by delivery result, with the last day so far", async () => {
    const { project } = seeded([{ ...ENGAGED, workflowId: WELCOME.id }]);
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    const chart = await within(section).findByRole("list", {
      name: "Messages sent each day, by delivery result",
    });
    const columns = within(chart).getAllByRole("listitem");
    expect(columns).toHaveLength(30);
    expect(columns[28]).toHaveTextContent(
      "Nov 21: 6 sent: 5 delivered, no problem; 0 with no delivery result; 1 bounced, complained or rejected",
    );
    expect(columns[29]).toHaveTextContent("Nov 22, so far: 4 sent");
    // One chart a page, and its table under it.
    expect(within(section).getByText("The same figures as a table")).toBeInTheDocument();
    // The workflows' table under it is labelled, so it is not read as the chart's table.
    expect(within(section).getByText("By workflow", { selector: "p" })).toBeVisible();
  });

  it("draws no chart when nothing was sent", async () => {
    const { project } = seeded(
      [{ ...figures({ skipped: { unsubscribed: 3 } }), workflowId: WELCOME.id }],
      [],
    );
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    expect(
      await within(section).findByText("No message was sent in this period, so there is no chart."),
    ).toBeVisible();
    expect(within(section).queryByRole("list", { name: /Messages sent each day/ })).toBeNull();
  });
});

describe("the Overview's human opens and clicks", () => {
  const engagement = async () =>
    within(await lastDays()).findByRole("list", { name: "Opens and clicks" });

  it("shows each over the messages that could record it, linked to those messages", async () => {
    const { project, asked } = seeded([{ ...ENGAGED, workflowId: WELCOME.id }]);
    renderAt("/", { workspaces: withProject(), project });
    const list = await engagement();
    expect(list).toHaveTextContent(
      "Human opensList the messages opened by a person: 120 of 360 sent with open tracking · 33.3%",
    );
    expect(list).toHaveTextContent(
      "Human clicksList the messages clicked by a person: 40 of 380 sent with tracked links · 10.5%",
    );
    const query = asked.find((one) => one.from !== undefined)!;
    const opens = within(list).getByRole("link", {
      name: /^List the messages opened by a person:/,
    });
    const clicks = within(list).getByRole("link", {
      name: /^List the messages clicked by a person:/,
    });
    for (const [link, engagementValue] of [
      [opens, "sent_human_opened"],
      [clicks, "sent_human_clicked"],
    ] as const) {
      const { filters, timeZone } = readMessagesLink(
        new URL(link.getAttribute("href")!, "http://x").searchParams,
      );
      expect(filters).toEqual({
        engagement: engagementValue,
        from: query.from,
        to: query.to,
      });
      expect(timeZone).toBe("UTC");
    }
  });

  it("always says that opens and human clicks are estimates, and why", async () => {
    const { project } = seeded([{ ...ENGAGED, workflowId: WELCOME.id }]);
    renderAt("/", { workspaces: withProject(), project });
    await engagement();
    const section = await lastDays();
    expect(section).toHaveTextContent(
      "Opens are estimates: Apple Mail with its privacy protections on loads the image whether or not the email is read, so those opens count as a machine's, and human opens undercount Apple Mail readers. Mail apps that block images record no open.",
    );
    expect(section).toHaveTextContent(
      "Human clicks are estimates too: some link scanners cannot be told from a person yet, so their clicks count as a person's.",
    );
  });

  it("says so when no message could record an open or a click, never 0%", async () => {
    const { project } = seeded([{ ...figures({ ok: 30 }), workflowId: WELCOME.id }]);
    renderAt("/", { workspaces: withProject(), project });
    const list = await engagement();
    expect(list).toHaveTextContent(
      "Human opensNo message sent in the last 30 days had open tracking.",
    );
    expect(list).toHaveTextContent(
      "Human clicksNo message sent in the last 30 days had a tracked link.",
    );
    expect(within(list).queryByRole("link")).toBeNull();
    expect(list).not.toHaveTextContent("%");
  });

  it("shows a measured 0 as 0 of its denominator, not as nothing measured", async () => {
    const none = withEngagement(figures({ ok: 380, pending: 10, bounced: 10 }), {
      openTracked: 360,
      opens: 0,
      humanOpens: 0,
      clickTracked: 380,
      clicks: 50,
      humanClicks: 40,
    });
    const { project } = seeded([{ ...none, workflowId: WELCOME.id }]);
    renderAt("/", { workspaces: withProject(), project });
    const list = await engagement();
    expect(list).toHaveTextContent("Human opens0 of 360 sent with open tracking · 0.0%");
    expect(list).not.toHaveTextContent("had open tracking");
    // A figure of none opens no empty list.
    expect(within(list).queryByRole("link", { name: /opened by a person/ })).toBeNull();
  });

  it("no longer says the dashboard shows no open or click figures; conversions are still not recorded", async () => {
    const { project } = seeded([{ ...ENGAGED, workflowId: WELCOME.id }]);
    renderAt("/", { workspaces: withProject(), project });
    const section = await lastDays();
    await within(section).findByRole("table", BY_WORKFLOW);
    expect(section).not.toHaveTextContent("shows no click or open figures");
    expect(section).toHaveTextContent("Conversions are not recorded yet.");
  });
});
