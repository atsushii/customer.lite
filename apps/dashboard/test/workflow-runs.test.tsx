// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type {
  MetricsQuery,
  WorkflowMetrics,
  WorkflowMetricsQuery,
} from "../src/project/project-client";
import { dailyReport, figures, isDeliverySectionQuery } from "./metrics-fixtures";
import { deferred, renderAt } from "./render";
import { DAY, PROJECT, WELCOME, withProject } from "./workflow-fixtures";

// The counts of metrics.workflow (DESIGN.md, "Figures and the chart"): beside each step of the
// version on Steps, and the versions side by side under Delivery on Metrics, for the period the
// link names.

// 22 Nov 2026, noon UTC: the last 7 days in UTC are 16 to 22 Nov.
const NOW = Date.UTC(2026, 10, 22, 12);
const LAST_7_DAYS_UTC = `/workflows/${WELCOME.id}?period=7d&interval=day&tz=UTC`;
/** The page on the period above, on its Steps tab, with the step counts. */
const ON_STEPS = `${LAST_7_DAYS_UTC}&tab=steps&version=3`;
/** The page on the period above, on its Metrics tab, with the runs by version. */
const ON_METRICS = `${LAST_7_DAYS_UTC}&tab=metrics`;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const V1: WorkflowMetrics["versions"][number] = {
  version: 1,
  firstRunAt: Date.UTC(2026, 9, 1, 9),
  runs: { started: 3, active: 0, waiting: 3, completed: 0, exited: 0, failed: 0 },
  exitedBy: {},
  failedBy: {},
  steps: [
    { stepId: "wait", type: "delay", reached: 3, waiting: 3, exitedBy: {}, failedBy: {} },
    {
      stepId: "send",
      type: "send_email",
      reached: 0,
      waiting: 0,
      exitedBy: {},
      failedBy: {},
      delivery: figures({}),
    },
  ],
};

/**
 * As the API lists them, the earliest version first. v3 first ran on 18 Nov; v2 and v1 before the
 * period, so only their runs from 16 Nov are counted; v1's runs are all still waiting.
 */
function runsIn(query: WorkflowMetricsQuery): WorkflowMetrics {
  return {
    workflowId: query.id,
    from: query.from,
    to: query.to,
    cohort: "runs_started",
    caveats: ["versions_not_concurrent"],
    versions: [
      V1,
      {
        version: 2,
        firstRunAt: Date.UTC(2026, 10, 2, 9),
        runs: { started: 12, active: 0, waiting: 0, completed: 10, exited: 0, failed: 2 },
        exitedBy: {},
        failedBy: { step_missing: 2 },
        steps: [
          { stepId: "wait", type: "delay", reached: 12, waiting: 0, exitedBy: {}, failedBy: {} },
          {
            stepId: "send",
            type: "send_email",
            reached: 10,
            waiting: 0,
            exitedBy: {},
            failedBy: {},
            delivery: figures({ ok: 9, bounced: 1 }),
          },
        ],
      },
      {
        version: 3,
        firstRunAt: Date.UTC(2026, 10, 18, 10),
        runs: { started: 30, active: 0, waiting: 8, completed: 19, exited: 1, failed: 2 },
        exitedBy: { workflow_stopped: 1 },
        failedBy: { step_missing: 2 },
        steps: [
          {
            stepId: "wait",
            type: "delay",
            reached: 30,
            waiting: 8,
            exitedBy: {},
            failedBy: { step_missing: 2 },
          },
          {
            stepId: "send",
            type: "send_email",
            reached: 22,
            waiting: 0,
            exitedBy: { workflow_stopped: 1 },
            failedBy: {},
            delivery: figures({
              ok: 18,
              bounced: 1,
              deliveredThenComplained: 1,
              skipped: { unsubscribed: 1 },
            }),
          },
        ],
      },
    ],
  };
}

const WEEK = [
  figures({ ok: 4 }),
  figures({ ok: 3 }),
  figures({ ok: 5, bounced: 1 }),
  figures({ ok: 6 }),
  figures({ ok: 5, pending: 1 }),
  figures({ ok: 4 }),
  figures({ ok: 6 }),
];

function seeded(
  runs: (query: WorkflowMetricsQuery) => WorkflowMetrics | Promise<WorkflowMetrics> = runsIn,
) {
  const asked: WorkflowMetricsQuery[] = [];
  const askedMetrics: MetricsQuery[] = [];
  const project = createFakeProjectClient({
    workflows: { [PROJECT.id]: [WELCOME] },
    metrics: {
      [PROJECT.id]: (query) => {
        if (isDeliverySectionQuery(query)) askedMetrics.push(query);
        return dailyReport(query, WEEK);
      },
    },
    workflowMetrics: {
      [WELCOME.id]: (query) => {
        asked.push(query);
        return runs(query);
      },
    },
  });
  return { project, asked, askedMetrics };
}

/** The counts beside a step of the chain. */
async function countsBeside(stepId: string): Promise<string[]> {
  const list = await screen.findByRole("list", { name: "Steps of version 3" });
  await waitFor(() =>
    expect(list.querySelector(`[data-step-id="${stepId}"] .flow-aside`)).not.toBeNull(),
  );
  const aside = list.querySelector(`[data-step-id="${stepId}"] .flow-aside`)!;
  return within(aside as HTMLElement)
    .getAllByRole("listitem")
    .map((item) => item.textContent!);
}

// The first render of a file reads the whole workflow page, which under load can take longer than
// the default second.
const byVersion = () =>
  screen.findByRole("table", { name: /^Runs started from/ }, { timeout: 5000 });

/** Selects the page's tab named `name`. */
const openTab = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole("tab", { name }));

describe("the runs of a workflow, by version and step", () => {
  it("asks metrics.workflow for the period metrics.get counts", async () => {
    const { project, asked, askedMetrics } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    expect(asked).toEqual([
      { id: WELCOME.id, from: Date.UTC(2026, 10, 16), to: Date.UTC(2026, 10, 23) },
    ]);
    expect(askedMetrics.map(({ from, to }) => ({ from, to }))).toEqual([
      { from: asked[0]!.from, to: asked[0]!.to },
    ]);
  });

  it("says above the chain which runs the counts beside the steps are", async () => {
    const { project } = seeded();
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    expect(
      await screen.findByText(
        "Beside each step: the 30 runs that started on v3 from Nov 16 to Nov 22, 2026.",
      ),
    ).toBeInTheDocument();
  });

  it("gives beside each step the runs that reached it, wait there, and ended there", async () => {
    const { project } = seeded();
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    expect(await countsBeside("wait")).toEqual([
      "30 of 30 runs reached it · 100.0%",
      "8 waiting here now",
      "2 failed here: step missing",
    ]);
    expect(await countsBeside("send")).toEqual([
      "22 of 30 runs reached it · 73.3%",
      "1 exited here: workflow stopped",
      "20 sent · 1 skipped or failed",
      "19 delivered of 20 sent · 95.0%",
      "1 bounced of 20 sent · 5.0%",
      "1 complained of 20 sent · 5.0%",
    ]);
  });

  it("says a version shown has no runs in the period, and gives its steps zero waiting counts", async () => {
    const user = userEvent.setup();
    const { project } = seeded((query) => ({
      ...runsIn(query),
      versions: runsIn(query).versions.filter((entry) => entry.version !== 1),
    }));
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    await screen.findByText(/Beside each step: the 30 runs/);
    await openTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 1 on Workflow" }));
    expect(
      await screen.findByText("No runs started on v1 from Nov 16 to Nov 22, 2026."),
    ).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "Steps of version 1" });
    expect(within(list).getAllByText("0 waiting here now").length).toBeGreaterThan(0);
  });

  // DESIGN.md: runs count by start time, not messages.list's cohort, so a link would list other messages.
  it("links neither the versions' figures nor the step counts to messages", async () => {
    const user = userEvent.setup();
    const { project } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    const table = await byVersion();
    expect(
      screen.getByText(/The message list filters by first send attempt or creation/),
    ).toBeVisible();
    await openTab(user, "Workflow");
    await user.click(screen.getByRole("button", { name: "View saved version" }));
    await countsBeside("send");
    const chain = screen.getByRole("list", { name: "Steps of version 3" });
    for (const place of [table, chain]) {
      expect(place.querySelector('a[href^="/messages"]')).toBeNull();
    }
  });

  it("lists the versions side by side, with the cohort they count and that they ran apart", async () => {
    const { project } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    const table = await byVersion();
    expect(
      within(table)
        .getAllByRole("row")
        .map((row) => row.textContent),
    ).toEqual([
      "VersionDeliveredBouncedComplainedCompletedFirst run",
      "v3Latest" +
        "19 of 20 sent · 95.0%1 of 20 sent · 5.0%1 of 20 sent · 5.0%" +
        "19 of 30 runs started · 63.3%Nov 18, 2026",
      "v2Live" +
        "9 of 10 sent1 of 10 sent0 of 10 sent" +
        "10 of 12 runs startedBefore Nov 16, 2026",
      "v1" + "None sent".repeat(3) + "0 of 3 runs startedBefore Nov 16, 2026",
    ]);
    const section = screen.getByRole("region", { name: "Runs by version" });
    expect(section).toHaveTextContent(
      "The runs that started from Nov 16 to Nov 22, 2026, by the version they ran, and the messages their send steps created, however late they were sent.",
    );
    expect(section).toHaveTextContent(
      "v2 and v1 first ran before Nov 16, 2026: their figures count only the runs that started from then.",
    );
    expect(section).toHaveTextContent(
      "The versions ran at different times, so a difference between them does not show that a change caused it.",
    );
  });

  it("marks on the chart the day a version first ran in the period", async () => {
    const { project } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    const columns = await screen.findByRole("list", {
      name: "Messages sent each day, by delivery result",
    });
    await waitFor(() =>
      expect(within(columns).getAllByRole("listitem")[2]).toHaveTextContent(
        /^v3 first runNov 18 \(v3 first ran\): 6 sent/,
      ),
    );
    // v2 first ran before the period: no mark.
    expect(columns).not.toHaveTextContent(/v2/);
  });

  it("asks again for another zone's period, but not for another interval", async () => {
    const user = userEvent.setup();
    const { project, asked } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    await user.selectOptions(screen.getByLabelText("Shown by"), "week");
    await user.selectOptions(screen.getByLabelText("Time zone"), "Asia/Tokyo");
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toEqual({
      id: WELCOME.id,
      from: Date.UTC(2026, 10, 15, 15),
      to: Date.UTC(2026, 10, 22, 15),
    });
  });

  it("says when the counts cannot be read, and reads them again", async () => {
    const user = userEvent.setup();
    let fail = true;
    const { project } = seeded((query) => {
      if (fail) throw new ProjectError("internal_error");
      return runsIn(query);
    });
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    expect(await screen.findByText(/^Could not read the step counts\./)).toBeInTheDocument();
    await openTab(user, "Metrics");
    const section = await screen.findByRole("region", { name: "Runs by version" });
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "Could not load the runs by version",
    );
    fail = false;
    await user.click(within(section).getByRole("button", { name: "Try again" }));
    expect(await byVersion()).toBeInTheDocument();
    // Steps and Metrics share the read, so the step counts are back too.
    await openTab(user, "Workflow");
    expect(await countsBeside("wait")).toContain("8 waiting here now");
  });

  it("reads the runs once for Steps and Metrics, for the period Delivery counts", async () => {
    let now = NOW;
    vi.spyOn(Date, "now").mockImplementation(() => (now += DAY));
    const user = userEvent.setup();
    const { project, asked, askedMetrics } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    // The step counts on Steps, read later, count that period too.
    await openTab(user, "Workflow");
    await user.click(screen.getByRole("button", { name: "View saved version" }));
    await countsBeside("wait");
    expect(asked).toHaveLength(1);
    const period = askedMetrics.map(({ from, to }) => ({ from, to }));
    expect(period).toHaveLength(1);
    expect(asked.map(({ from, to }) => ({ from, to }))).toEqual([period[0]]);
  });

  it("keeps the words of the runs on screen while another period is read", async () => {
    const user = userEvent.setup();
    const later = deferred<WorkflowMetrics>();
    const { project } = seeded((query) =>
      query.from === Date.UTC(2026, 10, 16) ? runsIn(query) : later.promise,
    );
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    await screen.findByText(/Beside each step: the 30 runs/);
    await openTab(user, "Metrics");
    await byVersion();
    await user.selectOptions(screen.getByLabelText("Time zone"), "Asia/Tokyo");
    expect(await screen.findByRole("region", { name: "Runs by version" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await openTab(user, "Workflow");
    expect(
      await screen.findByText(
        "Beside each step: the 30 runs that started on v3 from Nov 16 to Nov 22, 2026. Reading another period…",
      ),
    ).toBeInTheDocument();
    later.resolve({ ...runsIn({ id: WELCOME.id, from: 0, to: 0 }), versions: [] });
    expect(
      await screen.findByText("No runs started on v3 from Nov 16 to Nov 22, 2026."),
    ).toBeInTheDocument();
  });

  it("says while the step counts are first read", async () => {
    const user = userEvent.setup();
    const { project } = seeded(() => deferred<WorkflowMetrics>().promise);
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    expect(await screen.findByText("Reading the step counts…")).toHaveAttribute("role", "status");
    await openTab(user, "Metrics");
    expect(
      within(await screen.findByRole("region", { name: "Runs by version" })).getByRole("status"),
    ).toHaveTextContent("Reading the runs by version…");
  });

  it("shows the runs by version while the delivery figures cannot be read", async () => {
    const project = createFakeProjectClient({
      workflows: { [PROJECT.id]: [WELCOME] },
      metrics: {
        [PROJECT.id]: () => {
          throw new ProjectError("internal_error");
        },
      },
      workflowMetrics: { [WELCOME.id]: runsIn },
    });
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    expect(await byVersion()).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Delivery" })).getAllByRole("alert"),
    ).toHaveLength(1);
  });

  it("says when no run started in the period", async () => {
    const { project } = seeded((query) => ({ ...runsIn(query), versions: [] }));
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    const section = await screen.findByRole("region", { name: "Runs by version" });
    expect(
      await within(section).findByText("No runs started from Nov 16 to Nov 22, 2026."),
    ).toBeInTheDocument();
    expect(within(section).queryByRole("table")).toBeNull();
  });

  it("names in the legend what the dashed rule means", async () => {
    const { project } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    await waitFor(() =>
      expect(document.querySelector(".chart-legend")).toHaveTextContent("A version first ran"),
    );
  });

  it("says the versions ran apart only when the API says so", async () => {
    const { project } = seeded((query) => ({ ...runsIn(query), caveats: [] }));
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    expect(screen.getByRole("region", { name: "Runs by version" })).not.toHaveTextContent(
      "The versions ran at different times",
    );
  });

  it("counts a changed period up to now, not up to when the page was opened", async () => {
    const user = userEvent.setup();
    const now = vi.spyOn(Date, "now");
    const { project, asked } = seeded();
    renderAt(ON_METRICS, { workspaces: withProject(), project });
    await byVersion();
    now.mockReturnValue(NOW + DAY);
    await user.selectOptions(screen.getByLabelText("Period"), "30d");
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]!.to).toBe(Date.UTC(2026, 10, 24));
  });

  // The figures' delivered, bounced and complained count every message; their rates only the sent
  // ones, as sent does.
  it("gives a step's and a version's delivered, bounced and complained of the sent messages, as their rates count them", async () => {
    const { project } = seeded((query) => {
      const answer = runsIn(query);
      const v3 = answer.versions.find((entry) => entry.version === 3)!;
      const send = v3.steps.find((step) => step.stepId === "send")!;
      // Messages with no Send event: in the counts of all messages, not in the rates.
      const all = send.delivery!;
      send.delivery = {
        ...all,
        delivered: all.delivered + 4,
        bounced: all.bounced + 2,
        complained: all.complained + 3,
      };
      return answer;
    });
    const user = userEvent.setup();
    renderAt(ON_STEPS, { workspaces: withProject(), project });
    expect(await countsBeside("send")).toEqual([
      "22 of 30 runs reached it · 73.3%",
      "1 exited here: workflow stopped",
      "20 sent · 1 skipped or failed",
      "19 delivered of 20 sent · 95.0%",
      "1 bounced of 20 sent · 5.0%",
      "1 complained of 20 sent · 5.0%",
    ]);
    await openTab(user, "Metrics");
    expect(within(await byVersion()).getAllByRole("row")[1]!.textContent).toBe(
      "v3Latest" +
        "19 of 20 sent · 95.0%1 of 20 sent · 5.0%1 of 20 sent · 5.0%" +
        "19 of 30 runs started · 63.3%Nov 18, 2026",
    );
  });
});

it("opens waiting runs at the displayed version and step for the same started interval", async () => {
  const user = userEvent.setup();
  const { project } = seeded();
  const view = renderAt(ON_STEPS, { workspaces: withProject(), project });
  const link = await screen.findByRole("link", { name: "8 waiting here now at wait on v3" });
  link.focus();
  await user.keyboard("{Enter}");
  const params = new URL(view.location(), "https://example.test").searchParams;
  expect(params.get("tab")).toBe("runs");
  expect(params.get("runStep")).toBe("wait");
  expect(params.get("runVersion")).toBe("3");
  expect(params.get("startedFrom")).toBe(String(Date.UTC(2026, 10, 16)));
  expect(params.get("startedTo")).toBe(String(Date.UTC(2026, 10, 23)));
  expect(await screen.findByText("Waiting at wait on v3")).toBeVisible();
  const scoped = view.location();
  await user.click(screen.getByRole("button", { name: "Clear step filter" }));
  await view.back();
  expect(await screen.findByText("Waiting at wait on v3")).toBeVisible();
  expect(view.location()).toBe(scoped);
});
