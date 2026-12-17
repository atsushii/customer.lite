// SPDX-License-Identifier: AGPL-3.0-only
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Metrics, MetricsQuery } from "../src/project/project-client";
import { dailyReport, figures, isDeliverySectionQuery, weeklyReport } from "./metrics-fixtures";
import { deferred, renderAt } from "./render";
import { readMessagesLink } from "../src/pages/messages/message-list-link";
import { shownText } from "./text";
import { expectFiguresCount } from "./figures-count";
import { PROJECT, WELCOME, withProject } from "./workflow-fixtures";

// 22 Nov 2026, noon UTC: the last 7 days in UTC are 16 to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const LAST_7_DAYS_UTC = `/workflows/${WELCOME.id}?period=7d&interval=day&tz=UTC&tab=metrics`;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** A project whose metrics.get answers `answer` to each query, and the Delivery section's queries. */
function seeded(answer: (query: MetricsQuery) => Metrics | Promise<Metrics>) {
  const asked: MetricsQuery[] = [];
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME] },
    metrics: {
      [PROJECT.id]: (query) => {
        if (isDeliverySectionQuery(query)) asked.push(query);
        return answer(query);
      },
    },
  });
  return { project, asked };
}

/**
 * Seven days: 36 sent, of which 31 delivered, one of them then complained about, 2 bounced and 3
 * with no result; 2 skipped, 2 failed, one with its outcome unknown, and 3 in progress.
 */
const WEEK = [
  figures({ ok: 4 }),
  figures({}),
  figures({ ok: 5, bounced: 1 }),
  figures({ ok: 6 }),
  figures({ ok: 5, pending: 1 }),
  figures({
    ok: 4,
    deliveredThenComplained: 1,
    skipped: { unsubscribed: 2 },
    failed: { outcome_unknown: 1 },
  }),
  figures({ ok: 6, bounced: 1, pending: 2, failed: { rejected: 1 }, inProgress: 3 }),
];

const delivery = () => screen.findByRole("region", { name: "Delivery" });

/** Each figure's label and its value, as it reads. */
async function shownFigures(): Promise<[string, string][]> {
  const list = await within(await delivery()).findByRole("list", { name: "Delivery figures" });
  return within(list)
    .getAllByRole("listitem")
    .map((item) => [
      item.querySelector(".summary-label")!.textContent!,
      shownText(item.querySelector(".summary-value")!),
    ]);
}

describe("the Delivery section of a workflow", () => {
  it("asks metrics.get for the workflow's last 7 days by day, in the link's zone", async () => {
    const { project, asked } = seeded((query) => dailyReport(query, WEEK));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    await shownFigures();
    expect(asked).toEqual([
      {
        from: Date.UTC(2026, 10, 16),
        to: Date.UTC(2026, 10, 23),
        timezone: "UTC",
        interval: "day",
        workflowId: WELCOME.id,
      },
    ]);
  });

  it("says the period, its days' zone, and how messages are placed in it", async () => {
    const { project } = seeded((query) => dailyReport(query, WEEK));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    await shownFigures();
    expect(await delivery()).toHaveTextContent(
      /Nov 16 to Nov 22, 2026 · days in UTC · by the day each message was first attempted, or created if it never was/,
    );
  });

  // DESIGN.md: every share states its denominator, and a percentage only from 20 on.
  it("gives each figure with its denominator, and a percentage only when that is 20 or more", async () => {
    const { project } = seeded((query) => dailyReport(query, WEEK));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    expect(await shownFigures()).toEqual([
      ["Sent", "List the sent messages: 36 of 43 messages created · 83.7%"],
      // The delivered count of the rate, with the one complained about: not "no problem" alone.
      ["Delivered", "List the delivered messages: 31 of 36 sent · 86.1%"],
      // Linked to those messages: the link's name starts with what it opens.
      ["Bounced", "List the bounced messages: 2 of 36 sent · 5.6%"],
      ["Complained", "List the complained messages: 1 of 36 sent · 2.8%"],
      ["No delivery result", "3 of 36 sent · 8.3%"],
    ]);
    expect(await delivery()).toHaveTextContent(
      "Messages cannot filter just the sent messages with no delivery result yet.",
    );
    expect(await delivery()).toHaveTextContent(
      /Delivered, bounced and complained count each message on its own: one delivered and then complained about is in both, so together they can be more than the messages sent\./,
    );
  });

  it("gives the counts alone below 20", async () => {
    const { project } = seeded((query) => dailyReport(query, [figures({ ok: 9, bounced: 1 })]));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    expect((await shownFigures())[1]).toEqual([
      "Delivered",
      "List the delivered messages: 9 of 10 sent",
    ]);
  });

  it("explains after the chart what Sent and Delivered count, in the words Workflows uses", async () => {
    const { project } = seeded((query) => dailyReport(query, WEEK));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    await shownFigures();
    expectFiguresCount(await delivery());
    const details = screen.getByText("How delivery and engagement are counted").closest("details")!;
    // After the chart, so the figures lead to it, and before the messages skipped or failed.
    const skippedOrFailed = screen.getByRole("heading", {
      name: "Messages skipped or failed, by reason",
    });
    expect(
      details.compareDocumentPosition(skippedOrFailed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(details.previousElementSibling).toHaveClass("delivery-chart");
  });

  it("puts what Sent and Delivered count after the line that there is no chart", async () => {
    const { project } = seeded((query) =>
      dailyReport(query, [figures({ skipped: { unsubscribed: 3 } })]),
    );
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    await shownFigures();
    const details = screen.getByText("How delivery and engagement are counted").closest("details")!;
    expect(details.previousElementSibling).toHaveTextContent(
      "No message was sent in this period, so there is no chart.",
    );
  });

  it("says conversions are not recorded, and never shows unmeasured opens or clicks as 0", async () => {
    const { project } = seeded((query) => dailyReport(query, WEEK));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    await shownFigures();
    const section = await delivery();
    expect(section).toHaveTextContent("Conversions are not recorded yet.");
    // No message had open tracking or a tracked link: their choices say so, with no share.
    expect(section).toHaveTextContent("Not measured: no message had open tracking");
    expect(section).toHaveTextContent("Not measured: no message had a tracked link");
    expect(section).not.toHaveTextContent(/Opens, clicks and conversions are not recorded/);
    expect(within(section).queryByText(/^Opens$/)).toBeNull();
  });

  describe("the chart", () => {
    it("has a column for each day, whose text gives its figures", async () => {
      const { project } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const columns = await within(await delivery()).findByRole("list", {
        name: "Messages sent each day, by delivery result",
      });
      const items = within(columns).getAllByRole("listitem");
      expect(items).toHaveLength(7);
      expect(items[6]).toHaveTextContent(
        "Nov 22, so far: 9 sent: 6 delivered, no problem; 2 with no delivery result; 1 bounced, complained or rejected",
      );
      expect(items[1]).toHaveTextContent("Nov 17: 0 sent");
    });

    it("is one tab stop, and the arrow keys, Home and End move between its columns", async () => {
      const user = userEvent.setup();
      const { project } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const columns = await within(await delivery()).findByRole("list", {
        name: "Messages sent each day, by delivery result",
      });
      const items = within(columns).getAllByRole("listitem");
      expect(items.filter((item) => item.tabIndex === 0)).toHaveLength(1);
      items[0]!.focus();
      await user.keyboard("{ArrowRight}");
      expect(items[1]).toHaveFocus();
      await user.keyboard("{End}");
      expect(items[6]).toHaveFocus();
      await user.keyboard("{ArrowRight}");
      expect(items[6]).toHaveFocus();
      await user.keyboard("{Home}");
      expect(items[0]).toHaveFocus();
      expect(items.filter((item) => item.tabIndex === 0)).toEqual([items[0]]);
    });

    it("shows the figures of the column moved to or pointed at in a line under it", async () => {
      const user = userEvent.setup();
      const { project } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const section = await delivery();
      const columns = await within(section).findByRole("list", {
        name: "Messages sent each day, by delivery result",
      });
      const items = within(columns).getAllByRole("listitem");
      const readout = section.querySelector(".chart-readout")!;
      act(() => items[2]!.focus());
      expect(readout).toHaveTextContent(
        "Nov 18: 6 sent: 5 delivered, no problem; 0 with no delivery result; 1 bounced, complained or rejected",
      );
      await user.hover(items[4]!);
      expect(readout).toHaveTextContent(/^Nov 20: 6 sent/);
    });

    it("has the same figures as a table under it", async () => {
      const { project } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const section = await delivery();
      await shownFigures();
      expect(within(section).getByText("The same figures as a table")).toBeInTheDocument();
      const table = within(section).getByRole("table", { name: "Messages sent each day" });
      const rows = within(table).getAllByRole("row");
      expect(rows[0]).toHaveTextContent(
        "DaySentDelivered, no problemNo delivery resultBounced, complained or rejected",
      );
      expect(rows[7]).toHaveTextContent("Nov 22, so far9621");
    });

    it("reads 'so far' on the last week, and says from when a first week cut short counts", async () => {
      const { project } = seeded((query) =>
        weeklyReport(query, [figures({ ok: 2 }), figures({ ok: 3 })]),
      );
      renderAt(`/workflows/${WELCOME.id}?period=30d&interval=week&tz=UTC&tab=metrics`, {
        workspaces: withProject(),
        project,
      });
      const columns = await within(await delivery()).findByRole("list", {
        name: "Messages sent each week, by delivery result",
      });
      // The period starts on Saturday 24 Oct, in the week of Monday 19 Oct.
      expect(
        within(columns)
          .getAllByRole("listitem")
          .map((item) => item.textContent!.split(":")[0]),
      ).toEqual([
        "Week of Oct 19, from Oct 24",
        "Week of Oct 26",
        "Week of Nov 2",
        "Week of Nov 9",
        "Week of Nov 16, so far",
      ]);
    });

    it("is left out, with the figures of sent messages, when nothing was sent", async () => {
      const { project } = seeded((query) =>
        dailyReport(query, [figures({ skipped: { unsubscribed: 3 } })]),
      );
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const section = await delivery();
      expect(
        await within(section).findByText(
          "No message was sent in this period, so there is no chart.",
        ),
      ).toBeInTheDocument();
      expect(within(section).queryByRole("list", { name: /Messages sent each/ })).toBeNull();
      expect(await shownFigures()).toEqual([["Sent", "0 of 3 messages created"]]);
    });
  });

  // ADR 0012: a message whose outcome stayed unknown is never read as not sent.
  it("lists the messages skipped or failed, by reason, and counts those still in progress", async () => {
    const { project } = seeded((query) => dailyReport(query, WEEK));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    const section = await delivery();
    const table = await within(section).findByRole("table", {
      name: "Messages skipped or failed, by reason",
    });
    expect(
      within(table)
        .getAllByRole("row")
        .map((row) => shownText(row)),
    ).toEqual([
      "ReasonMessages",
      // Each reason links to its messages, a link whose name starts with what it opens.
      "List the messages: Skipped: unsubscribed2",
      "List the messages: Failed: the outcome stayed unknown (may have been sent)1",
      "List the messages: Failed: it was rejected1",
    ]);
    expect(section).toHaveTextContent(
      /At least 3 messages are still in progress: queued, waiting, being sent, with an outcome not known yet, or with no Send event yet\./,
    );
  });

  describe("the period and the interval", () => {
    it("reads the new period when it changes, and names it in the link", async () => {
      const user = userEvent.setup();
      const { project, asked } = seeded((query) => dailyReport(query, WEEK));
      const view = renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      await shownFigures();
      await user.selectOptions(within(await delivery()).getByLabelText("Period"), "30d");
      await waitFor(() => expect(asked).toHaveLength(2));
      expect(asked[1]).toMatchObject({ from: Date.UTC(2026, 9, 24), interval: "day" });
      expect(view.location()).toBe(
        `/workflows/${WELCOME.id}?period=30d&interval=day&tz=UTC&tab=metrics`,
      );
      expect(await delivery()).toHaveTextContent(/Oct 24 to Nov 22, 2026/);
    });

    it("keeps the figures on screen until the new period's answer arrives", async () => {
      const user = userEvent.setup();
      const later = deferred<Metrics>();
      const { project } = seeded((query) =>
        query.interval === "week" ? later.promise : dailyReport(query, WEEK),
      );
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      await shownFigures();
      await user.selectOptions(within(await delivery()).getByLabelText("Shown by"), "week");
      expect(await within(await delivery()).findByRole("status")).toHaveTextContent(
        "Reading the figures again…",
      );
      expect((await shownFigures())[0]).toEqual([
        "Sent",
        "List the sent messages: 36 of 43 messages created · 83.7%",
      ]);
      later.resolve(dailyReport({ from: 0, to: 0 }, []));
      await within(await delivery()).findByText(/No messages were created/);
    });

    it("shows a period longer than 31 days by week, and says why Day is not offered", async () => {
      const { project, asked } = seeded((query) => dailyReport(query, WEEK));
      renderAt(`/workflows/${WELCOME.id}?period=90d&interval=day&tz=UTC&tab=metrics`, {
        workspaces: withProject(),
        project,
      });
      const section = await delivery();
      await shownFigures();
      expect(asked[0]!.interval).toBe("week");
      expect(section).toHaveTextContent(/Shown by week: a chart shows 31 days at most\./);
      expect(within(section).getByRole("option", { name: "Day (31 days at most)" })).toBeDisabled();
    });

    it("counts the days in the zone chosen, and names it in the link", async () => {
      const user = userEvent.setup();
      const { project, asked } = seeded((query) => dailyReport(query, WEEK));
      const view = renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      await shownFigures();
      await user.selectOptions(within(await delivery()).getByLabelText("Time zone"), "Asia/Tokyo");
      await waitFor(() => expect(asked).toHaveLength(2));
      expect(asked[1]).toMatchObject({ timezone: "Asia/Tokyo", from: Date.UTC(2026, 10, 15, 15) });
      expect(view.location()).toContain("tz=Asia%2FTokyo");
    });
  });

  it("says no messages were created, with no chart and no tables, for an empty period", async () => {
    const { project } = seeded((query) => dailyReport(query, []));
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    const section = await delivery();
    expect(
      await within(section).findByText("No messages were created from Nov 16 to Nov 22, 2026"),
    ).toBeInTheDocument();
    expect(within(section).queryByRole("table")).toBeNull();
    expect(within(section).queryByRole("list", { name: "Delivery figures" })).toBeNull();
  });

  it("shows a failed read of another period in place of the figures, and reads it again", async () => {
    const user = userEvent.setup();
    let fail = false;
    const { project, asked } = seeded((query) => {
      if (fail) throw new ProjectError("internal_error");
      return dailyReport(query, WEEK);
    });
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    await shownFigures();
    fail = true;
    await user.selectOptions(within(await delivery()).getByLabelText("Period"), "30d");
    const alert = await within(await delivery()).findByRole("alert");
    expect(within(await delivery()).queryByRole("list", { name: "Delivery figures" })).toBeNull();
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await within(await delivery()).findByText(/^Oct 24 to Nov 22, 2026 · days/),
    ).toBeInTheDocument();
    expect(asked.at(-1)).toMatchObject({ from: Date.UTC(2026, 9, 24) });
  });

  it("says what to change when the server refuses the time zone", async () => {
    const { project } = seeded(() => {
      throw new ProjectError("validation_error");
    });
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    expect(await within(await delivery()).findByRole("alert")).toHaveTextContent(
      "The server refused the period or the time zone. Choose another time zone, such as UTC.",
    );
  });

  it("shows a failed read as an alert in the section, with Try again", async () => {
    const user = userEvent.setup();
    let fail = true;
    const { project } = seeded((query) => {
      if (fail) throw new ProjectError("internal_error");
      return dailyReport(query, WEEK);
    });
    renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
    const alert = await within(await delivery()).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the delivery figures");
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect((await shownFigures())[0]![0]).toBe("Sent");
  });

  describe("its links to the messages behind a figure", () => {
    // The period metrics.get counted, in its cohort, and the zone its days were said in.
    const PERIOD = `from=${Date.UTC(2026, 10, 16)}&to=${Date.UTC(2026, 10, 23)}&tz=UTC`;

    it("links Bounced and Complained to those messages of the workflow in the period", async () => {
      const { project } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const list = await within(await delivery()).findByRole("list", { name: "Delivery figures" });
      // By their text: jsdom's accessible names drop the space at the end of the hidden words,
      // which browsers keep.
      const link = (text: string) =>
        within(list)
          .getAllByRole("link")
          .find((one) => one.textContent!.replace(/\s+/g, " ").trim() === text);
      expect(link("List the bounced messages: 2 of 36 sent · 5.6%")).toHaveAttribute(
        "href",
        `/messages?engagement=sent_bounced&workflowId=${WELCOME.id}&${PERIOD}`,
      );
      expect(link("List the complained messages: 1 of 36 sent · 2.8%")).toHaveAttribute(
        "href",
        `/messages?engagement=sent_complained&workflowId=${WELCOME.id}&${PERIOD}`,
      );
      // The space is in the hidden words, so no layout of the link can join them to the count.
      expect(
        within(list)
          .getByRole("link", { name: /^List the bounced messages:/ })
          .querySelector(".visually-hidden")!.textContent,
      ).toBe("List the bounced messages: ");
      expect(link("List the sent messages: 36 of 43 messages created · 83.7%")).toHaveAttribute(
        "href",
        `/messages?engagement=sent&workflowId=${WELCOME.id}&${PERIOD}`,
      );
      expect(link("List the delivered messages: 31 of 36 sent · 86.1%")).toHaveAttribute(
        "href",
        `/messages?engagement=sent_delivered&workflowId=${WELCOME.id}&${PERIOD}`,
      );
      expect(within(list).getAllByRole("link")).toHaveLength(4);
    });

    it("links each figure with the workflow and period metrics.get was asked for", async () => {
      const { project, asked } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const section = await delivery();
      await within(section).findByRole("list", { name: "Delivery figures" });
      const { workflowId, from, to } = asked.at(-1)!;
      for (const link of within(section).getAllByRole("link", { name: /^List the/ })) {
        const { filters } = readMessagesLink(
          new URL(link.getAttribute("href")!, "http://x").searchParams,
        );
        expect({ workflowId: filters.workflowId, from: filters.from, to: filters.to }).toEqual({
          workflowId,
          from,
          to,
        });
      }
    });

    it("does not link a figure of none", async () => {
      const { project } = seeded((query) => dailyReport(query, [figures({ ok: 9, bounced: 1 })]));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const list = await within(await delivery()).findByRole("list", { name: "Delivery figures" });
      expect(
        within(list)
          .getAllByRole("link")
          .map((link) => shownText(link)),
      ).toEqual([
        "List the sent messages: 10 of 10 messages created",
        "List the delivered messages: 9 of 10 sent",
        "List the bounced messages: 1 of 10 sent",
      ]);
    });

    it("links each reason to the messages skipped or failed for it", async () => {
      const { project } = seeded((query) => dailyReport(query, WEEK));
      renderAt(LAST_7_DAYS_UTC, { workspaces: withProject(), project });
      const table = await within(await delivery()).findByRole("table", {
        name: "Messages skipped or failed, by reason",
      });
      expect(
        within(table)
          .getAllByRole("link")
          .map((link) => [shownText(link), link.getAttribute("href")]),
      ).toEqual([
        [
          "List the messages: Skipped: unsubscribed",
          `/messages?state=skipped&reason=unsubscribed&workflowId=${WELCOME.id}&${PERIOD}`,
        ],
        [
          "List the messages: Failed: the outcome stayed unknown (may have been sent)",
          `/messages?state=failed&reason=outcome_unknown&workflowId=${WELCOME.id}&${PERIOD}`,
        ],
        [
          "List the messages: Failed: it was rejected",
          `/messages?state=failed&reason=rejected&workflowId=${WELCOME.id}&${PERIOD}`,
        ],
      ]);
    });
  });
});
