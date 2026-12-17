// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, type FakeWorkflow } from "../src/project/fake-project-client";
import type { ProjectClient, Workflow } from "../src/project/project-client";
import { ActivationRows, InShort, InShortRows, type FlowDefinition } from "../src/workflows";
import { deferred, renderAt } from "./render";
import { PROJECT, TRIAL, WELCOME, withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

type Definition = Workflow["definition"];

function project(workflows: FakeWorkflow[]): ProjectClient {
  return createFakeProjectClient({ workflows: { [PROJECT.id]: workflows } });
}

function open(path: string, workflows: FakeWorkflow[] = [WELCOME, TRIAL]) {
  return renderAt(path, { workspaces: withProject(), project: project(workflows) });
}

async function inShort(): Promise<HTMLElement> {
  return screen.findByRole("region", { name: "In short" });
}

/** The row of "In short" whose title is `title`. */
async function row(title: string): Promise<HTMLElement> {
  const region = await inShort();
  const term = within(region).getByText(title, { selector: "dt" });
  return term.parentElement!;
}

/** The rows of "In short", each its title and what it says. */
async function rows(): Promise<Record<string, string>> {
  const region = await inShort();
  return Object.fromEntries(
    within(region)
      .getAllByRole("term")
      .map((term) => [term.textContent ?? "", term.nextElementSibling?.textContent ?? ""]),
  );
}

/** Selects a tab of the page, by its name. */
async function chooseTab(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole("tab", { name }));
  await screen.findByRole("tab", { name, selected: true });
}

/** In short of a definition triggered by `trigger` that runs `steps`, on its own. */
function say(steps: unknown[], trigger: unknown = { type: "event", event: "trial.ending" }) {
  render(
    <MemoryRouter>
      <InShort version="Version 1 (latest)">
        <InShortRows
          definition={{ trigger, steps } as Definition}
          stepLink={(stepId) => ({ search: `?step=${stepId}` })}
        />
      </InShort>
    </MemoryRouter>,
  );
  return rows();
}

const send = (id: string, subject: string, from = "hello@example.test") => ({
  id,
  type: "send_email",
  from,
  subject,
  body: "Hi.",
});
const wait = (id: string, seconds: number) => ({ id, type: "delay", seconds });
const exit = (id: string) => ({ id, type: "exit" });
const condition = (id: string, attribute = "plan") => ({
  id,
  type: "condition",
  attribute,
  operator: "exists",
});

describe("Workflow, In short on Overview", () => {
  it("says the version on screen on Overview, in a row for each part, under its version", async () => {
    open("/workflows/wf_welcome");
    const overview = await screen.findByRole("tabpanel", { name: "Overview" });
    const region = await inShort();
    expect(overview).toContainElement(region);
    expect(within(region).getByText("Version 3 (latest)")).toBeInTheDocument();
    expect(region).toHaveTextContent("This is the latest version. It is not live");
    expect(await rows()).toEqual({
      Trigger:
        "A run starts each time signup.completed is received, except for a customer whose earlier run of this workflow is still going.",
      Steps: "2 steps, in order: a wait of 1 day and an email.",
      Conditions: "None.",
      Exit: "None: a run ends after its last step.",
      Sends: "1 email: “Welcome v3” from hello@example.test.",
    });
  });

  it("says when the live version is on screen but the workflow is stopped", async () => {
    open("/workflows/wf_trial", [
      { ...TRIAL, status: "stopped", liveVersion: 1 } satisfies FakeWorkflow,
    ]);
    const region = await inShort();
    expect(within(region).getByText("Version 1 (live and latest)")).toBeInTheDocument();
    expect(region).toHaveTextContent("the workflow is stopped: no run starts");
  });

  it("ends each row about a step with a link that shows it on Steps, outside the sentence", async () => {
    open("/workflows/wf_welcome?period=7d");
    expect(within(await row("Trigger")).queryByRole("link")).toBeNull();
    expect(within(await row("Conditions")).queryByRole("link")).toBeNull();
    expect(within(await row("Steps")).getByRole("link", { name: "Show step 1" })).toHaveAttribute(
      "href",
      "/workflows/wf_welcome?period=7d&tab=steps&version=3&step=wait",
    );
    const sends = within(await row("Sends")).getByRole("link", { name: "Show step 2" });
    expect(sends).toHaveAttribute(
      "href",
      "/workflows/wf_welcome?period=7d&tab=steps&version=3&step=send",
    );
    expect(sends.closest("dd")).toHaveClass("in-short-link");
  });

  it("opens Steps on the step's panel, with the focus, and Back returns to Overview", async () => {
    const user = userEvent.setup();
    const view = open("/workflows/wf_welcome");
    await user.click(within(await row("Sends")).getByRole("link", { name: "Show step 2" }));
    expect(await screen.findByRole("heading", { name: "Step 2: Send email" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Workflow", selected: true })).toBeInTheDocument();
    // The address forgets the step, so a reload shows the page as usual.
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows/wf_welcome?tab=steps"));
    await view.back();
    await screen.findByRole("tab", { name: "Overview", selected: true });
    expect(view.location()).toBe("/workflows/wf_welcome");
  });

  it("opens another step from Overview once Steps is on screen", async () => {
    const user = userEvent.setup();
    const view = open("/workflows/wf_welcome");
    await user.click(within(await row("Sends")).getByRole("link", { name: "Show step 2" }));
    await screen.findByRole("heading", { name: "Step 2: Send email" });
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows/wf_welcome?tab=steps"));
    await chooseTab(user, "Overview");
    await user.click(within(await row("Steps")).getByRole("link", { name: "Show step 1" }));
    expect(await screen.findByRole("heading", { name: "Step 1: Delay" })).toHaveFocus();
    expect(screen.queryByRole("region", { name: "Step 2: Send email" })).toBeNull();
  });

  it("opens the step already open again, with the focus, rather than closing it", async () => {
    const user = userEvent.setup();
    const view = open("/workflows/wf_welcome");
    await user.click(within(await row("Steps")).getByRole("link", { name: "Show step 1" }));
    await screen.findByRole("heading", { name: "Step 1: Delay" });
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows/wf_welcome?tab=steps"));
    await chooseTab(user, "Overview");
    await user.click(within(await row("Steps")).getByRole("link", { name: "Show step 1" }));
    await screen.findByRole("tab", { name: "Workflow", selected: true });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Step 1: Delay" })).toHaveFocus(),
    );
  });

  it("keeps the displayed version and explains an unavailable linked version", async () => {
    const user = userEvent.setup();
    const view = open("/workflows/wf_welcome");
    await chooseTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 1 on Workflow" }));
    await screen.findByRole("list", { name: "Steps of version 1" });
    await view.navigate("/workflows/wf_welcome?version=9&step=send");
    await waitFor(() => expect(view.renderedLocation()).toBe("/workflows/wf_welcome?tab=steps"));
    expect(
      await screen.findByText("The linked version v9 is unavailable. Showing v1."),
    ).toBeVisible();
    expect(screen.getByRole("list", { name: "Steps of version 1" })).toBeInTheDocument();
  });

  it("follows the version on screen, and shows another from its note, staying on Overview", async () => {
    const user = userEvent.setup();
    open("/workflows/wf_welcome");
    await inShort();
    await chooseTab(user, "Workflow");
    await user.click(screen.getByRole("button", { name: "View saved version" }));
    await user.click(await screen.findByRole("button", { name: "Show the live version (v2)" }));
    await screen.findByRole("list", { name: "Steps of version 2" });
    await chooseTab(user, "Overview");
    const region = await inShort();
    expect(within(region).getByText("Version 2 (live)")).toBeInTheDocument();
    // The go-live panel above is about v3: the note says which version this is.
    expect(region).toHaveTextContent("This is the live version: new runs start on it. v3");
    expect((await rows()).Sends).toBe("1 email: “Welcome v2” from hello@example.test.");
    expect(within(await row("Sends")).getByRole("link")).toHaveAttribute(
      "href",
      "/workflows/wf_welcome?tab=steps&version=2&step=send",
    );
    await user.click(within(region).getByRole("button", { name: "Show the latest version (v3)" }));
    expect(within(await inShort()).getByText("Version 3 (latest)")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Overview", selected: true })).toBeInTheDocument();
  });

  it("moves the focus to its heading when its note shows a version not read yet", async () => {
    const user = userEvent.setup();
    const client = project([WELCOME]);
    const read = deferred<never>();
    vi.spyOn(client, "getWorkflowVersion").mockReturnValue(read.promise);
    renderAt("/workflows/wf_welcome", { workspaces: withProject(), project: client });
    const region = await inShort();
    await user.click(within(region).getByRole("button", { name: "Show the live version (v2)" }));
    expect(within(region).getByText("Version 2 (live)")).toBeInTheDocument();
    expect(within(region).getByText("Loading version 2…")).toBeInTheDocument();
    expect(within(region).getByRole("heading", { name: "In short" })).toHaveFocus();
  });

  it("moves the focus to its heading when its note shows the live and latest version", async () => {
    const user = userEvent.setup();
    open("/workflows/wf_welcome?version=1", [{ ...WELCOME, liveVersion: 3 }]);
    await user.click(await screen.findByRole("tab", { name: "Overview" }));
    const region = await inShort();
    await user.click(within(region).getByRole("button", { name: "Show the latest version (v3)" }));
    expect(within(region).getByText("Version 3 (live and latest)")).toBeInTheDocument();
    expect(within(region).queryByRole("button")).toBeNull();
    const heading = within(region).getByRole("heading", { name: "In short" });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAccessibleDescription("Version 3 (live and latest)");
  });

  it("waits, and fails, with the version on screen, which it reads with Steps", async () => {
    const user = userEvent.setup();
    const client = project([WELCOME]);
    const read = deferred<never>();
    const getVersion = vi.spyOn(client, "getWorkflowVersion").mockReturnValue(read.promise);
    renderAt("/workflows/wf_welcome", { workspaces: withProject(), project: client });
    await inShort();
    await chooseTab(user, "Versions");
    await user.click(screen.getByRole("button", { name: "Show version 2 on Workflow" }));
    await chooseTab(user, "Overview");
    const overview = screen.getByRole("tabpanel", { name: "Overview" });
    // The heading and the note stay; the rows wait.
    expect(within(await inShort()).getByText("Loading version 2…")).toBeInTheDocument();
    expect(within(await inShort()).queryAllByRole("term")).toEqual([]);
    await waitFor(() => expect(getVersion).toHaveBeenCalledTimes(1));
    read.reject(new Error("offline"));
    expect(await within(overview).findByRole("alert")).toHaveTextContent(
      "Could not load version 2",
    );
    getVersion.mockRestore();
    await user.click(within(overview).getByRole("button", { name: "Try again" }));
    expect(within(await inShort()).getByText("Version 2 (live)")).toBeInTheDocument();
  });

  it("tints the author's text, shows invisible characters, and escapes HTML", async () => {
    open("/workflows/wf_trial", [
      {
        ...TRIAL,
        versions: [
          {
            createdAt: 0,
            definition: {
              trigger: { type: "event", event: "go​" },
              steps: [send("send", "<b>bold</b>", "a​@example.test")],
            } as Definition,
          },
        ],
      },
    ]);
    const region = await inShort();
    for (const text of ["go⟨U+200B⟩", "a⟨U+200B⟩@example.test", "<b>bold</b>"]) {
      expect(within(region).getByText(text).closest("[data-author-text]")).toHaveAttribute(
        "data-author-text",
        "tinted",
      );
    }
    expect(region.querySelector("b")).toBeNull();
  });
});

describe("In short, its sentences", () => {
  it("says the first condition, where the others are, and that each can end the run", async () => {
    const said = await say([
      { id: "pro", type: "condition", attribute: "plan", operator: "equals", value: "pro" },
      condition("known", "name"),
      { id: "blank", type: "condition", attribute: "note", operator: "equals", value: "" },
      send("send", "Thanks"),
    ]);
    expect(said.Conditions).toBe(
      'Step 1 goes on only if plan equals "pro"; otherwise the run exits. Steps 2 and 3 are conditions too; the run exits at any that does not hold.',
    );
    expect(said.Exit).toBe(
      "None: a run ends after its last step, or at a condition that does not hold.",
    );
    document.body.innerHTML = "";
    expect((await say([condition("c"), exit("stop")])).Exit).toBe(
      "The run exits at step 2, or earlier at a condition that does not hold.",
    );
  });

  it("says a second condition in the singular", async () => {
    expect((await say([condition("a"), condition("b")])).Conditions).toBe(
      "Step 1 goes on only if plan has a value; otherwise the run exits. Step 2 is a condition too; the run exits if it does not hold.",
    );
  });

  it("says a condition with equals and no value as such, not mid-sentence", async () => {
    const said = await say([
      { id: "odd", type: "condition", attribute: "plan", operator: "equals" },
    ]);
    expect(said.Conditions).toBe(
      "Step 1 goes on only if plan equals no value; otherwise the run exits.",
    );
  });

  it("says where the run exits, and that the steps after it never run", async () => {
    const said = await say([send("a", "First"), exit("stop"), wait("w", 60), send("b", "Never")]);
    expect(said.Exit).toBe("The run exits at step 2. The 2 steps after it never run.");
    // Every send step counts, as "sends email" and approval count them.
    expect(said.Sends).toBe(
      "2 emails: “First” from hello@example.test and “Never” from hello@example.test. 1 of them is after the exit, so it never sends.",
    );
  });

  it("says one step after the exit in the singular, and counts the first exit only", async () => {
    const said = await say([exit("stop"), exit("again")]);
    expect(said.Exit).toBe("The run exits at step 1. The step after it never runs.");
  });

  it("says conditions and sends after the exit never run", async () => {
    const one = await say([exit("stop"), condition("c"), send("s", "Late")]);
    expect(one.Conditions).toBe(
      "Step 2 goes on only if plan has a value; otherwise the run exits. It is after the exit, so it never runs.",
    );
    expect(one.Sends).toBe(
      "1 email: “Late” from hello@example.test. It is after the exit, so it never sends.",
    );
  });

  it("says in the plural that several sends after the exit never send", async () => {
    const said = await say([exit("stop"), send("a", "A"), send("b", "B")]);
    expect(said.Sends).toMatch(/ 2 of them are after the exit, so they never send\.$/);
  });

  it("takes an exit it cannot read for one, as the engine does", async () => {
    const said = await say([{ type: "exit" }, send("s", "Hi")]);
    expect(said.Steps).toBe(
      "2 steps, in order: an Exit step this dashboard cannot read and an email.",
    );
    expect(said.Exit).toBe("The run exits at step 1. The step after it never runs.");
    expect(said.Sends).toMatch(/It is after the exit, so it never sends\.$/);
  });

  it("says a version with no send sends no email, and one step in the singular", async () => {
    const said = await say([wait("w", 3600)]);
    expect(said.Steps).toBe("1 step: a wait of 1 hour.");
    expect(said.Sends).toBe("None: this version sends no email.");
  });

  it("says None for a version with no steps", async () => {
    const said = await say([]);
    expect(said.Steps).toBe("None.");
    expect(said.Conditions).toBe("None.");
  });

  it("names what it cannot read, and steps that are not objects, without dropping them", async () => {
    const said = await say(
      [{ id: "text", type: "sms", to: "x" }, { id: "bad-send", type: "send_email" }, null, 5],
      { type: "schedule", every: "day" },
    );
    expect(said.Trigger).toBe("A trigger this dashboard cannot read, of type schedule.");
    expect(said.Steps).toBe(
      "4 steps, in order: a step this dashboard cannot read, a Send email step this dashboard cannot read, a step this dashboard cannot read, and a step this dashboard cannot read.",
    );
    // A send step it cannot read may still send.
    expect(said.Sends).toBe("1 email: one this dashboard cannot read.");
  });

  it("says a trigger with no type as such", async () => {
    expect((await say([], null)).Trigger).toBe(
      "A trigger this dashboard cannot read, with no type.",
    );
  });

  it("names five steps, and of six names four and counts the rest", async () => {
    const five = Array.from({ length: 5 }, (_, index) => wait(`w${index}`, 60));
    const minute = "a wait of 1 minute";
    expect((await say(five)).Steps).toBe(
      `5 steps, in order: ${minute}, ${minute}, ${minute}, ${minute}, and ${minute}.`,
    );
    document.body.innerHTML = "";
    expect((await say([...five, exit("end")])).Steps).toBe(
      `6 steps, in order: ${minute}, ${minute}, ${minute}, ${minute}, and 2 more.`,
    );
  });

  it("names three emails and counts the rest", async () => {
    const said = await say([
      send("a", "A"),
      send("b", "B"),
      send("c", "", ""),
      send("d", "D"),
      send("e", "E"),
    ]);
    expect(said.Sends).toBe(
      "5 emails: “A” from hello@example.test, “B” from hello@example.test, one with no subject with no sender, and 2 more.",
    );
  });

  it("does not link a step it could not open: one with no ID, or an ID two steps share", async () => {
    await say([
      { type: "condition", attribute: "plan", operator: "exists" },
      send("twin", "One"),
      send("twin", "Two"),
    ]);
    const region = await inShort();
    expect(within(region).queryAllByRole("link")).toEqual([]);
    // A row with no link has no empty cell for one.
    expect(region.querySelectorAll(".in-short-link")).toHaveLength(0);
    expect((await rows()).Conditions).toBe("Step 1 is a condition this dashboard cannot read.");
  });
});

describe("the activation summary", () => {
  function review(definition: FlowDefinition) {
    return render(
      <MemoryRouter>
        <ActivationRows
          definition={definition}
          stepLink={(id) => `?step=${id}`}
          openStepsInNewTab={false}
        />
      </MemoryRouter>,
    );
  }

  it("leaves unreadable paths opaque", () => {
    review({
      trigger: { type: "event", event: "joined" },
      steps: [{ id: "stop", type: "exit" }],
      graph: { version: 7 },
    });
    expect(screen.getByText("This dashboard cannot read the workflow paths.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("describes conditions and unreachable steps of a legacy chain", () => {
    review({
      trigger: { type: "event", event: "joined" },
      steps: [
        { id: "check", type: "condition", attribute: "plan", operator: "exists" },
        { id: "stop", type: "exit" },
        { id: "wait", type: "delay", seconds: 3600 },
      ],
    });
    expect(screen.getByText(/The run exits if the condition is not met/)).toBeInTheDocument();
    expect(screen.getByText(/This step follows an exit and never runs/)).toHaveTextContent(
      "1 hour",
    );
  });

  it("lets readers expand long reviews without hiding the trigger", async () => {
    review({
      trigger: { type: "event", event: "joined" },
      steps: Array.from({ length: 6 }, (_, i) => ({ id: `wait-${i}`, type: "delay", seconds: 60 })),
    });
    expect(screen.getByText("joined")).toBeVisible();
    const toggle = screen.getByText("Review all 6 steps");
    const details = toggle.closest("details")!;
    expect(details.open).toBe(false);
    await userEvent.click(toggle);
    expect(details.open).toBe(true);
    expect(within(details).getByRole("link", { name: "Show step 6" })).toBeVisible();
  });
});
