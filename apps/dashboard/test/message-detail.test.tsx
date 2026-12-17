// SPDX-License-Identifier: AGPL-3.0-only
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeProjectClient, ProjectError } from "../src/project/fake-project-client";
import type { Message, MessageWithRunLog, RunLogEntry } from "../src/project/project-client";
// Read as text: vitest.config.ts keeps the stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";
import {
  mayHaveBeenSent,
  NOT_SENT_FAILURES,
  outcomeExplanations,
  parseOutcome,
  REASON_WORDS,
  STATE_CODES,
} from "../src/pages/messages/message-codes";
import { formatDateTime } from "../src/ui/format";
import { deferred, renderAt, stubWorkspaces } from "./render";
import { ADA, customerProject, DELIVERED, RUN_LOG, SKIPPED } from "./customer-fixtures";
import { withProject } from "./workflow-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function open(message: Message, runLog: RunLogEntry[] = RUN_LOG) {
  return renderAt(`/messages/${message.id}`, {
    workspaces: withProject(),
    project: customerProject({ messages: [message], runLogs: { [message.runId]: runLog } }),
  });
}

/** The line the page leads with, which says whether the customer got the message. */
async function verdict(): Promise<HTMLElement> {
  await screen.findByRole("list", { name: "Summary" });
  const line = screen.getByRole("main").querySelector<HTMLElement>(".message-verdict");
  if (line === null) throw new Error("The page has no verdict line.");
  return line;
}

function summary(label: string): HTMLElement {
  const labelled = within(screen.getByRole("list", { name: "Summary" })).getByText(label);
  return labelled.nextElementSibling as HTMLElement;
}

function logTableRows(): HTMLElement[] {
  return within(screen.getByRole("table", { name: "Step log" }))
    .getAllByRole("row")
    .slice(1);
}

/** The step log's rows, each as its cells' text, the outcome without the line explaining it. */
function logRows(): (string | null)[][] {
  return logTableRows().map((row) =>
    within(row)
      .getAllByRole("cell")
      .map((cell) => (cell.querySelector(".log-outcome") ?? cell).textContent),
  );
}

/** The line under each outcome of the step log that explains it, or null. */
function explanations(): (string | null)[] {
  return logTableRows().map(
    (row) =>
      within(row).getAllByRole("cell")[1]!.querySelector(".outcome-explanation")?.textContent ??
      null,
  );
}

describe("Message", () => {
  it("ranks this message's recorded links by clicks and distinguishes links from people", async () => {
    const client = customerProject({ messages: [DELIVERED] });
    const click = (linkIndex: number) => ({
      at: 100,
      kind: "click" as const,
      class: "direct" as const,
      linkIndex,
      reason: null,
    });
    renderAt(`/messages/${DELIVERED.id}`, {
      workspaces: withProject(),
      project: {
        ...client,
        getMessage: async () => ({
          ...DELIVERED,
          runLog: [],
          engagements: [
            click(0),
            click(2),
            click(2),
            { ...click(0), linkIndex: null, kind: "open" },
            { ...click(3), class: "machine", reason: "decoy" },
          ],
        }),
      },
    });
    const section = await screen.findByRole("region", { name: "Recorded link clicks" });
    expect(
      within(section)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["Link 3 · 2 clicks", "Link 1 · 1 click"]);
    expect(section).toHaveTextContent("3 recorded clicks across 2 distinct links");
    expect(section).toHaveTextContent(/unique readers/i);
  });

  // Every verdict is in test/message-verdict.test.ts; these check the page shows it.
  it("says a skipped message was not sent, and why", async () => {
    open(SKIPPED);
    expect((await verdict()).textContent).toBe("Not sent: unsubscribed");
  });

  it("is headed Message, with the message's ID in mono under it", async () => {
    open(SKIPPED);
    await verdict();
    expect(screen.getByRole("heading", { level: 1, name: "Message" })).toBeInTheDocument();
    expect(screen.getByText(SKIPPED.id)).toHaveClass("mono");
  });

  it("says a delivered message was delivered, in green", async () => {
    open(DELIVERED);
    expect((await verdict()).textContent).toBe("Delivered");
    expect((await verdict()).querySelector("[data-tone]")).toHaveAttribute("data-tone", "success");
  });

  // ADR 0012: an unknown outcome is never reported as not sent.
  it("says a message whose outcome stayed unknown may have been sent", async () => {
    open({ ...SKIPPED, state: "failed", reason: "outcome_unknown", attemptCount: 1 });
    expect((await verdict()).textContent).toBe("May have been sent: the outcome stayed unknown");
  });

  it("reads a late confirmation from the message's step in the log", async () => {
    const message: Message = { ...SKIPPED, state: "failed", reason: "outcome_unknown" };
    open(message, [
      { stepId: message.stepId, outcome: "failed:outcome_unknown", at: 1 },
      { stepId: message.stepId, outcome: "accepted:late", at: 2 },
    ]);
    expect((await verdict()).textContent).toBe("Sent: the provider confirmed the send late");
    expect(logRows()[1]![1]).toBe("Accepted: the provider confirmed the send late");
  });

  it("shows a reason it does not know as the API gives it, in mono", async () => {
    open({ ...SKIPPED, reason: "new_reason" } as unknown as Message);
    expect((await verdict()).textContent).toBe("Not sent: new_reason");
    expect(within(await verdict()).getByText("new_reason")).toHaveClass("mono");
  });

  it("shows a state it does not know as the API gives it", async () => {
    open({ ...SKIPPED, state: "paused", reason: null } as unknown as Message);
    expect((await verdict()).textContent).toBe("Unknown state: paused");
    expect(summary("State")).toHaveTextContent("paused");
  });

  it("shows a delivery result it does not know as the API gives it", async () => {
    open({ ...DELIVERED, deliveryStatus: "deferred" } as unknown as Message);
    expect((await verdict()).textContent).toBe("Delivery result: deferred");
    expect(within(summary("Delivery")).getByText("deferred")).toHaveClass("mono");
  });

  // Issue #423: a message waiting on a retry says that it is tried again by itself, when, and
  // until when, in the server's times.
  it("says a message that sending could not take is tried again, when next, and until when", async () => {
    const nextAttemptAt = Date.UTC(2026, 11, 7, 14, 5);
    const retryUntil = Date.UTC(2026, 11, 8, 14, 0);
    open({
      ...SKIPPED,
      state: "queued",
      reason: "unavailable",
      attemptCount: 3,
      nextAttemptAt,
      retryUntil,
    });
    expect((await verdict()).textContent).toBe("Not sent yet: sending was unavailable");
    expect(screen.getByText(/^Tried again automatically/).textContent).toBe(
      `Tried again automatically. Next attempt: ${formatDateTime(nextAttemptAt)} or later. Retried until about ${formatDateTime(retryUntil)}.`,
    );
  });

  it("says nothing of retries for a message that is not waiting on one", async () => {
    open(DELIVERED);
    await verdict();
    expect(screen.queryByText(/Tried again/)).toBeNull();
  });

  it("says nothing of retries when the server answers neither time", async () => {
    const { nextAttemptAt: _next, retryUntil: _until, ...older } = DELIVERED;
    open(older as unknown as Message);
    await verdict();
    expect(screen.queryByText(/Tried again/)).toBeNull();
  });

  it("summarises the state, the delivery, the customer, the step and the attempts", async () => {
    open(DELIVERED);
    await verdict();
    expect(summary("State")).toHaveTextContent("Accepted");
    expect(summary("Delivery")).toHaveTextContent("Delivered");
    expect(within(summary("Customer")).getByRole("link")).toHaveAttribute(
      "href",
      `/customers/${ADA.id}`,
    );
    expect(summary("Step")).toHaveTextContent("send-welcome");
    expect(summary("Attempts")).toHaveTextContent(/^1$/);
  });

  // ADR 0077: the provider's message ID and its code stay with the operator.
  it("shows no provider message ID or provider's reason, even where a server sends them", async () => {
    open({
      ...SKIPPED,
      state: "failed",
      reason: "rejected",
      providerMessageId: "prov_1",
      providerReason: "bad_request",
    } as Message);
    await verdict();
    expect(screen.queryByText(/provider message ID|provider's reason/i)).toBeNull();
    expect(screen.queryByText("prov_1")).toBeNull();
    expect(screen.queryByText("bad_request")).toBeNull();
  });

  it("lists the run's step log as the server ordered it: the outcome in words, then the step", async () => {
    open(SKIPPED);
    await verdict();
    expect(logRows().map((cells) => cells.slice(1))).toEqual([
      ["Run started", "trigger"],
      ["Waiting: delay", "wait-a-day"],
      ["Completed", "wait-a-day"],
      ["Queued", "send-welcome"],
      ["Waiting: delay", "wait-two-days"],
      ["Sending", "send-welcome"],
      ["Accepted", "send-welcome"],
      ["Completed", "wait-two-days"],
      ["Skipped: unsubscribed", "send-reminder"],
      ["Completed", "send-reminder"],
    ]);
  });

  it("links the workflow at the version the message's run pinned, and the step in it", async () => {
    open({ ...SKIPPED, version: 3 });
    await verdict();
    expect(within(summary("Workflow")).getByRole("link")).toHaveAttribute(
      "href",
      "/workflows/welcome?version=3",
    );
    expect(summary("Workflow")).toHaveTextContent(/^welcome v3$/);
    expect(
      within(summary("Step")).getByRole("link", { name: "send-reminder, in welcome v3" }),
    ).toHaveAttribute("href", "/workflows/welcome?version=3&step=send-reminder");
    expect(screen.queryByText(/not linked/)).toBeNull();
    expect(screen.queryByText(/before workflows were recorded/)).toBeNull();
  });

  // A message whose run had ended before workflows were recorded has no workflow (messages.get).
  it("says plainly when the message's workflow was not recorded, and links no step", async () => {
    open({ ...SKIPPED, workflowId: null, version: null });
    await verdict();
    expect(summary("Workflow")).toHaveTextContent(/^Not recorded$/);
    expect(
      screen.getByText(
        "A message whose run had ended before workflows were recorded names its step, but not its workflow.",
      ),
    ).toBeInTheDocument();
    expect(within(summary("Step")).queryByRole("link")).toBeNull();
    expect(summary("Step")).toHaveTextContent("send-reminder");
  });

  // The outcome too, since a narrow screen scrolls the Step column out of view.
  it("sets the entries of the message's own step apart in the log", async () => {
    open(SKIPPED);
    await verdict();
    const table = screen.getByRole("table", { name: "Step log" });
    expect(
      within(table)
        .getAllByRole("strong")
        .map((cell) => cell.textContent),
    ).toEqual(["Skipped: unsubscribed", "send-reminder", "Completed", "send-reminder"]);
  });

  it("times each log entry to the second: a send's entries are seconds apart", async () => {
    open(DELIVERED);
    await verdict();
    const times = logRows()
      .filter(([, , step]) => step === "send-welcome")
      .map(([at]) => at);
    // Queued, sending and accepted, one second after another.
    expect(new Set(times).size).toBe(3);
  });

  // The outcomes core/src/engine/run.ts and core/src/commands/due-work.ts log for a run.
  it("puts a run's outcomes in words, and shows one it does not know in mono", async () => {
    open(SKIPPED, [
      { stepId: "send-reminder", outcome: "paused:new_reason", at: 1 },
      { stepId: "check", outcome: "completed:condition_met", at: 2 },
      { stepId: "check", outcome: "exited:condition_not_met", at: 3 },
      { stepId: "stop", outcome: "exited:exit_step", at: 4 },
      { stepId: "send-reminder", outcome: "exited:workflow_stopped", at: 5 },
      // A run's failure is not a failed send.
      { stepId: "send-reminder", outcome: "failed:step_missing", at: 6 },
      { stepId: "send-reminder", outcome: "failed:version_missing", at: 7 },
      { stepId: "send-reminder", outcome: "failed:rejected", at: 8 },
    ]);
    await verdict();
    expect(logRows().map(([, outcome]) => outcome)).toEqual([
      "paused: new_reason",
      "Completed: condition met",
      "Run exited: condition not met",
      "Run exited: exit step",
      "Run exited: workflow stopped",
      "Run failed: step missing",
      "Run failed: version missing",
      "Failed: it was rejected",
    ]);
    expect(screen.getByText("paused:")).toHaveClass("mono");
  });

  it("explains each outcome in a plain line under it", async () => {
    open(SKIPPED);
    await verdict();
    expect(explanations()).toEqual([
      "An event started this run.",
      "The run waits here until the delay is over.",
      // A Completed on a step waiting on its delay ends the delay; any other ends the run.
      "The delay is over, so the run went on.",
      "Waiting its turn to be sent.",
      "The run waits here until the delay is over.",
      "The send to the provider started, waiting for its answer.",
      "The provider took the message to deliver. Whether it was delivered comes later.",
      "The delay is over, so the run went on.",
      "The customer had unsubscribed, so nothing was sent.",
      "The run ended here.",
    ]);
    // Muted under the outcome, never in bold with the message's own step.
    const line = screen.getAllByText("Waiting its turn to be sent.")[0]!;
    expect(line).toHaveClass("outcome-explanation");
    expect(line.closest("strong")).toBeNull();
    // The Completed entry explains itself, so the line under the table does not.
    expect(screen.queryByText(/may be the run.s end/)).toBeNull();
  });

  it("ends a run on a delay step: the first Completed ends the delay, the second the run", () => {
    const entry = (outcome: string) => ({ stepId: "wait-1d", outcome, at: 0 });
    expect(
      outcomeExplanations([entry("waiting:delay"), entry("completed"), entry("completed")]),
    ).toEqual([
      "The run waits here until the delay is over.",
      "The delay is over, so the run went on.",
      "The run ended here.",
    ]);
  });

  // A copied list, not read from core: a new core outcome needs adding here and to the words.
  // Every outcome core writes: core/src/engine/run.ts, core/src/commands/events.ts,
  // core/src/commands/due-work.ts, and a message's states and reasons (core/src/messages/states.ts).
  it("explains every outcome the server logs today, and none it does not know, which stays as given", async () => {
    const known = [
      "started",
      "skipped:already_active",
      "waiting:delay",
      "completed",
      "completed:condition_met",
      "exited:condition_not_met",
      "exited:exit_step",
      "exited:workflow_stopped",
      "failed:step_missing",
      "failed:version_missing",
      "queued",
      "queued:unavailable",
      "waiting:plan_limit",
      "sending",
      "accepted",
      "accepted:late",
      "unknown:unconfirmed",
      "failed:rejected",
      "failed:unavailable",
      "failed:retries_exhausted",
      "failed:outcome_unknown",
      "skipped:customer_missing",
      "skipped:no_address",
      "skipped:unsubscribed",
      "skipped:suppressed",
      "skipped:workflow_stopped",
      "skipped:sender_not_verified",
      "skipped:content_too_large",
      "skipped:plan_limit",
    ];
    open(SKIPPED, [
      ...known.map((outcome, at) => ({ stepId: "send-reminder", outcome, at })),
      { stepId: "send-reminder", outcome: "paused:new_reason", at: 99 },
      { stepId: "send-reminder", outcome: "failed:new_reason", at: 100 },
    ]);
    await verdict();
    const lines = explanations();
    expect(lines.slice(0, known.length).every((line) => line !== null && line.length > 0)).toBe(
      true,
    );
    // Every state and reason the dashboard has words for is explained in at least one outcome,
    // so a reason added to the words without an explanation fails here.
    const parts = new Set(known.flatMap((outcome) => outcome.split(":")));
    expect(
      [...STATE_CODES, ...Object.keys(REASON_WORDS)].filter((code) => !parts.has(code)),
    ).toEqual([]);
    // ADR 0012: an outcome that may have been sent says so, and never that nothing was sent; a
    // failure that was not taken to be sent says it was not sent.
    known.forEach((outcome, index) => {
      const { state, reason } = parseOutcome(outcome);
      if (mayHaveBeenSent(state, reason)) {
        expect(lines[index]).toMatch(/may have been sent/);
        expect(lines[index]).not.toMatch(/was not sent|nothing was sent/);
      }
      if (state === "failed" && reason !== null && NOT_SENT_FAILURES.includes(reason)) {
        expect(lines[index]).toMatch(/not sent/);
      }
    });
    // A code this build does not know gets no line, and is shown as the API gives it.
    expect(lines.slice(known.length)).toEqual([null, null]);
    expect(logRows().at(-2)![1]).toBe("paused: new_reason");
    // A run that never started is in words too, not shown as an unknown code with a line under it.
    expect(logRows()[1]![1]).toBe("Skipped: already in the workflow");
  });

  it("says in the log that an unknown outcome may have been sent and is not sent again (ADR 0012)", async () => {
    open(SKIPPED, [
      { stepId: "send-reminder", outcome: "unknown:unconfirmed", at: 1 },
      { stepId: "send-reminder", outcome: "failed:outcome_unknown", at: 2 },
      { stepId: "send-reminder", outcome: "failed:rejected", at: 3 },
    ]);
    await verdict();
    expect(explanations()).toEqual([
      "The send got no clear answer, so it may have been sent. It is not sent again by itself.",
      "The outcome stayed unknown, so it may have been sent. It is not sent again.",
      "The message was refused, so it was not sent.",
    ]);
  });

  it("shows the message's strongest engagement after its delivery in the summary, with why it is an estimate", async () => {
    open({ ...DELIVERED, facts: { ...DELIVERED.facts, firstClickAt: 1 } });
    await verdict();
    expect(summary("Delivery").querySelector(".engagement [aria-hidden='true']")).toHaveTextContent(
      "clicked (machine, est.)",
    );
    expect(screen.getByText(/^"est." marks an estimate/)).toBeInTheDocument();
  });

  it("says nothing of engagement or estimates for a message with none", async () => {
    open(DELIVERED);
    await verdict();
    expect(summary("Delivery")).toHaveTextContent(/^Delivered$/);
    expect(screen.queryByText(/are estimates/)).toBeNull();
  });

  it("has no chip, tag or code box", async () => {
    open({ ...SKIPPED, reason: "new_reason" } as unknown as Message);
    await verdict();
    expect(screen.getByRole("main").querySelector(".tag, .chip, .waiting, code")).toBeNull();
  });

  it("never renders a step ID as HTML", async () => {
    open({ ...SKIPPED, stepId: "<img src=x onerror=alert(1)>" }, [
      { stepId: "<b>s</b>", outcome: "completed", at: 1 },
    ]);
    await verdict();
    expect(screen.getByRole("main").querySelector("img, b")).toBeNull();
    expect(screen.getByText("<b>s</b>")).toBeInTheDocument();
  });

  it("says when the run's log has no entries, and nothing about their order", async () => {
    open(SKIPPED, []);
    await verdict();
    expect(screen.getByText("No log entries")).toBeInTheDocument();
    expect(screen.queryByText(/in the order/i)).toBeNull();
  });

  // The server scopes `messages.get` by project; this checks the page's answer to that.
  it("says a message is not found when only another project has it", async () => {
    renderAt(`/messages/${SKIPPED.id}`, {
      workspaces: withProject(),
      project: createFakeProjectClient({
        messages: { prj_other: [SKIPPED] },
        runLogs: { prj_other: { [SKIPPED.runId]: RUN_LOG } },
      }),
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Message not found" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("main").querySelector(".message-verdict")).toBeNull();
  });

  it("says the message is not found, and where messages are listed", async () => {
    renderAt("/messages/msg_none", { workspaces: withProject(), project: customerProject() });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Message not found" }),
    ).toBeInTheDocument();
    expect(screen.getByText("msg_none")).toHaveAttribute("data-author-text", "tinted");
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Messages" }),
    ).toHaveAttribute("href", "/messages");
  });

  // `messages.get` takes only the ID, so a refused input is an ID that names no message.
  it("says the message is not found for an ID the API does not take", async () => {
    renderAt(`/messages/${"x".repeat(65)}`, {
      workspaces: withProject(),
      project: {
        ...customerProject(),
        getMessage: () => Promise.reject(new ProjectError("validation_error")),
      },
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Message not found" }),
    ).toBeInTheDocument();
  });

  it("says the workspace has no project yet", async () => {
    renderAt(`/messages/${SKIPPED.id}`, {
      workspaces: stubWorkspaces(),
      project: customerProject(),
    });
    expect(await screen.findByText("No project yet")).toBeInTheDocument();
  });

  it("shows loading while it reads, then an error with Try again when the read fails", async () => {
    const user = userEvent.setup();
    const client = customerProject();
    const first = deferred<MessageWithRunLog>();
    const getMessage = vi.fn(client.getMessage).mockReturnValueOnce(first.promise);
    renderAt(`/messages/${SKIPPED.id}`, {
      workspaces: withProject(),
      project: { ...client, getMessage },
    });
    // Held until the page has asked, so loading is on screen for as long as the test looks.
    await waitFor(() => expect(getMessage).toHaveBeenCalled());
    expect(screen.getByText("Loading the message…")).toBeInTheDocument();
    first.reject(new ProjectError("forbidden"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the message");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await verdict()).toHaveTextContent("Not sent: unsubscribed");
  });

  // jsdom lays nothing out, so the rules are read as written, as the flow's tests read theirs.
  it("gives the links to and on a message's page a 44px press area on touch", () => {
    const touch =
      /@media \(max-width: 48rem\), \(pointer: coarse\)\s*\{\s*\.message-link\s*\{[\s\S]*?\n\}/.exec(
        componentsCss,
      )?.[0];
    expect(touch).toMatch(/\.message-link\s*\{[^}]*min-height:\s*2\.75rem;/);
    expect(touch).toMatch(/\.message-summary a::after\s*\{[^}]*height:\s*2\.75rem;/);
  });

  it("keeps a log outcome's state whole and lets its reason wrap between words", () => {
    const rule = /([^{}]*)\{\s*white-space:\s*nowrap;\s*\}/g;
    const unwrapped = [...componentsCss.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(rule)]
      .map(([, selectors]) => selectors!.split(",").map((selector) => selector.trim()))
      .flat()
      .filter((selector) => selector.includes(".log-outcome"));
    expect(unwrapped.sort()).toEqual([".log-outcome > .mono", ".log-outcome > span:first-child"]);
  });

  it("reads the message again on Refresh, and says when", async () => {
    const user = userEvent.setup();
    const client = customerProject({ messages: [SKIPPED], runLogs: { [SKIPPED.runId]: RUN_LOG } });
    const sent: MessageWithRunLog = {
      ...SKIPPED,
      state: "accepted",
      reason: null,
      runLog: [],
      engagements: [],
    };
    const getMessage = vi
      .fn(client.getMessage)
      .mockResolvedValueOnce({
        ...SKIPPED,
        state: "queued",
        reason: null,
        runLog: [],
        engagements: [],
      })
      .mockResolvedValueOnce(sent);
    renderAt(`/messages/${SKIPPED.id}`, {
      workspaces: withProject(),
      project: { ...client, getMessage },
    });
    expect((await verdict()).textContent).toBe("Not sent yet");
    expect(screen.getByRole("status")).toHaveTextContent(/^Read at /);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(screen.getByRole("main").querySelector(".message-verdict")).toHaveTextContent(
        "Sent: no delivery result yet",
      ),
    );
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveFocus();
  });

  it("keeps the message and says why when a refresh fails", async () => {
    const user = userEvent.setup();
    const client = customerProject({ messages: [SKIPPED], runLogs: { [SKIPPED.runId]: RUN_LOG } });
    const getMessage = vi
      .fn(client.getMessage)
      .mockResolvedValueOnce({ ...SKIPPED, runLog: RUN_LOG, engagements: [] })
      .mockRejectedValueOnce(new ProjectError("forbidden"));
    renderAt(`/messages/${SKIPPED.id}`, {
      workspaces: withProject(),
      project: { ...client, getMessage },
    });
    expect((await verdict()).textContent).toBe("Not sent: unsubscribed");
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh the message.");
    expect((await verdict()).textContent).toBe("Not sent: unsubscribed");
  });

  it("titles the tab Message, never with an ID", async () => {
    open(SKIPPED);
    await verdict();
    await waitFor(() => expect(document.title).toBe("Message · Customer.lite"));
  });

  it("shows the other message when the path changes", async () => {
    const view = renderAt(`/messages/${SKIPPED.id}`, {
      workspaces: withProject(),
      project: customerProject(),
    });
    expect(await verdict()).toHaveTextContent("Not sent: unsubscribed");
    await view.navigate(`/messages/${DELIVERED.id}`);
    // Looked up afresh each time: the first message's line goes while the second loads.
    await waitFor(() =>
      expect(screen.getByRole("main").querySelector(".message-verdict")).toHaveTextContent(
        /^Delivered$/,
      ),
    );
    expect(screen.getByText(DELIVERED.id)).toHaveClass("mono");
  });

  it("keeps the focus on the heading when the message arrives after a navigation", async () => {
    const user = userEvent.setup();
    renderAt(`/customers/${ADA.id}`, { workspaces: withProject(), project: customerProject() });
    await screen.findByRole("heading", { level: 1, name: ADA.id });
    const [newest] = within(screen.getByRole("list", { name: "Activity" })).getAllByRole("link", {
      name: /^Message of/,
    });
    await user.click(newest!);
    await verdict();
    expect(screen.getByRole("heading", { level: 1, name: "Message" })).toHaveFocus();
  });
});
