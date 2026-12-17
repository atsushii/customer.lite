// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMessagesLink } from "../src/pages/messages/message-list-link";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import type { DeliveryFigures, MetricsQuery } from "../src/project/project-client";
import { dailyReport, figures, withEngagement, type Engagement } from "./metrics-fixtures";
import { renderAt } from "./render";
import { shownText } from "./text";
import { PROJECT, WELCOME, withProject } from "./workflow-fixtures";

// A workflow's human opens and clicks (DESIGN.md, "Figures and the chart"): on Metrics, the chart
// shows one series at a time, chosen in "Chart", each over the sent messages that could record
// one; on Overview, the last 30 days give them beside sent, delivered and bounced. Never 0% for
// what was not measured.

// 22 Nov 2026, noon UTC: the last 7 days in UTC are 16 to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const PAGE = `/workflows/${WELCOME.id}`;
const METRICS = `${PAGE}?period=7d&interval=day&tz=UTC&tab=metrics`;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const none: Engagement = {
  openTracked: 0,
  opens: 0,
  humanOpens: 0,
  clickTracked: 0,
  clicks: 0,
  humanClicks: 0,
};

/** A day of `sent` delivered messages, with these opens and clicks. */
function day(sent: number, e: Partial<Engagement> = {}): DeliveryFigures {
  return withEngagement(figures({ ok: sent }), { ...none, ...e });
}

/** Seven days: 30 sent, 24 with open tracking, 9 opened by a person; 20 with links, 4 clicked. */
const WEEK = [
  day(4, { openTracked: 4, opens: 3, humanOpens: 2, clickTracked: 4, clicks: 1, humanClicks: 1 }),
  day(0),
  day(6, { openTracked: 6, opens: 4, humanOpens: 3, clickTracked: 6, clicks: 1, humanClicks: 1 }),
  day(5, { openTracked: 4, opens: 2, humanOpens: 1, clickTracked: 4, clicks: 1, humanClicks: 1 }),
  day(5, { openTracked: 4, opens: 2, humanOpens: 2, clickTracked: 2, clicks: 0, humanClicks: 0 }),
  day(5, { openTracked: 3, opens: 1, humanOpens: 1, clickTracked: 2, clicks: 1, humanClicks: 1 }),
  day(5, { openTracked: 3, opens: 0, humanOpens: 0, clickTracked: 2, clicks: 0, humanClicks: 0 }),
];

function seeded(days: readonly DeliveryFigures[] = WEEK, workflow = WELCOME) {
  return createFakeProjectClient({
    workflows: { [PROJECT.id]: [workflow] },
    metrics: { [PROJECT.id]: (query: MetricsQuery) => dailyReport(query, days) },
  });
}

function open(path = METRICS, project = seeded()) {
  return renderAt(path, { workspaces: withProject(), project });
}

const filtersOf = (link: HTMLElement) =>
  readMessagesLink(new URL(link.getAttribute("href")!, "http://x").searchParams).filters;

const delivery = () => screen.findByRole("region", { name: "Delivery" }, { timeout: 5000 });
const chartChoice = async () =>
  within(await delivery()).findByRole("group", { name: "Chart" }, { timeout: 5000 });

describe("the Metrics tab's chart series", () => {
  it("offers Sent and delivered, Human opens and Human clicks, each with its share in words", async () => {
    open();
    const choice = await chartChoice();
    const radios = within(choice).getAllByRole("radio");
    expect(radios.map((radio) => (radio as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      "Sent and delivered",
      "Human opens",
      "Human clicks",
    ]);
    expect(within(choice).getByRole("radio", { name: "Sent and delivered" })).toBeChecked();
    // Each share is written out beside its choice, with the denominator: nothing behind hover.
    expect(shownText(choice)).toContain("30 delivered of 30 sent · 100.0%");
    expect(shownText(choice)).toContain(
      "9 opened by a person of 24 sent with open tracking · 37.5%",
    );
    expect(shownText(choice)).toContain(
      "4 clicked by a person of 20 sent with tracked links · 20.0%",
    );
  });

  it("says beside the choice, whatever series is shown, that opens and human clicks are estimates", async () => {
    open();
    const choice = await chartChoice();
    const caveat = choice.nextElementSibling as HTMLElement;
    expect(shownText(caveat)).toMatch(/^Opens are estimates/);
    expect(shownText(caveat)).toMatch(/Human clicks are estimates too/);
  });

  it("links the human opens and clicks to those messages on Messages", async () => {
    open();
    const choice = await chartChoice();
    const opened = within(choice).getByRole("link", {
      name: /^List the messages opened by a person:/,
    });
    expect(filtersOf(opened)).toMatchObject({
      workflowId: WELCOME.id,
      engagement: "sent_human_opened",
    });
    const clicked = within(choice).getByRole("link", {
      name: /^List the messages clicked by a person:/,
    });
    expect(filtersOf(clicked)).toMatchObject({ engagement: "sent_human_clicked" });
  });

  it("charts the human opens over the messages with open tracking, and names it in the address", async () => {
    const user = userEvent.setup();
    const view = open(PAGE);
    await view.navigate(METRICS);
    const choice = await chartChoice();
    await user.click(within(choice).getByRole("radio", { name: "Human opens" }));
    expect(view.location()).toBe(`${METRICS}&chart=opens`);
    const section = await delivery();
    expect(
      within(section).getByText("Messages sent with open tracking each day, by human open"),
    ).toBeInTheDocument();
    expect(shownText(section)).toContain(
      "Nov 18: 6 sent with open tracking: 3 opened by a person; 3 with no human open recorded",
    );
    // The opens are estimates, and later opens still join recent days.
    expect(shownText(section)).toMatch(/Opens are estimates/);
    expect(shownText(section)).toMatch(/recorded later count on the day each message was first/);
    await user.click(within(choice).getByRole("radio", { name: "Sent and delivered" }));
    expect(view.location()).toBe(METRICS);
    // Each choice replaced the entry, as a period change does: Back goes to where Metrics was opened from.
    await view.back();
    await waitFor(() => expect(view.location()).toBe(PAGE));
  });

  it("opens on the series its address names", async () => {
    open(`${METRICS}&chart=clicks`);
    const choice = await chartChoice();
    expect(within(choice).getByRole("radio", { name: "Human clicks" })).toBeChecked();
    expect(
      await within(await delivery()).findByText(
        "Messages sent with tracked links each day, by human click",
      ),
    ).toBeInTheDocument();
    expect(shownText(await delivery())).toMatch(/recorded later count on the day/);
  });

  it("says opens are not tracked for this workflow, with Settings to change it, instead of a 0% chart", async () => {
    const days = WEEK.map((d) => withEngagement(d, { ...none, clickTracked: d.clickTracked }));
    open(
      `${METRICS}&chart=opens`,
      seeded(days, { ...WELCOME, tracking: { opens: false, clicks: true } }),
    );
    const section = await delivery();
    const choice = await chartChoice();
    expect(shownText(choice)).toContain("Not measured: no message had open tracking");
    expect(
      await within(section).findByText("Opens are not tracked for this workflow."),
    ).toBeInTheDocument();
    const settings = within(section).getByRole("link", { name: "Change it in Settings" });
    expect(settings).toHaveAttribute("href", `${PAGE}?period=7d&interval=day&tz=UTC&tab=settings`);
    expect(within(section).queryByText(/by human open$/)).toBeNull();
    expect(shownText(section)).not.toMatch(/of 0 sent with open tracking|0 opened by a person/);
  });

  it("says no message in the period had open tracking when the workflow follows the project", async () => {
    const days = WEEK.map((d) => withEngagement(d, none));
    open(`${METRICS}&chart=opens`, seeded(days));
    const section = await delivery();
    expect(
      await within(section).findByText("No message sent in this period had open tracking."),
    ).toBeInTheDocument();
  });
});

describe("the Overview tab's last 30 days", () => {
  const glance = () => screen.findByRole("list", { name: "At a glance" }, { timeout: 5000 });

  it("gives the human opens and clicks with their denominators, and says they are estimates", async () => {
    open(PAGE);
    const list = await glance();
    await waitFor(() =>
      expect(shownText(list)).toContain("9 opened by a person of 24 sent with open tracking"),
    );
    expect(shownText(list)).toContain("4 clicked by a person of 20 sent with tracked links");
    expect(shownText(list)).toMatch(/Opens are estimates/);
    expect(shownText(list)).toMatch(/Human clicks are estimates too/);
    // Each opens its series on Metrics.
    const opens = within(list).getByRole("link", { name: /opened by a person/ });
    expect(opens.getAttribute("href")).toMatch(/tab=metrics/);
    expect(opens.getAttribute("href")).toMatch(/chart=opens/);
  });

  it("says when no message had open tracking, never 0%", async () => {
    open(PAGE, seeded(WEEK.map((d) => withEngagement(d, none))));
    const list = await glance();
    await waitFor(() => expect(shownText(list)).toContain("No message had open tracking"));
    expect(shownText(list)).not.toMatch(/opened by a person/);
  });
});
