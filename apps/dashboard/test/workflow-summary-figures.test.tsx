// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Metrics, MetricsQuery } from "../src/project/project-client";
import { dailyReport, figures, isDeliverySectionQuery } from "./metrics-fixtures";
import { deferred, renderAt } from "./render";
import { PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

// A workflow's Overview tab has its last 30 days' key figures at a glance (DESIGN.md, "Workflows
// and Workflow"): sent of created, delivered and bounced of sent, linking to its Delivery section
// on the Metrics tab.

// 22 Nov 2026, noon UTC: the last 30 days in Tokyo are 24 Oct to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
const PAGE = `/workflows/${WELCOME.id}`;
const DELIVERY_LINK = `${PAGE}?period=30d&interval=day&tz=Asia%2FTokyo&tab=metrics#delivery`;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  // The browser's zone: Asia/Tokyo, so the read is seen to use it.
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...resolvedOptions.call(this), timeZone: "Asia/Tokyo" };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** 30 days: 30 created, 27 sent, 24 delivered and 2 bounced of them. */
const MONTH = [figures({ ok: 24, pending: 1, bounced: 2, skipped: { unsubscribed: 3 } })];

function seeded(answer: (query: MetricsQuery) => Metrics | Promise<Metrics>) {
  const asked: MetricsQuery[] = [];
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME, TRIAL] },
    metrics: {
      [PROJECT.id]: (query) => {
        asked.push(query);
        return answer(query);
      },
    },
  });
  return { project, asked };
}

function open(project = seeded((query) => dailyReport(query, MONTH)).project, path = PAGE) {
  return renderAt(path, { workspaces: withProject(), project });
}

/** The Overview's item for the last 30 days, at a glance. */
async function lastThirtyDays(): Promise<HTMLElement> {
  // The first render of a file reads the whole workflow page, which under load can take longer
  // than the default second.
  const glance = await screen.findByRole("list", { name: "At a glance" }, { timeout: 5000 });
  return within(glance).getByText("Last 30 days").closest("li")!;
}

/** Each figure's link, by its name as a screen reader reads it. */
async function figureNames(): Promise<string[]> {
  const item = await lastThirtyDays();
  const links = await within(item).findAllByRole("link");
  return links.map((link) => link.textContent!.replace(/\s+/g, " ").trim());
}

describe("the last 30 days on a workflow's Overview", () => {
  it("reads metrics.get for the workflow's last 30 days, by day in the browser's zone", async () => {
    const { project, asked } = seeded((query) => dailyReport(query, MONTH));
    open(project);
    await figureNames();
    // Tokyo is 9 hours ahead: its 24 Oct starts at 15:00 UTC on the 23rd.
    expect(asked.filter((query) => !isDeliverySectionQuery(query))).toStrictEqual([
      {
        from: Date.UTC(2026, 9, 23, 15),
        to: Date.UTC(2026, 10, 22, 15),
        timezone: "Asia/Tokyo",
        workflowId: WELCOME.id,
      },
    ]);
  });

  it("links each whole figure, named first by where it goes", async () => {
    open();
    expect(await figureNames()).toEqual([
      "Delivery: 27 sent of 30 messages created · 90.0%",
      "Delivery: 24 delivered of 27 sent · 88.9%",
      "Delivery: 2 bounced of 27 sent · 7.4%",
    ]);
    const item = await lastThirtyDays();
    // One list item a figure, so they never run together. A list by its role too: WebKit takes
    // that of a list with no markers away.
    expect(within(item).getByRole("list")).toHaveAttribute("role", "list");
    // Then the human opens and clicks, which say so when no message could record one, never 0%.
    expect(within(item).getAllByRole("listitem")).toHaveLength(5);
    expect(item).toHaveTextContent("No message had open tracking");
    expect(item).toHaveTextContent("No message had a tracked link");
    expect(item).not.toHaveTextContent(/conver/i);
  });

  it("says its days and their zone in words", async () => {
    open();
    await figureNames();
    expect(
      within(await lastThirtyDays()).getByText("Oct 24 to Nov 22, 2026 · days in Asia/Tokyo"),
    ).toHaveClass("muted");
  });

  it("counts delivered and bounced from the rates of sent, not the totals", async () => {
    // A message can bounce without ever being sent, so the totals can be larger than the rates.
    open(
      seeded((query) => {
        const metrics = dailyReport(query, MONTH);
        metrics.report!.total = { ...metrics.report!.total, delivered: 29, bounced: 5 };
        return metrics;
      }).project,
    );
    expect(await figureNames()).toEqual([
      "Delivery: 27 sent of 30 messages created · 90.0%",
      "Delivery: 24 delivered of 27 sent · 88.9%",
      "Delivery: 2 bounced of 27 sent · 7.4%",
    ]);
  });

  it("gives no percentage below 20", async () => {
    open(seeded((query) => dailyReport(query, [figures({ ok: 9, bounced: 1 })])).project);
    expect(await figureNames()).toEqual([
      "Delivery: 10 sent of 10 messages created",
      "Delivery: 9 delivered of 10 sent",
      "Delivery: 1 bounced of 10 sent",
    ]);
  });

  it("marks a high bounce share as the Overview does", async () => {
    open(seeded((query) => dailyReport(query, [figures({ ok: 117, bounced: 3 })])).project);
    expect((await figureNames())[2]).toBe("Delivery: 3 bounced of 120 sent · 2.5%");
    expect(within(await lastThirtyDays()).getByText("High")).toBeInTheDocument();
  });

  it("does not mark a bounce share below the Overview's floor", async () => {
    open();
    await figureNames();
    expect(within(await lastThirtyDays()).queryByText("High")).toBeNull();
  });

  it("links each figure to the Delivery section on the same 30 days", async () => {
    open();
    await figureNames();
    const links = within(await lastThirtyDays()).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(Array(3).fill(DELIVERY_LINK));
  });

  it("reads the other workflow's figures when the page moves to it", async () => {
    const { project } = seeded((query) =>
      dailyReport(
        query,
        query.workflowId === TRIAL.id ? [figures({ ok: 4, skipped: { unsubscribed: 1 } })] : MONTH,
      ),
    );
    const view = open(project);
    expect((await figureNames())[0]).toBe("Delivery: 27 sent of 30 messages created · 90.0%");
    await view.navigate(`/workflows/${TRIAL.id}`);
    await screen.findByRole("heading", { level: 1, name: TRIAL.name }, { timeout: 5000 });
    await waitFor(
      async () => expect((await figureNames())[0]).toBe("Delivery: 4 sent of 5 messages created"),
      { timeout: 5000 },
    );
  });

  it("says none were sent when no message was created, not 0%", async () => {
    open(seeded((query) => dailyReport(query, [])).project);
    const item = await lastThirtyDays();
    expect(await within(item).findByText("None sent in the last 30 days")).toHaveClass("muted");
    expect(item).not.toHaveTextContent("%");
  });

  it("gives only the sent figure when messages were created but none was sent", async () => {
    open(
      seeded((query) => dailyReport(query, [figures({ skipped: { unsubscribed: 3 } })])).project,
    );
    expect(await figureNames()).toEqual(["Delivery: 0 sent of 3 messages created"]);
  });

  it("is a quiet placeholder while it reads", async () => {
    const later = deferred<Metrics>();
    open(
      seeded((query) => (isDeliverySectionQuery(query) ? dailyReport(query, MONTH) : later.promise))
        .project,
    );
    const item = await lastThirtyDays();
    expect(within(item).getByText("Loading…")).toHaveClass("muted");
    expect(within(item).queryByRole("alert")).toBeNull();
  });

  it("says quietly why it cannot be read, and reads it again", async () => {
    const user = userEvent.setup();
    let fail = true;
    open(
      seeded((query) => {
        if (fail && !isDeliverySectionQuery(query)) throw new ProjectError("internal_error");
        return dailyReport(query, MONTH);
      }).project,
    );
    const item = await lastThirtyDays();
    const line = await within(item).findByText(/^Could not read the last 30 days\./);
    expect(line).toHaveClass("muted");
    expect(within(item).queryByRole("alert")).toBeNull();
    fail = false;
    await user.click(within(item).getByRole("button", { name: "Try again" }));
    expect(await figureNames()).toHaveLength(3);
  });

  it("says when the server refuses the browser's time zone, though Delivery reads another", async () => {
    open(
      seeded((query) => {
        if (query.timezone === "Asia/Tokyo") throw new ProjectError("validation_error");
        return dailyReport(query, MONTH);
      }).project,
      `${PAGE}?period=30d&interval=day&tz=UTC`,
    );
    const item = await lastThirtyDays();
    expect(
      await within(item).findByText(
        "Could not read the last 30 days. The server refused the period or the time zone. This browser's time zone may be one the server does not know.",
      ),
    ).toBeInTheDocument();
  });
});

describe("following a figure to the Delivery section", () => {
  let scrolled: Element[];
  beforeEach(() => {
    scrolled = [];
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("scrolls there and moves the focus to its heading, also when the page had its fragment", async () => {
    const user = userEvent.setup();
    // Opened on the link's period and fragment, then back on Overview: following it returns to
    // the same address.
    const view = open(undefined, DELIVERY_LINK);
    const delivery = await screen.findByRole("region", { name: "Delivery" });
    await waitFor(() => expect(scrolled).toEqual([delivery]));
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await figureNames();
    await user.click(within(await lastThirtyDays()).getAllByRole("link")[0]!);
    await waitFor(() => expect(scrolled).toEqual([delivery, delivery]));
    expect(within(delivery).getByRole("heading", { level: 2, name: "Delivery" })).toHaveFocus();
    expect(view.location()).toBe(DELIVERY_LINK);
  });

  it("opens Metrics as a tab does, with a history entry, so Back returns to Overview", async () => {
    const user = userEvent.setup();
    const view = renderAt("/", {
      workspaces: withProject(),
      project: seeded((query) => dailyReport(query, MONTH)).project,
    });
    await view.navigate(PAGE);
    await figureNames();
    await user.click(within(await lastThirtyDays()).getAllByRole("link")[1]!);
    expect(view.location()).toBe(DELIVERY_LINK);
    expect(screen.getByRole("tab", { name: "Metrics" })).toHaveAttribute("aria-selected", "true");
    await view.go(-1);
    expect(view.location()).toBe(PAGE);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    await view.go(-1);
    expect(view.location()).toBe("/");
  });

  it("does not scroll when the Delivery section's period changes", async () => {
    const user = userEvent.setup();
    open(undefined, `${PAGE}?period=30d&interval=day&tz=UTC&tab=metrics#delivery`);
    const delivery = await screen.findByRole("region", { name: "Delivery" });
    await waitFor(() => expect(scrolled).toHaveLength(1));
    await user.selectOptions(within(delivery).getByLabelText("Period"), "7d");
    await within(delivery).findByText(/^Nov 16 to Nov 22, 2026 · days/);
    expect(scrolled).toHaveLength(1);
  });
});
