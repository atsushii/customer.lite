// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Metrics } from "../src/project/project-client";
import { deferred, renderAt, stubWorkspaces, TEST_WORKSPACE } from "./render";
import { PROJECT, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const TOTALS: Metrics = {
  billableEmails: 12_345,
  delivered: 12_001,
  bounced: 97,
  complained: 3,
  timezone: "UTC",
  report: null,
};

const sending = () => screen.findByRole("region", { name: "Sending" });
const allTime = async () => within(await sending()).findByRole("region", { name: "All time" });

/** Each total as its label and its value's text; every value is in tabular figures. */
async function totals(): Promise<[string, string][]> {
  const list = await within(await sending()).findByRole("list", { name: "Sending totals" });
  return within(list)
    .getAllByRole("listitem")
    .map((item) => {
      const value = item.querySelector(".summary-value .numeric");
      if (value === null) throw new Error("A total is not in tabular figures.");
      return [item.querySelector(".summary-label")!.textContent!, value.textContent!];
    });
}

describe("Sending on the Overview", () => {
  it("shows the project's four totals as labelled values, in the viewer's number format", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: createFakeProjectClient({ metrics: { [PROJECT.id]: TOTALS } }),
    });
    const number = new Intl.NumberFormat();
    expect(await totals()).toEqual([
      ["Billable emails", number.format(12_345)],
      ["Delivered", number.format(12_001)],
      ["Bounced", "97"],
      ["Complaints", "3"],
    ]);
  });

  it("shows a member the totals too", async () => {
    renderAt("/", {
      workspaces: stubWorkspaces({
        listWorkspaces: () => Promise.resolve([{ ...TEST_WORKSPACE, role: "member" }]),
        listProjects: () => Promise.resolve([PROJECT]),
      }),
      project: createFakeProjectClient({ metrics: { [PROJECT.id]: TOTALS } }),
    });
    expect((await totals())[3]).toEqual(["Complaints", "3"]);
  });

  it("says the totals are of all time, since the project was created", async () => {
    renderAt("/", { workspaces: withProject() });
    await totals();
    expect(await sending()).toHaveTextContent(/Since the project was created\./);
  });

  // ADR 0047: the ledger's figure is billable, not sent; and each delivery count is its own first-time
  // fact, so one message can be in more than one of them.
  it("says what the billable emails are, and that the delivery counts can overlap", async () => {
    renderAt("/", { workspaces: withProject() });
    await totals();
    const section = await sending();
    expect(section).toHaveTextContent(
      /Billable emails are those the provider reported sending within 72 hours of the attempt, less any it refused or dropped for a suppression list\./,
    );
    expect(section).toHaveTextContent(
      /Delivered, Bounced and Complaints each count the messages the provider reported delivered, bounced or complained about, once each: a message delivered and then complained about counts in both\./,
    );
    expect(section).toHaveTextContent(
      /Each can be more or less than the billable emails: a message dropped for a suppression list is not billable, but counts as bounced\./,
    );
    expect(section).not.toHaveTextContent(/replaces a delivery/);
    expect(section).not.toHaveTextContent(/\bbilled\b/);
  });

  it("shows the all-time totals with no share, chart or tile: four counts and their labels only", async () => {
    renderAt("/", {
      workspaces: withProject(),
      project: createFakeProjectClient({ metrics: { [PROJECT.id]: TOTALS } }),
    });
    await totals();
    const section = await allTime();
    expect(section).not.toHaveTextContent("%");
    expect(section.querySelector(".panel, .tile, .tag, .chip, svg, canvas")).toBeNull();
  });

  it("reads the totals of the workspace's own project", async () => {
    const project = createFakeProjectClient({
      metrics: { prj_other: TOTALS, [PROJECT.id]: { ...TOTALS, billableEmails: 5 } },
    });
    const getMetrics = vi.spyOn(project, "getMetrics");
    renderAt("/", { workspaces: withProject(), project });
    expect((await totals())[0]).toEqual(["Billable emails", "5"]);
    expect(getMetrics).toHaveBeenCalledWith(PROJECT.id);
  });

  // Its own read: the counts run over every message, and Needs attention must not wait for them.
  it("does not hold up Needs attention while it reads", async () => {
    const project = createFakeProjectClient();
    vi.spyOn(project, "getMetrics").mockReturnValue(deferred<Metrics>().promise);
    renderAt("/", { workspaces: withProject(), project });
    expect(within(await allTime()).getByRole("status")).toHaveTextContent(
      "Loading the sending totals…",
    );
    const review = screen.getByRole("region", { name: "Needs attention" });
    expect(
      await within(review).findByText(/^No version is waiting for approval\./),
    ).toBeInTheDocument();
  });

  it("says why when the read fails, with no alert, and Try again reads again", async () => {
    const user = userEvent.setup();
    const project = createFakeProjectClient({ metrics: { [PROJECT.id]: TOTALS } });
    const answer = project.getMetrics.bind(project);
    let fail = true;
    // The totals fail once; the last 30 days are read as usual.
    const getMetrics = vi.spyOn(project, "getMetrics").mockImplementation((id, query) => {
      if (query !== undefined || !fail) return answer(id, query);
      fail = false;
      return Promise.reject(new ProjectError("forbidden"));
    });
    renderAt("/", { workspaces: withProject(), project });
    const section = await allTime();
    // Polite, not an alert: a screen reader hears it, and the page keeps one alert.
    const line = await within(section).findByText(/^Could not read the sending totals\./);
    expect(line).toHaveAttribute("role", "status");
    expect(line).toHaveClass("muted");
    // Needs attention read its own rows; the one alert on the page is never this section's.
    expect(within(section).queryByRole("alert")).toBeNull();
    await within(screen.getByRole("region", { name: "Needs attention" })).findByText(
      /^No version is waiting for approval\./,
    );
    await user.click(within(section).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(getMetrics.mock.calls.filter(([, query]) => query === undefined)).toHaveLength(2),
    );
    expect((await totals())[0]).toEqual([
      "Billable emails",
      new Intl.NumberFormat().format(12_345),
    ]);
  });

  it("raises one alert when the project cannot be read: Needs attention's", async () => {
    renderAt("/", {
      workspaces: stubWorkspaces({ listProjects: () => Promise.reject(new TypeError("network")) }),
    });
    const section = await sending();
    await within(section).findByText(/^Could not read the sending totals\./);
    await within(screen.getByRole("region", { name: "Needs attention" })).findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("says there is nothing to count when the workspace has no project yet", async () => {
    renderAt("/", { workspaces: stubWorkspaces() });
    const section = await sending();
    expect(
      await within(section).findByText("No project yet, so nothing has been sent."),
    ).toHaveClass("muted");
    expect(within(section).queryByRole("list")).toBeNull();
  });
});
