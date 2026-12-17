// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { WorkflowFlow, type FlowDefinition, type Issue } from "../src/workflows";
import { ID_FORMAT, issuesByNode, stepChanges } from "../src/workflows/definition";
// Read as text: vitest.config.ts keeps this stylesheet's content for `?raw`.
import componentsCss from "../src/ui/components.css?raw";

const UNKNOWN = { id: "sms", type: "send_sms", to: "+1", nested: { keep: true } };

const DEFINITION = {
  trigger: { type: "event", event: "signup.completed" },
  steps: [
    { id: "wait", type: "delay", seconds: 259_200 },
    { id: "pro-only", type: "condition", attribute: "plan", operator: "equals", value: "pro" },
    {
      id: "welcome",
      type: "send_email",
      from: "hello@example.test",
      subject: "Welcome",
      body: "Hi",
      future: "future-field",
    },
    UNKNOWN,
    { id: "stop", type: "exit" },
  ],
} satisfies FlowDefinition;

/** Renders the flow in edit mode, with `issues` as the refusal of a save of `initial`. */
function editing(
  initial: FlowDefinition = DEFINITION,
  issues?: readonly Issue[],
  page: { base?: FlowDefinition; reservedIds?: string[] } = {},
  { strict = false } = {},
) {
  const onChange = vi.fn<(definition: FlowDefinition) => void>();
  let show: (definition: FlowDefinition) => void = () => undefined;
  function Harness() {
    const [definition, setDefinition] = useState(initial);
    show = setDefinition;
    return (
      <WorkflowFlow
        issues={issues === undefined ? undefined : { definition: initial, issues }}
        definition={definition}
        mode="edit"
        {...page}
        onChange={(next) => {
          onChange(next);
          setDefinition(next);
        }}
      />
    );
  }
  render(
    strict ? (
      <StrictMode>
        <Harness />
      </StrictMode>
    ) : (
      <Harness />
    ),
  );
  return {
    onChange,
    last: () => onChange.mock.lastCall![0],
    /** Shows another definition, as the page does with the one a save returned. */
    show: (definition: FlowDefinition) => act(() => show(definition)),
  };
}

const steps = () => screen.getAllByRole("listitem").filter((item) => item.dataset.stepId);
const stepIds = (definition: FlowDefinition) => definition.steps.map((step) => step.id);
const node = (name: string | RegExp) => screen.getByRole("button", { name });
const nodeNames = () =>
  screen
    .getAllByRole("button")
    .filter((button) => button.hasAttribute("data-flow-node"))
    .map((button) => button.getAttribute("aria-labelledby")!)
    .map((id) => document.getElementById(id)!.textContent);

type User = ReturnType<typeof userEvent.setup>;

/** Selects step `number`'s node and returns its panel. */
async function openStep(user: User, number: number) {
  const button = node(new RegExp(`^Step ${number}\\. `));
  if (button.getAttribute("aria-expanded") !== "true") await user.click(button);
  return screen.getByRole("region", { name: new RegExp(`^Step ${number}: `) });
}

async function openTrigger(user: User) {
  const button = node(/^Trigger\. /);
  if (button.getAttribute("aria-expanded") !== "true") await user.click(button);
  return screen.getByRole("region", { name: "Trigger" });
}

/** The plus after step `after`, or after the trigger for 0. */
const plus = (after: number) =>
  screen.getByRole("button", {
    name: after === 0 ? "Add a step after the trigger" : `Add a step after step ${after}`,
  });

/** Inserts a step of `type` (as the list names it) after step `after`, or after the trigger for 0. */
async function addStep(user: User, after: number, type: string) {
  await user.click(plus(after));
  await user.click(screen.getByRole("button", { name: type }));
}

async function removeStep(user: User, number: number) {
  const panel = await openStep(user, number);
  await user.click(within(panel).getByRole("button", { name: "Remove step" }));
}

describe("WorkflowFlow in view mode", () => {
  it("is an ordered list of the trigger and every step in run order, with no end past an exit", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const list = screen.getByRole("list", { name: "Workflow steps" });
    expect(list.tagName).toBe("OL");
    const items = [...list.children];
    expect(items.every((item) => item.tagName === "LI")).toBe(true);
    expect(items).toHaveLength(6);
    expect(nodeNames()).toEqual([
      "Trigger. When signup.completed is received",
      "Step 1. Delay. Wait 3 days",
      'Step 2. Condition. If plan equals "pro"',
      "Step 3. Send email. Welcome",
      "Step 4. Unknown step. Unknown step type send_sms",
      "Step 5. Exit. The run exits here",
    ]);
    // Each node is a button inside its own list item, in the same order.
    expect(
      items.slice(0, 6).map((item) => within(item as HTMLElement).getAllByRole("button")),
    ).toEqual(nodeNames().map((name) => [node(name!)]));
    expect(steps().map((item) => item.dataset.stepId)).toEqual(stepIds(DEFINITION));
    // The last step is an exit, so no run completes: the chain has no line saying it does.
    expect(screen.queryByText("The run completes.")).toBeNull();
  });

  it("ends with the run's completion, a line and not a node, when a run gets past the last step", () => {
    render(
      <WorkflowFlow
        definition={{ ...DEFINITION, steps: DEFINITION.steps.slice(0, 1) }}
        mode="view"
      />,
    );
    const items = [...screen.getByRole("list", { name: "Workflow steps" }).children];
    expect(items).toHaveLength(3);
    expect(items[2]).toHaveTextContent("The run completes.");
    expect(within(items[2] as HTMLElement).queryByRole("button")).toBeNull();
  });

  it("reads a node as its step, type and summary, then its sender and ID", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const email = node("Step 3. Send email. Welcome");
    expect(email).toHaveAccessibleDescription("From hello@example.test ID welcome");
    expect(email).toHaveAttribute("aria-expanded", "false");
    // The run-order number in the marker is for the eye; the name already says it.
    const marker = email.querySelector("[aria-hidden='true']")!;
    expect(marker).toHaveTextContent(/^3$/);
    expect(node("Step 1. Delay. Wait 3 days")).toHaveAccessibleDescription("ID wait");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("opens a node's panel, says so on the node, and moves focus to the panel's heading", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const email = node("Step 3. Send email. Welcome");
    expect(screen.queryByRole("region")).toBeNull();
    email.focus();
    await user.keyboard("{Enter}");
    expect(email).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("region", { name: "Step 3: Send email" });
    expect(email).toHaveAttribute("aria-controls", panel.id);
    expect(within(panel).getByRole("heading", { name: "Step 3: Send email" })).toHaveFocus();
    // Space opens one too.
    const delay = node("Step 1. Delay. Wait 3 days");
    delay.focus();
    await user.keyboard(" ");
    expect(
      within(screen.getByRole("region", { name: "Step 1: Delay" })).getByRole("heading"),
    ).toHaveFocus();
  });

  it("has one node selected at a time, and a second press on it closes its panel", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    await user.click(node("Step 3. Send email. Welcome"));
    await user.click(node("Trigger. When signup.completed is received"));
    expect(
      screen.getAllByRole("region").map((region) => region.getAttribute("aria-labelledby")),
    ).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Trigger" })).toBeInTheDocument();
    expect(node("Step 3. Send email. Welcome")).toHaveAttribute("aria-expanded", "false");
    await user.click(node("Trigger. When signup.completed is received"));
    expect(screen.queryByRole("region")).toBeNull();
    expect(node("Trigger. When signup.completed is received")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("closes the panel with Close or Escape and returns focus to its node", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const email = node("Step 3. Send email. Welcome");
    await user.click(email);
    await user.click(screen.getByRole("button", { name: "Close step 3" }));
    expect(screen.queryByRole("region")).toBeNull();
    expect(email).toHaveFocus();

    await user.click(email);
    expect(screen.getByRole("heading", { name: "Step 3: Send email" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region")).toBeNull();
    expect(email).toHaveFocus();

    // Escape on the node itself closes its panel too.
    await user.keyboard("{Enter}");
    email.focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region")).toBeNull();
    expect(email).toHaveFocus();
  });

  it("moves between nodes with the Up and Down arrow keys while a node has focus", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const trigger = node("Trigger. When signup.completed is received");
    trigger.focus();
    await user.keyboard("{ArrowUp}");
    expect(trigger).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(node('Step 2. Condition. If plan equals "pro"')).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(node("Step 1. Delay. Wait 3 days")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(node("Step 5. Exit. The run exits here")).toHaveFocus();
    // Nothing opened on the way.
    expect(screen.queryByRole("region")).toBeNull();
    // Inside a panel the arrow keys are the panel's own.
    await user.keyboard("{Enter}{ArrowUp}");
    expect(screen.getByRole("heading", { name: "Step 5: Exit" })).toHaveFocus();
  });

  it("puts the panel right after its node's button, so it follows it in reading and tab order", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const email = node("Step 3. Send email. Welcome");
    await user.click(email);
    const panel = screen.getByRole("region", { name: "Step 3: Send email" });
    expect(email.nextElementSibling).toBe(panel);
    expect(panel.closest("li")).toBe(email.closest("li"));
    email.focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close step 3" })).toHaveFocus();
  });

  it("shows a send step in full in its panel: sender, subject, the whole body, other fields", async () => {
    const user = userEvent.setup();
    const body = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5";
    render(
      <WorkflowFlow
        definition={{
          ...DEFINITION,
          steps: [{ ...DEFINITION.steps[2], body }],
        }}
        mode="view"
      />,
    );
    // The node has the subject only.
    expect(screen.queryByText(/Line 1/)).toBeNull();
    await user.click(node("Step 1. Send email. Welcome"));
    const panel = screen.getByRole("region", { name: "Step 1: Send email" });
    expect(within(panel).getByText("hello@example.test")).toBeInTheDocument();
    expect(within(panel).getByText("Welcome")).toBeInTheDocument();
    const shown = within(panel).getByText(/Line 1/);
    expect(shown.textContent).toBe(body);
    expect(shown.closest("[data-clamped='true']")).toBeNull();
    expect(within(panel).queryByRole("button", { name: /Show full body/ })).toBeNull();
    const other = within(panel).getByText("Other fields");
    expect(other.closest("details")!.textContent).toContain('"future": "future-field"');
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });

  it("shows the trigger, a delay, a condition and an exit in their panels", async () => {
    const user = userEvent.setup();
    render(
      <WorkflowFlow
        definition={{ ...DEFINITION, trigger: { ...DEFINITION.trigger, filter: { plan: "pro" } } }}
        mode="view"
      />,
    );
    await user.click(node("Trigger. When signup.completed is received"));
    const trigger = screen.getByRole("region", { name: "Trigger" });
    expect(trigger).toHaveTextContent("When signup.completed is received");
    expect(within(trigger).getByText("Other fields").closest("details")!.textContent).toContain(
      '"plan": "pro"',
    );
    await user.click(node("Step 1. Delay. Wait 3 days"));
    expect(screen.getByRole("region", { name: "Step 1: Delay" })).toHaveTextContent("Wait 3 days");
    await user.click(node('Step 2. Condition. If plan equals "pro"'));
    const condition = screen.getByRole("region", { name: "Step 2: Condition" });
    expect(condition).toHaveTextContent('If plan equals "pro"');
    expect(condition).toHaveTextContent("Met: the run continues.");
    expect(condition).toHaveTextContent("Not met: the run exits.");
    await user.click(node("Step 5. Exit. The run exits here"));
    expect(screen.getByRole("region", { name: "Step 5: Exit" })).toHaveTextContent(
      "The run exits here.",
    );
  });

  it("draws a condition as the engine runs it: Met goes on down, Not met is a stub on the node", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const condition = node('Step 2. Condition. If plan equals "pro"');
    expect(within(condition).getByText("Not met: the run exits")).toBeInTheDocument();
    expect(condition).toHaveAccessibleDescription("ID pro-only Not met: the run exits");
    const item = condition.closest("li")!;
    const met = within(item).getByText("Met: the run continues");
    // On the connector under the node, not on the node.
    expect(condition.contains(met)).toBe(false);
    expect(condition.compareDocumentPosition(met) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText(/^Met:/)).toHaveLength(1);
  });

  it("shows a step it does not know as a dashed node, with its raw JSON folded in the panel", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const unknown = node("Step 4. Unknown step. Unknown step type send_sms");
    expect(unknown.closest("li")).toHaveAttribute("data-step-type", "unknown");
    expect(node("Step 3. Send email. Welcome").closest("li")).toHaveAttribute(
      "data-step-type",
      "send_email",
    );
    expect(componentsCss).toMatch(
      /\[data-step-type="unknown"\]\s*>\s*\.flow-node\s*\{[^}]*border-style:\s*dashed/,
    );
    await user.click(unknown);
    const panel = screen.getByRole("region", { name: "Step 4: Unknown step" });
    const raw = within(panel).getByText("Raw step").closest("details")!;
    expect(raw).not.toHaveAttribute("open");
    expect(raw.textContent).toContain(JSON.stringify(UNKNOWN, null, 2));
  });

  it("shows a known type whose fields it cannot read the same way, under its type", async () => {
    const user = userEvent.setup();
    const step = { id: "a", type: "delay", seconds: "60" };
    render(<WorkflowFlow definition={{ ...DEFINITION, steps: [step] }} mode="view" />);
    const unreadable = node("Step 1. Delay. Has fields this dashboard cannot read");
    expect(unreadable.closest("li")).toHaveAttribute("data-step-type", "unknown");
    await user.click(unreadable);
    expect(
      within(screen.getByRole("region", { name: "Step 1: Delay" }))
        .getByText("Raw step")
        .closest("details")!.textContent,
    ).toContain('"seconds": "60"');
  });

  it("summarises the workflow where the panel goes while no node is selected", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const summary = screen.getByRole("group", { name: "Summary of these steps" });
    expect(summary).toHaveTextContent("When signup.completed is received");
    expect(summary).toHaveTextContent("Sends 1 email.");
    expect(summary).toHaveTextContent("Select a step to read it in full.");
    // Before the chain in the DOM, so a narrow screen shows it above the chain.
    const list = screen.getByRole("list", { name: "Workflow steps" });
    expect(summary.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the summary above the chain while a node is selected, so the nodes do not move", async () => {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const summary = screen.getByRole("group", { name: "Summary of these steps" });
    expect(summary.parentElement).not.toHaveAttribute("data-open");
    await user.click(node("Step 1. Delay. Wait 3 days"));
    expect(summary).toBeInTheDocument();
    // The style sheet hides it by this where the panel takes its place beside the chain.
    expect(summary.parentElement).toHaveAttribute("data-open");
    expect(componentsCss).toMatch(
      /\.flow-columns\[data-open\]\s*>\s*\.flow-summary\s*\{[^}]*display:\s*none/,
    );
    await user.keyboard("{Escape}");
    expect(summary.parentElement).not.toHaveAttribute("data-open");
  });

  const EMAIL = DEFINITION.steps[2]!;
  it.each<[FlowDefinition["steps"], string]>([
    [[{ id: "stop", type: "exit" }], "1 step. Sends no email."],
    [[EMAIL, { ...EMAIL, id: "again" }], "2 steps. Sends 2 emails."],
  ])("counts the steps and the emails in the summary", (steps, text) => {
    render(<WorkflowFlow definition={{ ...DEFINITION, steps }} mode="view" />);
    expect(screen.getByRole("group", { name: "Summary of these steps" })).toHaveTextContent(text);
  });

  it("selects nothing when the definition no longer has the selected node", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    await user.click(node("Step 3. Send email. Welcome"));
    rerender(
      <WorkflowFlow definition={{ ...DEFINITION, steps: [DEFINITION.steps[0]!] }} mode="view" />,
    );
    expect(screen.queryByRole("region")).toBeNull();
    // Nothing is open, so the summary is not hidden where the panel would take its place.
    expect(
      screen.getByRole("group", { name: "Summary of these steps" }).parentElement,
    ).not.toHaveAttribute("data-open");
  });

  it("does not scroll the page with an arrow key that moved the focus, and leaves the others alone", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    const trigger = node("Trigger. When signup.completed is received");
    trigger.focus();
    // fireEvent returns false when the event's default was prevented.
    expect(fireEvent.keyDown(trigger, { key: "ArrowDown" })).toBe(false);
    expect(node("Step 1. Delay. Wait 3 days")).toHaveFocus();
    trigger.focus();
    expect(fireEvent.keyDown(trigger, { key: "ArrowUp" })).toBe(true);
  });

  it("says how many steps it cannot read, since they may send email too", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    expect(screen.getByRole("group", { name: "Summary of these steps" })).toHaveTextContent(
      "5 steps, 1 of which this dashboard cannot read. Sends 1 email.",
    );
  });

  it("has no line that explains the tint", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" />);
    expect(screen.queryByText(/text is the workflow author/i)).toBeNull();
    expect(screen.getByRole("list", { name: "Workflow steps" })).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  it("puts each step's aside in the step's item", () => {
    render(
      <WorkflowFlow
        definition={DEFINITION}
        mode="view"
        stepAside={(stepId) => <span>sent by {stepId}</span>}
      />,
    );
    expect(
      within(node("Step 3. Send email. Welcome").closest("li")!).getByText("sent by welcome"),
    ).toBeInTheDocument();
    expect(
      within(node("Step 1. Delay. Wait 3 days").closest("li")!).getByText("sent by wait"),
    ).toBeInTheDocument();
  });
});

describe("WorkflowFlow in view mode, asked to open a step", () => {
  function flow(openStep?: { id: string; key: string }) {
    return <WorkflowFlow definition={DEFINITION} mode="view" openStep={openStep} />;
  }

  it("opens the step a request names, with the focus", () => {
    render(flow({ id: "wait", key: "a" }));
    expect(screen.getByRole("heading", { name: "Step 1: Delay" })).toHaveFocus();
  });

  it("opens another step at a new request while the chain is on screen", () => {
    const { rerender } = render(flow({ id: "wait", key: "a" }));
    rerender(flow({ id: "stop", key: "b" }));
    expect(screen.getByRole("heading", { name: "Step 5: Exit" })).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "Step 1: Delay" })).toBeNull();
  });

  it("opens the step already open afresh at a new request, so it takes the focus again", () => {
    const { rerender } = render(flow({ id: "wait", key: "a" }));
    screen.getByRole("button", { name: "Close step 1" }).focus();
    rerender(flow({ id: "wait", key: "b" }));
    expect(screen.getByRole("heading", { name: "Step 1: Delay" })).toHaveFocus();
  });

  it("does nothing again for the same request, and leaves the chain for a step it lacks", () => {
    const { rerender } = render(flow({ id: "wait", key: "a" }));
    fireEvent.click(screen.getByRole("button", { name: "Close step 1" }));
    rerender(flow({ id: "wait", key: "a" }));
    expect(screen.queryByRole("heading", { name: "Step 1: Delay" })).toBeNull();
    rerender(flow({ id: "stop", key: "b" }));
    rerender(flow({ id: "missing", key: "c" }));
    expect(screen.getByRole("heading", { name: "Step 5: Exit" })).toBeInTheDocument();
  });
});

describe("WorkflowFlow in edit mode", () => {
  it("has no line that explains the tint either", () => {
    editing();
    expect(screen.queryByText(/text is the workflow author/i)).toBeNull();
    expect(screen.getByRole("list", { name: "Workflow steps" })).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  it("is the same chain of nodes as view mode, with no field until a node is selected", () => {
    editing();
    const list = screen.getByRole("list", { name: "Workflow steps" });
    expect(list.tagName).toBe("OL");
    expect(nodeNames()).toEqual([
      "Trigger. When signup.completed is received",
      "Step 1. Delay. Wait 3 days",
      'Step 2. Condition. If plan equals "pro"',
      "Step 3. Send email. Welcome",
      "Step 4. Unknown step. Unknown step type send_sms",
      "Step 5. Exit. The run exits here",
    ]);
    expect(steps().map((item) => item.dataset.stepId)).toEqual(stepIds(DEFINITION));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.getByRole("group", { name: "Summary of these steps" })).toHaveTextContent(
      "Select a step to edit it.",
    );
  });

  it("opens a node's panel on Enter or Space with focus on its heading, and closes it on Escape", async () => {
    const user = userEvent.setup();
    editing();
    const email = node("Step 3. Send email. Welcome");
    email.focus();
    await user.keyboard("{Enter}");
    const panel = screen.getByRole("region", { name: "Step 3: Send email" });
    expect(email).toHaveAttribute("aria-expanded", "true");
    expect(email).toHaveAttribute("aria-controls", panel.id);
    expect(within(panel).getByRole("heading", { name: "Step 3: Send email" })).toHaveFocus();
    // The panel follows its node in the document, so in tab order.
    expect(email.nextElementSibling).toBe(panel);
    // Escape in a field closes the panel and returns focus to the node.
    within(panel).getByRole("textbox", { name: "Subject" }).focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region")).toBeNull();
    expect(email).toHaveFocus();
    await user.keyboard(" ");
    await user.click(screen.getByRole("button", { name: "Close step 3" }));
    expect(screen.queryByRole("region")).toBeNull();
    expect(email).toHaveFocus();
  });

  it("moves between nodes with the arrow keys, past the plus buttons, and not from inside a field", async () => {
    const user = userEvent.setup();
    editing();
    const trigger = node("Trigger. When signup.completed is received");
    trigger.focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(node('Step 2. Condition. If plan equals "pro"')).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(node("Step 1. Delay. Wait 3 days")).toHaveFocus();
    // Tab goes to what follows the node in the document: its plus.
    await user.tab();
    expect(plus(1)).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(plus(1)).toHaveFocus();
    const panel = await openStep(user, 3);
    const subject = within(panel).getByRole("textbox", { name: "Subject" });
    subject.focus();
    await user.keyboard("{ArrowUp}{ArrowDown}");
    expect(subject).toHaveFocus();
  });

  it("edits the trigger event in the trigger's panel", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    const panel = await openTrigger(user);
    const event = within(panel).getByRole("textbox", { name: "Event name" });
    await user.clear(event);
    await user.type(event, "order.paid");
    expect(last().trigger).toEqual({ type: "event", event: "order.paid" });
    expect(last().steps).toBe(DEFINITION.steps);
    // The trigger is fixed first: it cannot move or be removed.
    expect(within(panel).queryByRole("button", { name: /Move|Remove/ })).toBeNull();
    expect(node("Trigger. When order.paid is received")).toHaveAttribute("aria-expanded", "true");
  });

  it("takes a free-text event name and offers no event names of its own", async () => {
    const user = userEvent.setup();
    const initial = {
      ...DEFINITION,
      trigger: { type: "event", event: "custom.event", future: { keep: true } },
    };
    const { last } = editing(initial);
    const panel = within(await openTrigger(user));
    const field = panel.getByRole("textbox", { name: "Event name" });
    expect(field).toHaveValue("custom.event");
    expect(field).toHaveAccessibleDescription(
      "Once the workflow is live, it starts for a customer when your app, or your AI assistant, sends an event with this exact name for that customer through events.track. It does not start again for a customer whose earlier run is still going.",
    );
    // Customer.lite detects no event by itself, so the panel names none: no list to choose from.
    expect(panel.getAllByRole("combobox")).toEqual([
      panel.getByRole("combobox", { name: "Start workflow" }),
    ]);
    expect(panel.getAllByRole("textbox")).toEqual([field]);
    // Names are compared exactly, so a phone keyboard must not capitalize or correct one.
    expect(field).toHaveAttribute("autocapitalize", "off");
    expect(field).toHaveAttribute("autocorrect", "off");
    expect(field).toHaveAttribute("spellcheck", "false");

    await user.clear(field);
    await user.type(field, "custom.updated");
    expect(last().trigger).toEqual({ ...initial.trigger, event: "custom.updated" });
    expect(last().steps).toBe(initial.steps);
  });

  it("edits a send step in its panel, in fields with visible labels", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    const panel = await openStep(user, 3);
    for (const name of ["From", "Subject", "Body"]) {
      const field = within(panel).getByRole("textbox", { name });
      expect(panel.querySelector(`label[for="${field.id}"]`)).toHaveTextContent(name);
    }
    await user.type(within(panel).getByRole("textbox", { name: "Body" }), " there");
    expect(last().steps[2]).toEqual({ ...DEFINITION.steps[2], body: "Hi there" });
    // The node's one line follows the field.
    await user.type(within(panel).getByRole("textbox", { name: "Subject" }), "!");
    expect(node("Step 3. Send email. Welcome!")).toHaveAttribute("aria-expanded", "true");
    expect(within(panel).getByText("Other fields").closest("details")!.textContent).toContain(
      '"future": "future-field"',
    );
  });

  it("edits a delay in its panel", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    const panel = await openStep(user, 1);
    const wait = within(panel).getByRole("spinbutton", { name: "Wait" });
    await user.clear(wait);
    await user.type(wait, "5");
    expect(last().steps[0]).toEqual({ id: "wait", type: "delay", seconds: 432_000 });
    expect(within(panel).getByRole("combobox", { name: "Unit" })).toHaveValue("86400");
  });

  it("edits a condition in its panel", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    const panel = await openStep(user, 2);
    const attribute = within(panel).getByRole("textbox", { name: "Attribute" });
    await user.clear(attribute);
    await user.type(attribute, "tier");
    await user.selectOptions(within(panel).getByRole("combobox", { name: "Check" }), "exists");
    expect(last().steps[1]).toEqual({
      id: "pro-only",
      type: "condition",
      attribute: "tier",
      operator: "exists",
    });
  });

  it("has nothing to edit in an exit step, which can still move and be removed", async () => {
    const user = userEvent.setup();
    editing();
    const panel = await openStep(user, 5);
    expect(panel).toHaveTextContent("The run exits here.");
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(within(panel).getByRole("button", { name: "Move up" })).toBeEnabled();
    expect(within(panel).getByRole("button", { name: "Remove step" })).toBeEnabled();
  });

  it("keeps unknown steps and fields when another step changes", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    const unknown = await openStep(user, 4);
    expect(within(unknown).queryByRole("textbox")).toBeNull();
    const panel = await openStep(user, 3);
    await user.type(within(panel).getByRole("textbox", { name: "Subject" }), "!");
    expect(last().steps[2]).toEqual({ ...DEFINITION.steps[2], subject: "Welcome!" });
    expect(last().steps[3]).toBe(UNKNOWN);
    expect(last().steps[0]).toBe(DEFINITION.steps[0]);
  });

  it("keeps fields of the definition it does not know", async () => {
    const user = userEvent.setup();
    const { last } = editing({ ...DEFINITION, settings: { quiet: true } });
    await removeStep(user, 1);
    expect(last()).toMatchObject({ settings: { quiet: true } });
  });

  it("has a plus after the trigger, between every two steps, and at the end", () => {
    editing();
    const names = screen
      .getAllByRole("button", { name: /^Add a step after / })
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual([
      "Add a step after the trigger",
      "Add a step after step 1",
      "Add a step after step 2",
      "Add a step after step 3",
      "Add a step after step 4",
      "Add a step after step 5",
    ]);
    // Each plus follows its node in the document, so in tab order.
    const trigger = node("Trigger. When signup.completed is received");
    expect(
      trigger.compareDocumentPosition(plus(0)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      plus(0).compareDocumentPosition(node("Step 1. Delay. Wait 3 days")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(plus(0).closest("li")).toBe(trigger.closest("li"));
  });

  it("opens the step types and presets in separate groups", async () => {
    const user = userEvent.setup();
    editing();
    expect(plus(2)).toHaveAttribute("aria-expanded", "false");
    await user.click(plus(2));
    expect(plus(2)).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("group", { name: "Step to add after step 2" });
    expect(plus(2)).toHaveAttribute("aria-controls", list.id);
    expect(plus(2).closest("li")).toBe(list.closest("li"));
    const types = within(within(list).getByRole("group", { name: "Step types" })).getAllByRole(
      "button",
    );
    expect(types.map((type) => type.getAttribute("aria-labelledby"))).not.toContain(null);
    expect(
      types.map(
        (type) => document.getElementById(type.getAttribute("aria-labelledby")!)!.textContent,
      ),
    ).toEqual(["Send email", "Delay", "Condition", "Exit"]);
    for (const type of types) expect(type).toHaveAccessibleDescription(/\.$/);
    const presets = within(list).getByRole("group", { name: "Presets" });
    const choices = within(presets).getAllByRole("button");
    expect(choices).toHaveLength(10);
    for (const choice of choices.slice(5)) expect(choice).toHaveAccessibleDescription(/\.$/);
    // Not a dialog, and one list at a time.
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(plus(4));
    expect(screen.getAllByRole("group", { name: /^Step to add after/ })).toHaveLength(1);
    expect(plus(2)).toHaveAttribute("aria-expanded", "false");
    // A second press closes it.
    await user.click(plus(4));
    expect(screen.queryByRole("group", { name: /^Step to add after/ })).toBeNull();
  });

  it("works the type list from the keyboard: Enter opens it on its first type, Escape returns to the plus", async () => {
    const user = userEvent.setup();
    const { onChange } = editing();
    plus(1).focus();
    await user.keyboard("{Enter}");
    const list = screen.getByRole("group", { name: "Step to add after step 1" });
    expect(within(list).getByRole("button", { name: "Send email" })).toHaveFocus();
    await user.tab();
    expect(within(list).getByRole("button", { name: "Delay" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: /^Step to add after/ })).toBeNull();
    expect(plus(1)).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    // Escape in the list of a selected node's item closes the list only, not the node's panel.
    await openStep(user, 1);
    await user.click(plus(1));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: "Step 1: Delay" })).toBeInTheDocument();
    expect(plus(1)).toHaveFocus();
    // Tab moves through the types and presets before leaving the list.
    await user.keyboard(" ");
    const reopened = screen.getByRole("group", { name: "Step to add after step 1" });
    const choices = within(reopened).getAllByRole("button");
    for (const choice of choices) {
      expect(choice).toHaveFocus();
      await user.tab();
    }
    expect(screen.queryByRole("group", { name: /^Step to add after/ })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    [0, "the trigger", ["delay-1", "wait", "pro-only", "welcome", "sms", "stop"]],
    [1, "step 1", ["wait", "delay-1", "pro-only", "welcome", "sms", "stop"]],
    [3, "step 3", ["wait", "pro-only", "welcome", "delay-1", "sms", "stop"]],
    [5, "step 5, the end", ["wait", "pro-only", "welcome", "sms", "stop", "delay-1"]],
  ])("inserts a step after %i (%s), at that position", async (after, _name, ids) => {
    const user = userEvent.setup();
    const { last } = editing();
    await addStep(user, after, "Delay");
    expect(stepIds(last())).toEqual(ids);
    expect(last().steps[after]).toEqual({ id: "delay-1", type: "delay", seconds: 86_400 });
    // The other steps are the same objects, unknown ones included.
    expect(last().steps.filter((step) => step.id !== "delay-1")).toEqual(DEFINITION.steps);
    expect(last().steps).toContain(UNKNOWN);
    // The new step is selected, and focus is on its first field.
    const panel = screen.getByRole("region", { name: `Step ${after + 1}: Delay` });
    expect(within(panel).getByRole("spinbutton", { name: "Wait" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(`Added step ${after + 1}: Delay.`);
    expect(screen.queryByRole("group", { name: /^Step to add after/ })).toBeNull();
  });

  it("adds a step of a known type at the end, with a new unique ID", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    await addStep(user, 5, "Send email");
    await addStep(user, 6, "Send email");
    const added = last().steps.slice(-2);
    expect(added).toEqual([
      { id: "send-email-1", type: "send_email", from: "", subject: "", body: "" },
      { id: "send-email-2", type: "send_email", from: "", subject: "", body: "" },
    ]);
    expect(last().steps.slice(0, 5)).toEqual(DEFINITION.steps);
    const panel = screen.getByRole("region", { name: "Step 7: Send email" });
    expect(within(panel).getByRole("textbox", { name: "From" })).toHaveValue("");
    expect(within(panel).getByRole("textbox", { name: "From" })).toHaveFocus();
  });

  it.each([
    ["Delay", { type: "delay", seconds: 86_400 }],
    ["Condition", { type: "condition", attribute: "", operator: "exists" }],
    ["Exit", { type: "exit" }],
  ])("starts a new %s step with valid defaults where it can", async (label, fields) => {
    const user = userEvent.setup();
    const { last } = editing();
    await addStep(user, 5, label);
    const added = last().steps.at(-1)!;
    expect(added).toMatchObject(fields);
    expect(added.id).toMatch(ID_FORMAT);
  });

  it.each([
    ["Wait 15 minutes", { type: "delay", seconds: 900 }],
    ["Wait 1 hour", { type: "delay", seconds: 3_600 }],
    ["Wait 1 day", { type: "delay", seconds: 86_400 }],
    ["Wait 3 days", { type: "delay", seconds: 259_200 }],
    ["Wait 7 days", { type: "delay", seconds: 604_800 }],
    ["Trial plan", { type: "condition", attribute: "plan", operator: "equals", value: "trial" }],
    ["Pro plan", { type: "condition", attribute: "plan", operator: "equals", value: "pro" }],
    ["First name present", { type: "condition", attribute: "firstName", operator: "exists" }],
    ["First name missing", { type: "condition", attribute: "firstName", operator: "not_exists" }],
    ["Company present", { type: "condition", attribute: "company", operator: "exists" }],
  ])("adds the %s preset as an editable step with a fresh ID", async (label, fields) => {
    const user = userEvent.setup();
    const { last } = editing(DEFINITION, undefined, { reservedIds: ["delay-1", "condition-1"] });
    const type = fields.type === "delay" ? "Delay" : "Condition";
    await addStep(user, 2, label);
    expect(last().steps[2]).toEqual({ id: `${fields.type}-2`, ...fields });
    expect(last().steps.at(3)).toBe(DEFINITION.steps[2]);
    const panel = screen.getByRole("region", { name: `Step 3: ${type}` });
    const firstField =
      fields.type === "delay"
        ? within(panel).getByRole("spinbutton", { name: "Wait" })
        : within(panel).getByRole("textbox", { name: "Attribute" });
    expect(firstField).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(`Added step 3: ${label}.`);
    expect(screen.queryByRole("group", { name: /^Step to add after/ })).toBeNull();
  });

  it("opens a preset from the keyboard and permits editing its settings", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    plus(0).focus();
    await user.keyboard("{Enter}");
    for (let i = 0; i < 4; i++) await user.tab();
    expect(screen.getByRole("button", { name: "Wait 15 minutes" })).toHaveFocus();
    await user.keyboard("{Enter}");
    const wait = within(screen.getByRole("region", { name: "Step 1: Delay" })).getByRole(
      "spinbutton",
      { name: "Wait" },
    );
    await user.clear(wait);
    await user.type(wait, "30");
    expect(last().steps[0]).toEqual({ id: "delay-1", type: "delay", seconds: 1_800 });
  });

  it("moves focus to the new step's panel heading when the step has no field", async () => {
    const user = userEvent.setup();
    editing();
    await addStep(user, 2, "Exit");
    expect(screen.getByRole("heading", { name: "Step 3: Exit" })).toHaveFocus();
  });

  it("skips an ID that is taken when adding", async () => {
    const user = userEvent.setup();
    const { last } = editing({
      ...DEFINITION,
      steps: [{ id: "exit-1", type: "exit" }],
    });
    await addStep(user, 1, "Exit");
    expect(stepIds(last())).toEqual(["exit-1", "exit-2"]);
  });

  it("removes a step from its panel, including an unknown one, and moves focus to the node in its place", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    await removeStep(user, 4);
    expect(stepIds(last())).toEqual(["wait", "pro-only", "welcome", "stop"]);
    expect(screen.getByRole("status")).toHaveTextContent("Removed step 4, sms. 4 left.");
    expect(screen.queryByRole("region")).toBeNull();
    expect(node("Step 4. Exit. The run exits here")).toHaveFocus();
    // The last step's place is taken by the step before it.
    await removeStep(user, 4);
    expect(node("Step 3. Send email. Welcome")).toHaveFocus();
  });

  it("keeps the only step, and says why", async () => {
    const user = userEvent.setup();
    editing({ ...DEFINITION, steps: [{ id: "stop", type: "exit" }] });
    const panel = await openStep(user, 1);
    const remove = within(panel).getByRole("button", { name: "Remove step" });
    expect(remove).toBeDisabled();
    expect(remove).toHaveAccessibleDescription(/at least one step/i);
    expect(within(panel).getByText(/at least one step/i)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Move up" })).toBeDisabled();
    expect(within(panel).getByRole("button", { name: "Move down" })).toBeDisabled();
  });

  it("moves steps up and down from the panel, keeping the step selected and focus on the button", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    let panel = await openStep(user, 3);
    await user.click(within(panel).getByRole("button", { name: "Move up" }));
    expect(stepIds(last())).toEqual(["wait", "welcome", "pro-only", "sms", "stop"]);
    expect(last().steps[3]).toBe(UNKNOWN);
    panel = screen.getByRole("region", { name: "Step 2: Send email" });
    expect(within(panel).getByRole("button", { name: "Move up" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Step 3, welcome, is now step 2.");

    await user.click(within(panel).getByRole("button", { name: "Move up" }));
    expect(stepIds(last())).toEqual(["welcome", "wait", "pro-only", "sms", "stop"]);
    panel = screen.getByRole("region", { name: "Step 1: Send email" });
    expect(within(panel).getByRole("button", { name: "Move up" })).toBeDisabled();
    // Move up can go no further, so focus is on the other one.
    expect(within(panel).getByRole("button", { name: "Move down" })).toHaveFocus();

    await user.click(within(panel).getByRole("button", { name: "Move down" }));
    expect(stepIds(last())).toEqual(["wait", "welcome", "pro-only", "sms", "stop"]);
    expect(
      within(screen.getByRole("region", { name: "Step 2: Send email" })).getByRole("button", {
        name: "Move down",
      }),
    ).toHaveFocus();
    panel = await openStep(user, 5);
    expect(within(panel).getByRole("button", { name: "Move down" })).toBeDisabled();
  });

  it("stops adding at 50 steps: every plus is disabled, and described by the reason shown", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, type: "exit" }));
    editing({ ...DEFINITION, steps: many });
    // By label, not by role: computing the roles of 100 buttons is slow in jsdom.
    const pluses = [
      ...document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Add a step after']"),
    ];
    expect(pluses).toHaveLength(51);
    expect(pluses.every((button) => button.disabled)).toBe(true);
    const reason = screen.getByText(/at most 50 steps/i);
    expect(reason).toBeVisible();
    expect(pluses.every((button) => button.getAttribute("aria-describedby") === reason.id)).toBe(
      true,
    );
  });

  it("says nothing about a limit below 50 steps", () => {
    const many = Array.from({ length: 49 }, (_, i) => ({ id: `s${i}`, type: "exit" }));
    editing({ ...DEFINITION, steps: many });
    expect(screen.queryByText(/at most 50 steps/i)).toBeNull();
    expect(document.querySelector("button[aria-label^='Add a step after']:disabled")).toBeNull();
  });
});

describe("WorkflowFlow undo of a removal", () => {
  it("offers Undo beside the removal's place, as a button the keyboard reaches next to the focused node", async () => {
    const user = userEvent.setup();
    editing();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await removeStep(user, 3);
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.tagName).toBe("BUTTON");
    expect(undo).toHaveAccessibleDescription("Removed step 3, welcome.");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Removed step 3, welcome. 4 left. Undo puts it back.",
    );
    // In the item before the removed step's place: one Shift+Tab from the node that took it.
    expect(undo.closest("li")).toBe(node('Step 2. Condition. If plan equals "pro"').closest("li"));
    expect(node("Step 3. Unknown step. Unknown step type send_sms")).toHaveFocus();
    await user.tab({ shift: true });
    expect(undo).toHaveFocus();
  });

  it("puts the step back at its position, the same object with its ID, and focuses its node", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    await removeStep(user, 3);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(last().steps).toEqual(DEFINITION.steps);
    expect(last().steps[2]).toBe(DEFINITION.steps[2]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(node("Step 3. Send email. Welcome")).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Step 3, welcome, is back.");
  });

  it("puts back the first and the last step where they were", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    await removeStep(user, 1);
    expect(screen.getByRole("button", { name: "Undo" }).closest("li")).toBe(
      node("Trigger. When signup.completed is received").closest("li"),
    );
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(stepIds(last())).toEqual(stepIds(DEFINITION));
    await removeStep(user, 5);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(stepIds(last())).toEqual(stepIds(DEFINITION));
  });

  it("brings the step's issues back with it", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [{ path: "definition.steps.2.subject", message: "Too small: subject" }]);
    await removeStep(user, 3);
    expect(screen.queryByText("Too small: subject")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(node("Step 3. Send email. Welcome")).toHaveAccessibleDescription(
      /1 issue Too small: subject/,
    );
    const panel = await openStep(user, 3);
    expect(within(panel).getByRole("textbox", { name: "Subject" })).toHaveAccessibleDescription(
      expect.stringContaining("Too small: subject"),
    );
  });

  it.each([
    [
      "an edit",
      async (user: User) => {
        const panel = await openStep(user, 1);
        await user.type(within(panel).getByRole("spinbutton", { name: "Wait" }), "0");
      },
    ],
    [
      "a move",
      async (user: User) => {
        const panel = await openStep(user, 1);
        await user.click(within(panel).getByRole("button", { name: "Move down" }));
      },
    ],
    ["an added step", (user: User) => addStep(user, 0, "Exit")],
  ])("withdraws Undo after %s", async (_what, change) => {
    const user = userEvent.setup();
    editing();
    await removeStep(user, 3);
    await change(user);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("keeps Undo while nodes are only opened and closed", async () => {
    const user = userEvent.setup();
    editing();
    await removeStep(user, 3);
    await openStep(user, 1);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("undoes one removal only: the latest", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    await removeStep(user, 1);
    await removeStep(user, 1);
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(stepIds(last())).toEqual(["pro-only", "welcome", "sms", "stop"]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("withdraws Undo when the page shows another definition, such as the one a save returned", async () => {
    const user = userEvent.setup();
    const view = editing();
    await removeStep(user, 3);
    view.show({ ...view.last() });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("WorkflowFlow flags in edit mode", () => {
  const flagged = () =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>(".flow-node-flag")].map((flag) => [
        flag.closest("li")!.dataset.flowKey,
        flag.textContent,
      ]),
    );

  it("has no flag while nothing differs from the version the edit is based on", () => {
    editing(DEFINITION, undefined, { base: DEFINITION });
    expect(flagged()).toEqual({});
  });

  it("reads Edited on a changed step, in words in the node's description, and clears it on a revert", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, undefined, { base: DEFINITION });
    const panel = await openStep(user, 3);
    const subject = within(panel).getByRole("textbox", { name: "Subject" });
    await user.type(subject, "!");
    expect(flagged()).toEqual({ "id:welcome": "Edited" });
    expect(node("Step 3. Send email. Welcome!")).toHaveAccessibleDescription(
      "From hello@example.test ID welcome Edited",
    );
    await user.type(subject, "{Backspace}");
    expect(flagged()).toEqual({});
    expect(node("Step 3. Send email. Welcome")).toHaveAccessibleDescription(
      "From hello@example.test ID welcome",
    );
  });

  it("reads Edited on a changed trigger", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, undefined, { base: DEFINITION });
    const panel = await openTrigger(user);
    await user.type(within(panel).getByRole("textbox", { name: "Event name" }), "x");
    expect(flagged()).toEqual({ trigger: "Edited" });
    expect(node("Trigger. When signup.completedx is received")).toHaveAccessibleDescription(
      "Edited",
    );
  });

  it("reads New on an added step, even once it is edited", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, undefined, { base: DEFINITION });
    await addStep(user, 1, "Delay");
    expect(flagged()).toEqual({ "id:delay-1": "New" });
    await user.type(screen.getByRole("spinbutton", { name: "Wait" }), "0");
    expect(flagged()).toEqual({ "id:delay-1": "New" });
    expect(node("Step 2. Delay. Wait 10 days")).toHaveAccessibleDescription("ID delay-1 New");
  });

  it("puts no flag on a step that only moved", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, undefined, { base: DEFINITION });
    const panel = await openStep(user, 3);
    await user.click(within(panel).getByRole("button", { name: "Move up" }));
    expect(flagged()).toEqual({});
  });

  it("puts no flag on a step removed and put back", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, undefined, { base: DEFINITION });
    await removeStep(user, 3);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(flagged()).toEqual({});
  });

  it("has no flags where the page names no version to compare with, as for a new workflow", async () => {
    const user = userEvent.setup();
    editing();
    await addStep(user, 1, "Delay");
    expect(flagged()).toEqual({});
  });

  it.each(["Edited", "New", "1 issue", "Undo"])(
    "tints a subject that imitates a flag, so it cannot pass for the dashboard's own: %s",
    async (subject) => {
      const user = userEvent.setup();
      const base = { ...DEFINITION, steps: [{ ...DEFINITION.steps[2], subject: "Welcome" }] };
      editing({ ...base, steps: [{ ...base.steps[0]!, subject }] }, undefined, { base });
      const email = node(`Step 1. Send email. ${subject}`);
      const shown = within(email).getAllByText(subject);
      const [imitation] = shown.filter((element) => element.hasAttribute("data-author-text"));
      expect(imitation).toHaveAttribute("data-author-text", "tinted");
      expect(imitation!.tagName).toBe("BDI");
      // The dashboard's own flag is not author text.
      const flag = email.querySelector(".flow-node-flag")!;
      expect(flag).toHaveTextContent("Edited");
      expect(flag.closest("[data-author-text]")).toBeNull();
      // In the panel the value is in a field, which says what it is.
      await user.click(email);
      expect(screen.getByRole("textbox", { name: "Subject" })).toHaveValue(subject);
    },
  );

  it("never renders markup from a node's title or a field while editing", async () => {
    const user = userEvent.setup();
    const html = `<img src=x onerror="alert(1)"><b>bold</b>`;
    editing({
      trigger: { type: "event", event: html },
      steps: [{ id: "s", type: "send_email", from: "a@example.test", subject: html, body: html }],
    });
    const flow = screen.getByRole("list", { name: "Workflow steps" });
    await user.click(node(/^Step 1\. Send email\./));
    expect(flow.querySelector("img, b")).toBeNull();
    for (const element of within(flow).getAllByText(html)) {
      expect(element.closest("[data-author-text='tinted'], textarea")).not.toBeNull();
    }
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveValue(html);
  });
});

describe("WorkflowFlow with data it cannot read", () => {
  it.each([
    ["Send email", { id: "a", type: "send_email", from: "x@example.test", subject: "s" }],
    [
      "Send email",
      { id: "a", type: "send_email", from: "x@example.test", subject: "s", body: "b", html: 1 },
    ],
    ["Delay", { id: "a", type: "delay", seconds: "60" }],
    ["Condition", { id: "a", type: "condition", attribute: "p", operator: "contains" }],
    ["Condition", { id: "a", type: "condition", attribute: "p", operator: "equals", value: {} }],
    ["Exit", { id: 7, type: "exit" }],
  ])("shows a %s step it cannot read raw, and keeps it as it is", async (label, step) => {
    const user = userEvent.setup();
    const { last } = editing({ ...DEFINITION, steps: [step, ...DEFINITION.steps] });
    const unreadable = node(`Step 1. ${label}. Has fields this dashboard cannot read`);
    expect(unreadable.closest("li")).toHaveAttribute("data-step-type", "unknown");
    const item = await openStep(user, 1);
    expect(
      within(item).getByText(`This ${label} step has fields this dashboard cannot read.`),
    ).toBeInTheDocument();
    expect(within(item).getByText("Raw step").closest("details")!.textContent).toContain(
      JSON.stringify(step, null, 2),
    );
    expect(within(item).queryByRole("textbox")).toBeNull();
    expect(within(item).queryByRole("spinbutton")).toBeNull();

    const email = await openStep(user, 4);
    await user.type(within(email).getByRole("textbox", { name: "Subject" }), "!");
    expect(last().steps[0]).toBe(step);
    await user.click(within(await openStep(user, 1)).getByRole("button", { name: "Move down" }));
    expect(last().steps[1]).toBe(step);
  });

  it("moves an unknown step through the chain and back, and sends it as the same object", async () => {
    const user = userEvent.setup();
    const { last } = editing();
    let panel = await openStep(user, 4);
    await user.click(within(panel).getByRole("button", { name: "Move up" }));
    panel = screen.getByRole("region", { name: "Step 3: Unknown step" });
    await user.click(within(panel).getByRole("button", { name: "Move up" }));
    expect(stepIds(last())).toEqual(["wait", "sms", "pro-only", "welcome", "stop"]);
    expect(last().steps[1]).toBe(UNKNOWN);
    await addStep(user, 1, "Exit");
    expect(last().steps[2]).toBe(UNKNOWN);
    expect(JSON.stringify(last().steps[2])).toBe(JSON.stringify(UNKNOWN));
    // It can be removed too.
    await removeStep(user, 3);
    expect(last().steps).not.toContain(UNKNOWN);
  });

  it("shows a step or trigger that is not an object raw, without failing", () => {
    render(
      <WorkflowFlow
        definition={{ trigger: null as never, steps: [null as never, ["x"] as never] }}
        mode="view"
      />,
    );
    expect(node("Trigger. Unknown trigger type (none)")).toBeInTheDocument();
    expect(node("Step 1. Unknown step. Unknown step type (none)")).toBeInTheDocument();
    expect(node("Step 2. Unknown step. Unknown step type (none)")).toBeInTheDocument();
  });

  it("edits around a step or trigger that is not an object, without failing", async () => {
    const user = userEvent.setup();
    const { last } = editing({ trigger: null as never, steps: [null as never, ["x"] as never] });
    const panel = await openStep(user, 1);
    await user.click(within(panel).getByRole("button", { name: "Move down" }));
    expect(last().steps).toEqual([["x"], null]);
    expect(within(await openTrigger(user)).queryByRole("textbox")).toBeNull();
  });

  it("shows the definition's and the trigger's other fields, and keeps them", async () => {
    const user = userEvent.setup();
    const { last } = editing({
      ...DEFINITION,
      trigger: { ...DEFINITION.trigger, filter: { plan: "pro" } },
      settings: { quiet: true },
    });
    const panel = await openTrigger(user);
    expect(within(panel).getByText("Other fields").closest("details")!.textContent).toContain(
      '"plan": "pro"',
    );
    expect(
      screen.getByText("Other fields of the workflow").closest("details")!.textContent,
    ).toContain('"quiet": true');
    await user.type(within(panel).getByRole("textbox", { name: "Event name" }), "x");
    expect(last()).toMatchObject({
      trigger: { event: "signup.completedx", filter: { plan: "pro" } },
      settings: { quiet: true },
    });
  });

  it("shows the issues of a trigger it cannot read on the trigger", async () => {
    const user = userEvent.setup();
    editing({ ...DEFINITION, trigger: { type: "schedule" } }, [
      { path: "definition.trigger.type", message: "Invalid input: expected event" },
    ]);
    const trigger = node("Trigger. Unknown trigger type schedule");
    expect(trigger).toHaveAccessibleDescription("1 issue Invalid input: expected event");
    const panel = await openTrigger(user);
    expect(within(panel).getByText("Invalid input: expected event")).toBeInTheDocument();
  });

  it("puts no aside box where the aside is empty", () => {
    render(<WorkflowFlow definition={DEFINITION} mode="view" stepAside={() => undefined} />);
    expect(document.querySelector(".flow-aside")).toBeNull();
  });
});

describe("WorkflowFlow issues", () => {
  it("marks each node with its issues in words, and shows the others above the chain", () => {
    editing(DEFINITION, [
      { path: "definition.trigger.event", message: "Too small: event" },
      { path: "definition.steps.2.subject", message: "Too small: subject" },
      { path: "definition.steps.2.body", message: "Too small: body" },
      { path: "definition.steps.1.value", message: "need a value" },
      { path: "definition.steps.3", message: "Invalid input: unknown type" },
      { path: "definition.steps", message: "Too big: at most 50" },
      { path: "name", message: "Too small: name" },
    ]);
    expect(node("Trigger. When signup.completed is received")).toHaveAccessibleDescription(
      "1 issue Too small: event",
    );
    const email = node("Step 3. Send email. Welcome");
    expect(email).toHaveAccessibleDescription(
      "From hello@example.test ID welcome 2 issues Too small: subject Too small: body",
    );
    expect(email.closest("li")).toHaveAttribute("data-issues");
    expect(node('Step 2. Condition. If plan equals "pro"')).toHaveAccessibleDescription(
      /1 issue need a value/,
    );
    expect(node("Step 4. Unknown step. Unknown step type send_sms")).toHaveAccessibleDescription(
      "ID sms 1 issue Invalid input: unknown type",
    );
    const clean = node("Step 1. Delay. Wait 3 days");
    expect(clean).toHaveAccessibleDescription("ID wait");
    expect(clean.closest("li")).not.toHaveAttribute("data-issues");
    // About the whole definition: above the chain, not on a node.
    const above = screen.getByText("Too big: at most 50").closest(".form-error")!;
    const list = screen.getByRole("list", { name: "Workflow steps" });
    expect(above.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.contains(above)).toBe(false);
    // The page shows the rest.
    expect(screen.queryByText("Too small: name")).toBeNull();
  });

  it("marks a node with issues differently from a step it cannot read", () => {
    editing(DEFINITION, [{ path: "definition.steps.2.subject", message: "Too small: subject" }]);
    const withIssue = node("Step 3. Send email. Welcome").closest("li")!;
    const unreadable = node("Step 4. Unknown step. Unknown step type send_sms").closest("li")!;
    expect(withIssue).toHaveAttribute("data-step-type", "send_email");
    expect(unreadable).not.toHaveAttribute("data-issues");
    // Dashed is the unreadable step's alone; issues have a solid edge and their words.
    const rule = /\.flow-chain-item\[data-issues\]\s*>\s*\.flow-node[^{]*\{([^}]*)\}/.exec(
      componentsCss,
    );
    expect(rule).not.toBeNull();
    expect(rule![1]).not.toMatch(/dashed/);
    expect(rule![1]).toMatch(/border[^;]*var\(--danger\)/);
  });

  it("shows each issue next to its field in the node's panel", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [
      { path: "definition.trigger.event", message: "Too small: event" },
      { path: "definition.steps.2.subject", message: "Too small: subject" },
      { path: "definition.steps.1.value", message: "need a value" },
      { path: "definition.steps.3", message: "Invalid input: unknown type" },
    ]);
    expect(
      within(await openTrigger(user)).getByRole("textbox", { name: "Event name" }),
    ).toHaveAccessibleDescription(/^Too small: event\b/);
    const subject = within(await openStep(user, 3)).getByRole("textbox", { name: "Subject" });
    expect(subject).toHaveAccessibleDescription(expect.stringContaining("Too small: subject"));
    expect(subject).toHaveAttribute("aria-invalid", "true");
    expect(
      within(await openStep(user, 2)).getByRole("textbox", { name: "Value" }),
    ).toHaveAccessibleDescription("need a value");
    // About the whole step: on the step, in its panel.
    const unknown = await openStep(user, 4);
    expect(within(unknown).getByText("Invalid input: unknown type")).toBeInTheDocument();
  });

  it("shows an issue about a step's ID on the step", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [{ path: "definition.steps.0.id", message: "step ID is already used" }]);
    expect(node("Step 1. Delay. Wait 3 days")).toHaveAccessibleDescription(
      "ID wait 1 issue step ID is already used",
    );
    const panel = await openStep(user, 1);
    expect(within(panel).getByText("step ID is already used")).toBeInTheDocument();
    expect(within(panel).getByRole("spinbutton", { name: "Wait" })).not.toHaveAttribute(
      "aria-invalid",
    );
  });

  const FIELDS: [number, string, RegExp][] = [
    [0, "seconds", /^Step 1\. Delay/],
    [1, "attribute", /^Step 2\. Condition/],
    [1, "operator", /^Step 2\. Condition/],
    [1, "value", /^Step 2\. Condition/],
    [2, "from", /^Step 3\. Send email/],
    [2, "subject", /^Step 3\. Send email/],
    [2, "body", /^Step 3\. Send email/],
  ];

  it.each(FIELDS)(
    "shows an issue on step %i's %s on that step's node, and once in its panel",
    async (index, field, name) => {
      const user = userEvent.setup();
      editing(DEFINITION, [{ path: `definition.steps.${index}.${field}`, message: "the issue" }]);
      const item = node(name).closest("li")!;
      // With nothing selected: on the node, and in the summary's list.
      expect(within(item).getAllByText("the issue")).toHaveLength(1);
      await user.click(node(name));
      const panel = within(item).getByRole("region");
      expect(within(panel).getAllByText("the issue")).toHaveLength(1);
      expect(
        screen
          .getAllByText("the issue")
          .every((element) => item.contains(element) || element.closest(".flow-summary")),
      ).toBe(true);
    },
  );

  it("lists the issues in the summary while nothing is selected, and each goes to its node", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [
      { path: "definition.trigger.event", message: "Too small: event" },
      { path: "definition.steps.2.subject", message: "Too small: subject" },
      { path: "definition.steps", message: "Too big: at most 50" },
    ]);
    const summary = screen.getByRole("group", { name: "Summary of these steps" });
    expect(summary).toHaveTextContent("The last save found 2 issues in the steps:");
    const jumps = within(summary).getAllByRole("button");
    expect(jumps.map((jump) => jump.textContent)).toEqual([
      "Trigger: Too small: event",
      "Step 3: Too small: subject",
    ]);
    await user.click(jumps[1]!);
    const panel = screen.getByRole("region", { name: "Step 3: Send email" });
    expect(within(panel).getByRole("textbox", { name: "Subject" })).toHaveFocus();
    expect(node("Step 3. Send email. Welcome")).toHaveAttribute("aria-expanded", "true");
    // The summary stays in the document (a narrow flow keeps it above the chain); its entry
    // for a node that is already open still moves focus there.
    await user.click(within(summary).getByRole("button", { name: "Trigger: Too small: event" }));
    expect(
      within(screen.getByRole("region", { name: "Trigger" })).getByRole("heading"),
    ).toHaveFocus();
    await user.click(within(summary).getByRole("button", { name: "Trigger: Too small: event" }));
    expect(
      within(screen.getByRole("region", { name: "Trigger" })).getByRole("heading"),
    ).toHaveFocus();
  });

  it("has no list of issues in the summary without issues", () => {
    editing();
    expect(
      within(screen.getByRole("group", { name: "Summary of these steps" })).queryByRole("button"),
    ).toBeNull();
  });

  it("keeps each issue on its step when steps move after the save", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [{ path: "definition.steps.2.subject", message: "Too small: subject" }]);
    const panel = await openStep(user, 3);
    await user.click(within(panel).getByRole("button", { name: "Move up" }));
    expect(
      within(screen.getByRole("region", { name: "Step 2: Send email" })).getByRole("textbox", {
        name: "Subject",
      }),
    ).toHaveAccessibleDescription(expect.stringContaining("Too small: subject"));
    expect(node("Step 2. Send email. Welcome")).toHaveAccessibleDescription(
      /1 issue Too small: subject/,
    );
    expect(node('Step 3. Condition. If plan equals "pro"')).toHaveAccessibleDescription(
      "ID pro-only Not met: the run exits",
    );
  });

  it("keeps each issue on its step when a step is inserted before it", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [{ path: "definition.steps.2.subject", message: "Too small: subject" }]);
    await addStep(user, 0, "Exit");
    expect(node("Step 4. Send email. Welcome")).toHaveAccessibleDescription(
      /1 issue Too small: subject/,
    );
    expect(node('Step 3. Condition. If plan equals "pro"')).not.toHaveAccessibleDescription(
      /issue/,
    );
  });

  it("drops the issues of a removed step", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, [{ path: "definition.steps.2.subject", message: "Too small: subject" }]);
    await removeStep(user, 3);
    expect(screen.queryByText("Too small: subject")).toBeNull();
  });

  it("shows an issue about a position the definition does not have above the flow", () => {
    editing(DEFINITION, [{ path: "definition.steps.9.body", message: "Too small: body" }]);
    expect(screen.getByText("Too small: body").closest(".form-error")).not.toBeNull();
  });
});

describe("WorkflowFlow step IDs", () => {
  const EXITS = {
    ...DEFINITION,
    steps: [
      { id: "exit-1", type: "exit" },
      { id: "exit-2", type: "exit" },
    ],
  };

  it("gives a new step none of the IDs of steps removed in this edit", async () => {
    const user = userEvent.setup();
    const { last } = editing(EXITS);
    await removeStep(user, 2);
    await addStep(user, 1, "Exit");
    expect(stepIds(last())).toEqual(["exit-1", "exit-3"]);
  });

  it("gives a step inserted where one was removed a new ID, not the removed one's", async () => {
    const user = userEvent.setup();
    const { last } = editing(EXITS);
    await removeStep(user, 1);
    await addStep(user, 0, "Exit");
    expect(stepIds(last())).toEqual(["exit-3", "exit-2"]);
  });

  it("gives a step inserted before one with the same base an ID that neither has", async () => {
    const user = userEvent.setup();
    const { last } = editing(EXITS);
    await addStep(user, 0, "Exit");
    await addStep(user, 2, "Exit");
    expect(stepIds(last())).toEqual(["exit-3", "exit-1", "exit-4", "exit-2"]);
    expect(new Set(stepIds(last())).size).toBe(4);
  });

  it("keeps a removed step's ID for that step after an Undo: a new step still does not take it", async () => {
    const user = userEvent.setup();
    const { last } = editing(EXITS);
    await removeStep(user, 2);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(stepIds(last())).toEqual(["exit-1", "exit-2"]);
    await addStep(user, 1, "Exit");
    expect(stepIds(last())).toEqual(["exit-1", "exit-3", "exit-2"]);
    // Removed again after the Undo, its ID is still not reused.
    await removeStep(user, 3);
    await addStep(user, 2, "Exit");
    expect(stepIds(last())).toEqual(["exit-1", "exit-3", "exit-4"]);
  });

  it("gives a step inserted, removed and inserted again a new ID each time", async () => {
    const user = userEvent.setup();
    const { last } = editing(EXITS);
    await addStep(user, 1, "Exit");
    await removeStep(user, 2);
    await addStep(user, 1, "Exit");
    expect(stepIds(last())).toEqual(["exit-1", "exit-4", "exit-2"]);
  });

  it("skips the IDs the page reserves, wherever the step is inserted", async () => {
    const user = userEvent.setup();
    const { last } = editing(EXITS, undefined, { reservedIds: ["exit-3", "delay-1"] });
    await addStep(user, 0, "Exit");
    await addStep(user, 2, "Delay");
    expect(stepIds(last())).toEqual(["exit-4", "exit-1", "delay-2", "exit-2"]);
  });

  it("skips an ID held by an unknown step", async () => {
    const user = userEvent.setup();
    const { last } = editing({
      ...DEFINITION,
      steps: [{ id: "delay-1", type: "later" }],
    });
    await addStep(user, 0, "Delay");
    expect(stepIds(last())).toEqual(["delay-2", "delay-1"]);
  });

  it("keeps steps with the same ID apart", async () => {
    const user = userEvent.setup();
    const twin = { id: "same", type: "exit" };
    const { last } = editing({ ...DEFINITION, steps: [twin, { ...twin }] });
    const panel = await openStep(user, 1);
    await user.click(within(panel).getByRole("button", { name: "Move down" }));
    expect(last().steps[1]).toBe(twin);
    // The moved twin is still the one selected.
    expect(screen.getByRole("region", { name: "Step 2: Exit" })).toBeInTheDocument();
    expect(screen.getAllByRole("region")).toHaveLength(1);
  });
});

describe("Author text", () => {
  it("is isolated, so it cannot reorder the dashboard's words around it", () => {
    render(
      <WorkflowFlow
        definition={{ ...DEFINITION, trigger: { type: "event", event: "‮signup" } }}
        mode="view"
      />,
    );
    const authorText = document.querySelector("[data-author-text]")!;
    expect(authorText.tagName).toBe("BDI");
  });

  it("isolates step IDs and shows what would not show in them and in raw JSON", async () => {
    render(
      <WorkflowFlow
        definition={{
          ...DEFINITION,
          steps: [
            { id: "a\u202Eb", type: "exit" },
            { id: "x", type: "sms", note: "n\u200Bo" },
          ],
        }}
        mode="view"
      />,
    );
    const id = screen.getByText("a⟨U+202E⟩b");
    expect(id.closest("bdi")).not.toBeNull();
    await userEvent.setup().click(node(/^Step 2\. Unknown step\./));
    expect(screen.getByText("Raw step").closest("details")!.textContent).toContain("n\\u200bo");
  });

  it("keeps issues on a step without a unique ID with that step when it moves", async () => {
    const user = userEvent.setup();
    const twin = { id: "same", type: "sms" };
    const other = { ...twin };
    editing({ ...DEFINITION, steps: [twin, other, { id: "stop", type: "exit" }] }, [
      { path: "definition.steps.0", message: "about the first twin" },
    ]);
    const panel = await openStep(user, 1);
    await user.click(within(panel).getByRole("button", { name: "Move down" }));
    const moved = screen.getByRole("region", { name: "Step 2: Unknown step" });
    expect(within(moved).getByText("about the first twin")).toBeInTheDocument();
    expect(node(/^Step 2\. Unknown step\./)).toHaveAccessibleDescription(
      "ID same 1 issue about the first twin",
    );
    expect(node(/^Step 1\. Unknown step\./)).toHaveAccessibleDescription("ID same");
  });

  it.each(["Live", "1 issue", "Changed in v5", "The run exits here"])(
    "tints a subject that imitates the dashboard's words on its node and in its panel: %s",
    async (subject) => {
      const user = userEvent.setup();
      render(
        <WorkflowFlow
          definition={{ ...DEFINITION, steps: [{ ...DEFINITION.steps[2], subject }] }}
          mode="view"
        />,
      );
      const email = node(`Step 1. Send email. ${subject}`);
      expect(within(email).getByText(subject)).toHaveAttribute("data-author-text", "tinted");
      await user.click(email);
      const panel = screen.getByRole("region", { name: "Step 1: Send email" });
      expect(within(panel).getByText(subject)).toHaveAttribute("data-author-text", "tinted");
    },
  );

  it("never renders markup in a node or a panel, and isolates text that would reorder them", async () => {
    const user = userEvent.setup();
    const html = `<img src=x onerror="alert(1)"><b>bold</b>`;
    const rtl = "\u202Edetpecca";
    render(
      <WorkflowFlow
        definition={{
          trigger: { type: "event", event: html },
          steps: [
            {
              id: "s",
              type: "send_email",
              from: `a\u200B@example.test`,
              subject: html,
              body: html,
            },
            { id: "c", type: "condition", attribute: rtl, operator: "equals", value: html },
          ],
        }}
        mode="view"
      />,
    );
    const flow = screen.getByRole("list", { name: "Workflow steps" });
    await user.click(node(/^Step 1\. Send email\./));
    expect(flow.querySelector("img, b")).toBeNull();
    // On the node and in the panel: the subject twice, the body once, the event once.
    expect(within(flow).getAllByText(html)).toHaveLength(4);
    for (const element of within(flow).getAllByText(html)) {
      expect(element.closest("[data-author-text='tinted']")).not.toBeNull();
    }
    // The sender is a machine value: what would not show is shown, on the node and in the panel.
    expect(within(flow).getAllByText("a⟨U+200B⟩@example.test")).toHaveLength(2);
    const attribute = within(flow).getByText("⟨U+202E⟩detpecca");
    expect(attribute.tagName).toBe("BDI");
    expect(attribute).toHaveAttribute("data-author-text", "tinted");
  });

  it("shows characters in machine values that would not show", () => {
    render(
      <WorkflowFlow
        definition={{ ...DEFINITION, trigger: { type: "event", event: "signup​ " } }}
        mode="view"
      />,
    );
    expect(
      within(screen.getByRole("list", { name: "Workflow steps" })).getByText(
        "signup⟨U+200B⟩⟨U+0020⟩",
      ),
    ).toBeInTheDocument();
  });
});

describe("stepChanges", () => {
  const a = { id: "a", type: "exit" };
  const b = { id: "b", type: "delay", seconds: 60 };

  it("compares steps by ID, field for field, whatever their position", () => {
    expect(stepChanges([a, b], [b, a])).toEqual([null, null]);
    expect(stepChanges([a, b], [{ ...b, seconds: 61 }, { id: "c", type: "exit" }, a])).toEqual([
      "edited",
      "new",
      null,
    ]);
    // Equal content is no change, even as another object.
    expect(stepChanges([a, b], [{ ...a }, { ...b }])).toEqual([null, null]);
  });

  it("matches steps that share an ID, or have none, by their content", () => {
    const twin = { id: "a", type: "delay", seconds: 5 };
    expect(stepChanges([a, twin], [twin, a])).toEqual([null, null]);
    expect(stepChanges([a, twin], [{ ...twin, seconds: 6 }, a])).toEqual(["edited", null]);
    const noId = { type: "sms" };
    expect(stepChanges([noId], [noId, { type: "other" }])).toEqual([null, "edited"]);
    expect(stepChanges([a], [noId])).toEqual(["new"]);
  });
});

describe("issuesByNode", () => {
  const issue = (path: string) => ({ path, message: "Bad" });

  const two = [
    { id: "a", type: "exit" },
    { id: "b", type: "exit" },
  ];
  const sent = (issues: Issue[]) => ({
    definition: { trigger: DEFINITION.trigger, steps: two },
    issues,
  });

  it("puts each issue in exactly one place: the trigger, its step, or above the chain", () => {
    const placed = issuesByNode(
      sent([
        issue("definition.trigger.event"),
        issue("definition.trigger"),
        issue("definition.triggers"),
        issue("definition.steps.1.subject"),
        issue("definition.steps.1"),
        issue("definition.steps.10"),
        issue("definition.steps.2"),
        issue("definition.steps"),
        issue("definition"),
        issue("name"),
      ]),
      two,
    );
    expect(placed.trigger.map((i) => i.path)).toEqual(["event", ""]);
    expect(placed.steps.map((list) => list.map((i) => i.path))).toEqual([[], ["subject", ""]]);
    expect(placed.rest.map((i) => i.path)).toEqual([
      "definition.triggers",
      "definition.steps.10",
      "definition.steps.2",
      "definition.steps",
      "definition",
    ]);
  });
});

describe("WorkflowFlow edit mode at its edges", () => {
  it("keeps the panel and the type list open on an Escape that ends a composition", async () => {
    const user = userEvent.setup();
    editing();
    const panel = await openStep(user, 3);
    const subject = within(panel).getByRole("textbox", { name: "Subject" });
    fireEvent.keyDown(subject, { key: "Escape", isComposing: true });
    expect(screen.getByRole("region", { name: "Step 3: Send email" })).toBeInTheDocument();
    await user.click(plus(3));
    const list = screen.getByRole("group", { name: "Step to add after step 3" });
    fireEvent.keyDown(within(list).getByRole("button", { name: "Delay" }), {
      key: "Escape",
      isComposing: true,
    });
    expect(screen.getByRole("group", { name: "Step to add after step 3" })).toBeInTheDocument();
  });

  it("closes a type list left open when a step moves, is removed or is put back", async () => {
    const user = userEvent.setup();
    editing();
    const panel = await openStep(user, 3);
    const typeList = () => screen.queryByRole("group", { name: /^Step to add/ });
    // A click that moves no focus, as in Safari, leaves the list open until the change.
    await user.click(plus(0));
    fireEvent.click(within(panel).getByRole("button", { name: "Move up" }));
    expect(typeList()).toBeNull();
    await user.click(plus(0));
    fireEvent.click(
      within(screen.getByRole("region", { name: "Step 2: Send email" })).getByRole("button", {
        name: "Remove step",
      }),
    );
    expect(typeList()).toBeNull();
    await user.click(plus(0));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(typeList()).toBeNull();
  });

  it("closes an open panel on Undo, and focuses the node that is back", async () => {
    const user = userEvent.setup();
    editing();
    await removeStep(user, 3);
    await openStep(user, 1);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("region")).toBeNull();
    expect(node("Step 3. Send email. Welcome")).toHaveFocus();
  });

  it("names a step without an ID by its position when it is removed and put back", async () => {
    const user = userEvent.setup();
    editing({
      trigger: DEFINITION.trigger,
      steps: [{ type: "send_sms" }, { id: "stop", type: "exit" }],
    });
    await removeStep(user, 1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Removed step 1. 1 left. Undo puts it back.",
    );
    expect(screen.getByRole("button", { name: "Undo" })).toHaveAccessibleDescription(
      "Removed step 1.",
    );
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("status")).toHaveTextContent("Step 1 is back.");
  });

  it("shows a removed step's ID as an ID in the Undo line", async () => {
    const user = userEvent.setup();
    editing();
    await removeStep(user, 3);
    const line = screen.getByRole("button", { name: "Undo" }).parentElement!;
    expect(within(line).getByText("welcome")).toHaveAttribute("data-author-id");
  });

  it("moves focus to a new step's first field under StrictMode too", async () => {
    const user = userEvent.setup();
    editing(DEFINITION, undefined, {}, { strict: true });
    await addStep(user, 0, "Delay");
    expect(screen.getByRole("spinbutton", { name: "Wait" })).toHaveFocus();
  });

  it("keeps a list open when focus goes nowhere, as a click in Safari does", async () => {
    const user = userEvent.setup();
    editing();
    await user.click(plus(1));
    const list = screen.getByRole("group", { name: "Step to add after step 1" });
    fireEvent.blur(within(list).getByRole("button", { name: "Send email" }), {
      relatedTarget: null,
    });
    expect(screen.getByRole("group", { name: "Step to add after step 1" })).toBeInTheDocument();
    fireEvent.blur(within(list).getByRole("button", { name: "Send email" }), {
      relatedTarget: node(/^Step 1\. /),
    });
    expect(screen.queryByRole("group", { name: "Step to add after step 1" })).toBeNull();
  });
});

describe("issuesByNode after edits", () => {
  const a = { id: "a", type: "exit" };
  const b = { id: "b", type: "exit" };
  const save = (path: string) => ({
    definition: { trigger: DEFINITION.trigger, steps: [a, b] },
    issues: [{ path, message: "Bad" }],
  });
  const onSteps = (placed: ReturnType<typeof issuesByNode>) =>
    placed.steps.map((list) => list.map((i) => i.path));

  it("keeps an issue about a position the sent definition did not have above the chain, after a step is added", () => {
    const placed = issuesByNode(save("definition.steps.2"), [a, b, { id: "c", type: "exit" }]);
    expect(onSteps(placed)).toEqual([[], [], []]);
    expect(placed.rest.map((i) => i.path)).toEqual(["definition.steps.2"]);
  });

  it("follows a step that moved, and drops the issue of a removed one", () => {
    expect(onSteps(issuesByNode(save("definition.steps.0.type"), [b, a]))).toEqual([[], ["type"]]);
    expect(onSteps(issuesByNode(save("definition.steps.0.type"), [b]))).toEqual([[]]);
  });
});

describe("WorkflowFlow Escape on a connector", () => {
  it("leaves the open panel open on an Escape at its item's plus or Undo", async () => {
    const user = userEvent.setup();
    editing();
    await removeStep(user, 3);
    await openStep(user, 2);
    plus(2).focus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: /^Step 2: / })).toBeInTheDocument();
    screen.getByRole("button", { name: "Undo" }).focus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: /^Step 2: / })).toBeInTheDocument();
  });
});

describe("WorkflowFlow in view mode, against the live version", () => {
  type RawTrigger = FlowDefinition["trigger"];
  /** DEFINITION as live v4; the version on screen is v5. */
  const LIVE = { version: 4, definition: DEFINITION };
  const welcome = DEFINITION.steps[2] as {
    id: string;
    type: string;
    from: string;
    subject: string;
    body: string;
    future: string;
  };

  function showV5(
    definition: FlowDefinition,
    live: { version: number; definition: FlowDefinition } = LIVE,
  ) {
    render(<WorkflowFlow definition={definition} mode="view" compare={{ version: 5, live }} />);
  }

  /** The names of the nodes that read "Changed in v5". */
  const changedNodes = () =>
    screen
      .queryAllByRole("button", { description: /Changed in v5/ })
      .map((node) => document.getElementById(node.getAttribute("aria-labelledby")!)!.textContent);

  it("reads Changed in v5 on each step that differs from live v4, and New in v5 on one it lacks", () => {
    showV5({
      ...DEFINITION,
      steps: [
        DEFINITION.steps[1]!,
        DEFINITION.steps[0]!,
        { ...welcome, subject: "Welcome!" },
        UNKNOWN,
        { id: "bye", type: "exit" },
      ],
    });
    // A step that only moved is not changed; the number says where it is.
    expect(changedNodes()).toEqual(["Step 3. Send email. Welcome!"]);
    expect(node("Step 5. Exit. The run exits here")).toHaveAccessibleDescription(/New in v5/);
    expect(node("Step 3. Send email. Welcome!")).toHaveAccessibleDescription(/Changed in v5/);
  });

  it("names the steps of live v4 that the version on screen removed, beside the chain", () => {
    showV5({ ...DEFINITION, steps: [DEFINITION.steps[0]!, DEFINITION.steps[4]!] });
    const removed = screen.getByRole("list", { name: "Removed from live v4" });
    expect(
      within(removed)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      'Condition. If plan equals "pro"',
      "Send email. Welcome",
      "Unknown step. Unknown step type send_sms",
    ]);
  });

  it("names a removed step that shares its ID, or its lack of one, with a kept one", () => {
    const twin = { ...welcome, subject: "Twin" };
    const { id: _id, ...noId } = DEFINITION.steps[0]!;
    const live = {
      ...LIVE,
      definition: { ...DEFINITION, steps: [welcome, twin, noId, { ...noId, seconds: 60 }] },
    };
    showV5({ ...DEFINITION, steps: [welcome, noId] }, live);
    const removed = screen.getByRole("list", { name: "Removed from live v4" });
    expect(
      within(removed)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Send email. Twin", "Delay. Has fields this dashboard cannot read"]);
  });

  it("names no removed step when none was removed", () => {
    showV5({ ...DEFINITION, steps: [...DEFINITION.steps].reverse() });
    expect(screen.queryByRole("list", { name: /Removed from/ })).toBeNull();
  });

  it("reads Changed in v5 on the trigger when its event differs", () => {
    showV5({ ...DEFINITION, trigger: { type: "event", event: "signup.started" } });
    expect(changedNodes()).toEqual(["Trigger. When signup.started is received"]);
  });

  it("marks nothing without a version to compare with", () => {
    render(
      <WorkflowFlow
        definition={{ ...DEFINITION, steps: [{ id: "bye", type: "exit" }] }}
        mode="view"
      />,
    );
    expect(changedNodes()).toEqual([]);
    expect(screen.queryByText(/In live v/)).toBeNull();
  });

  it("shows the live value under each changed field of a send step, and nothing under the others", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ ...welcome, subject: "Welcome!" }] });
    const panel = await openStep(user, 1);
    const subject = within(panel).getByText("Subject").closest("div")!;
    expect(subject).toHaveTextContent("Welcome!In live v4: Welcome");
    expect(within(subject).getByText("Welcome")).toHaveAttribute("data-author-text", "tinted");
    expect(within(panel).getAllByText(/In live v4:/)).toHaveLength(1);
  });

  it("shows a changed body's live value as a block, not inside a paragraph", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ ...welcome, body: "Hi.\n\nNew." }] });
    const panel = await openStep(user, 1);
    const live = within(panel).getByText("Hi");
    expect(live.closest(".flow-in-live")).toHaveTextContent("In live v4: Hi");
    expect(live.closest("p")).toBeNull();
  });

  it("shows the live wait under a changed delay, and the live check under a changed condition", async () => {
    const user = userEvent.setup();
    showV5({
      ...DEFINITION,
      steps: [
        { ...DEFINITION.steps[0], seconds: 3_600 },
        { ...DEFINITION.steps[1], value: "free" },
      ],
    });
    expect(
      within(await openStep(user, 1)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent("In live v4: Wait 3 days");
    expect(
      within(await openStep(user, 2)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent('In live v4: If plan equals "pro"');
  });

  it("shows only the live trigger's other fields when only those changed", async () => {
    const user = userEvent.setup();
    const live = {
      ...LIVE,
      definition: { ...DEFINITION, trigger: { ...DEFINITION.trigger, x: 1 } },
    };
    showV5({ ...DEFINITION, trigger: { ...DEFINITION.trigger, x: 2 } }, live);
    const panel = await openTrigger(user);
    expect(within(panel).queryByText(/In live v4:/)).toBeNull();
    expect(within(panel).getByText("Other fields in live v4")).toBeInTheDocument();
  });

  it("shows the live check when only a condition's operator changed", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ ...DEFINITION.steps[1]!, operator: "not_equals" }] });
    expect(
      within(await openStep(user, 1)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent('In live v4: If plan equals "pro"');
  });

  it("shows a readable live step by its line, not raw, under one it cannot read", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ ...welcome, subject: 7 }] });
    const panel = await openStep(user, 1);
    expect(within(panel).getByText(/In live v4:/).parentElement).toHaveTextContent(
      "In live v4: Send email. Welcome",
    );
    expect(within(panel).queryByText("Raw step in live v4")).toBeNull();
  });

  it("compares a trigger that is not an object with one that has no type, without failing", async () => {
    const user = userEvent.setup();
    const live = { ...LIVE, definition: { ...DEFINITION, trigger: null as unknown as RawTrigger } };
    showV5({ ...DEFINITION, trigger: { event: "x" } as unknown as RawTrigger }, live);
    const panel = await openTrigger(user);
    expect(within(panel).getByText("Raw trigger in live v4")).toBeInTheDocument();
  });

  it("names a condition's ignored live value, so its live line differs from the one on screen", async () => {
    const user = userEvent.setup();
    const exists = { id: "has-plan", type: "condition", attribute: "plan", operator: "exists" };
    const live = { ...LIVE, definition: { ...DEFINITION, steps: [{ ...exists, value: "pro" }] } };
    showV5({ ...DEFINITION, steps: [exists] }, live);
    expect(
      within(await openStep(user, 1)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent(
      'In live v4: If plan has a value, with the value "pro", which it does not take',
    );
  });

  it("shows the live HTML part under a changed one, or says live had none, as source", async () => {
    const user = userEvent.setup();
    const { future: _future, ...plain } = welcome;
    const withHtml = { ...plain, html: "<p>New</p>" };
    showV5(
      { ...DEFINITION, steps: [withHtml] },
      { ...LIVE, definition: { ...DEFINITION, steps: [{ ...plain, html: "<p>Old</p>" }] } },
    );
    let panel = await openStep(user, 1);
    expect(within(panel).getByText("<p>Old</p>").closest(".flow-in-live")).toHaveTextContent(
      "In live v4: <p>Old</p>",
    );
    cleanup();
    showV5(
      { ...DEFINITION, steps: [withHtml] },
      { ...LIVE, definition: { ...DEFINITION, steps: [plain] } },
    );
    panel = await openStep(user, 1);
    expect(within(panel).getByText("HTML body").parentElement).toHaveTextContent(
      "In live v4: No HTML part",
    );
    cleanup();
    showV5(
      { ...DEFINITION, steps: [plain] },
      { ...LIVE, definition: { ...DEFINITION, steps: [withHtml] } },
    );
    panel = await openStep(user, 1);
    expect(within(panel).getByText("HTML body").parentElement).toHaveTextContent(
      "No HTML partIn live v4: <p>New</p>",
    );
  });

  it("shows a long live body in full in the panel, and cuts a long live HTML part, as source", async () => {
    const user = userEvent.setup();
    const { future: _future, ...plain } = welcome;
    const lines = (word: string) =>
      Array.from({ length: 8 }, (_, line) => `<p>${word} ${line}</p>`).join("\n");
    showV5(
      { ...DEFINITION, steps: [{ ...plain, html: "<p>New</p>" }] },
      {
        ...LIVE,
        definition: {
          ...DEFINITION,
          steps: [{ ...plain, body: lines("Body"), html: lines("Html") }],
        },
      },
    );
    const panel = await openStep(user, 1);
    // A node's panel shows the body in full, the live one too.
    expect(within(panel).queryByRole("button", { name: "Show full live body" })).toBeNull();
    const toggle = within(panel).getByRole("button", { name: "Show full live HTML" });
    const html = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(html).toHaveTextContent("<p>Html 0</p>");
    expect(html.closest("[dir='ltr']")).not.toBeNull();
    expect(html).toHaveAttribute("data-clamped", "true");
    await user.click(toggle);
    expect(html).toHaveAttribute("data-clamped", "false");
    expect(panel.querySelector(".flow-in-live p")).toBeNull();
  });

  it("says a live value was empty", async () => {
    const user = userEvent.setup();
    const live = { ...LIVE, definition: { ...DEFINITION, steps: [{ ...welcome, subject: "" }] } };
    showV5({ ...DEFINITION, steps: [welcome] }, live);
    expect(
      within(await openStep(user, 1)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent("In live v4: Empty");
  });

  it("shows the live trigger's other fields when only the version on screen has some, or only live", async () => {
    const user = userEvent.setup();
    const extra = { ...DEFINITION, trigger: { ...DEFINITION.trigger, x: 1 } };
    showV5(extra);
    expect(await openTrigger(user)).toHaveTextContent("In live v4: no other fields.");
    cleanup();
    showV5(DEFINITION, { ...LIVE, definition: extra });
    expect(
      within(await openTrigger(user)).getByText("Other fields in live v4"),
    ).toBeInTheDocument();
  });

  it("shows the live trigger under a changed one", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, trigger: { type: "event", event: "signup.started" } });
    const panel = await openTrigger(user);
    expect(within(panel).getByText(/In live v4:/).parentElement).toHaveTextContent(
      "In live v4: When signup.completed is received",
    );
  });

  it("names a live step by its type as its node does, even with fields it cannot read", async () => {
    const user = userEvent.setup();
    const live = { ...LIVE, definition: { ...DEFINITION, steps: [{ ...welcome, subject: 7 }] } };
    showV5({ ...DEFINITION, steps: [{ id: welcome.id, type: "exit" }] }, live);
    expect(
      within(await openStep(user, 1)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent("In live v4: Send email. Has fields this dashboard cannot read");
  });

  it("shows a changed trigger it cannot read raw as it is live", async () => {
    const user = userEvent.setup();
    const sms = { type: "sms", number: "+1" };
    const live = { ...LIVE, definition: { ...DEFINITION, trigger: sms } };
    showV5({ ...DEFINITION, trigger: { ...sms, number: "+2" } }, live);
    const panel = await openTrigger(user);
    expect(within(panel).getByText("Raw trigger in live v4")).toBeInTheDocument();
  });

  it("shows the live sender under a changed one", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ ...welcome, from: "team@example.test" }] });
    const panel = await openStep(user, 1);
    expect(within(panel).getByText(/In live v4:/).parentElement).toHaveTextContent(
      `In live v4: ${welcome.from}`,
    );
  });

  it("says live v4 had no other fields when only the version on screen has some", async () => {
    const user = userEvent.setup();
    const { future: _future, ...plain } = welcome;
    showV5(
      { ...DEFINITION, steps: [welcome] },
      { ...LIVE, definition: { ...DEFINITION, steps: [plain] } },
    );
    expect(await openStep(user, 1)).toHaveTextContent("In live v4: no other fields.");
  });

  it("says nothing of other fields when the live step is another type or unreadable", async () => {
    const user = userEvent.setup();
    const live = {
      ...LIVE,
      definition: { ...DEFINITION, steps: [{ ...UNKNOWN, id: welcome.id }] },
    };
    showV5({ ...DEFINITION, steps: [welcome] }, live);
    const panel = await openStep(user, 1);
    expect(within(panel).getByText(`Raw step in live v4`)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent("no other fields");
  });

  it("shows an unreadable live trigger raw under a readable one", async () => {
    const user = userEvent.setup();
    const live = { ...LIVE, definition: { ...DEFINITION, trigger: { type: "sms", number: "+1" } } };
    showV5(DEFINITION, live);
    const panel = await openTrigger(user);
    expect(within(panel).getByText("Raw trigger in live v4")).toBeInTheDocument();
  });

  it("says a step live v4 does not have is not in it", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ id: "bye", type: "exit" }] });
    expect(await openStep(user, 1)).toHaveTextContent("Not in live v4.");
  });

  it("shows the live step by its type when the type or its readable fields changed", async () => {
    const user = userEvent.setup();
    showV5({
      ...DEFINITION,
      steps: [
        { id: "wait", type: "exit" },
        { ...UNKNOWN, to: "+2" },
      ],
    });
    expect(
      within(await openStep(user, 1)).getByText(/In live v4:/).parentElement,
    ).toHaveTextContent("In live v4: Delay. Wait 3 days");
    const unknown = await openStep(user, 2);
    expect(within(unknown).getByText(/In live v4:/).parentElement).toHaveTextContent(
      "In live v4: Unknown step. Unknown step type send_sms",
    );
    expect(within(unknown).getByText("Raw step in live v4")).toBeInTheDocument();
  });

  it("shows the live version's other fields when only those changed", async () => {
    const user = userEvent.setup();
    showV5({ ...DEFINITION, steps: [{ ...welcome, future: "on" }] });
    const panel = await openStep(user, 1);
    expect(node("Step 1. Send email. Welcome")).toHaveAccessibleDescription(/Changed in v5/);
    expect(within(panel).queryByText(/In live v4:/)).toBeNull();
    expect(within(panel).getByText("Other fields in live v4")).toBeInTheDocument();
  });
});

describe("A send step's tracking", () => {
  const SEND = {
    id: "welcome",
    type: "send_email",
    from: "hello@example.test",
    subject: "Welcome",
    body: "Hi",
    html: "<p>Hi</p>",
  };
  const withSteps = (...stepList: object[]) =>
    ({ ...DEFINITION, steps: stepList }) as unknown as FlowDefinition;

  async function viewed(step: object) {
    const user = userEvent.setup();
    render(<WorkflowFlow definition={withSteps(step)} mode="view" />);
    return openStep(user, 1);
  }

  /** The value of the panel's Tracking row. */
  const trackingRow = (panel: HTMLElement) =>
    within(panel).getByText("Tracking", { selector: "dt" }).nextElementSibling as HTMLElement;

  it("says a step without tracking follows the workflow's and the project's settings", async () => {
    const panel = await viewed(SEND);
    expect(trackingRow(panel)).toHaveTextContent(
      "Follows the workflow's and the project's settings",
    );
    expect(within(panel).queryByText("Other fields")).toBeNull();
  });

  it("says which tracking a step turns off", async () => {
    expect(trackingRow(await viewed({ ...SEND, tracking: { opens: false } }))).toHaveTextContent(
      "Opens off for this step. Clicks follow the workflow's and the project's settings.",
    );
    cleanup();
    expect(trackingRow(await viewed({ ...SEND, tracking: { clicks: false } }))).toHaveTextContent(
      "Clicks off for this step. Opens follow the workflow's and the project's settings.",
    );
    cleanup();
    expect(
      trackingRow(await viewed({ ...SEND, tracking: { opens: false, clicks: false } })),
    ).toHaveTextContent("Opens and clicks off for this step.");
  });

  it("says a text-only step is never tracked", async () => {
    const { html: _html, ...textOnly } = SEND;
    expect(trackingRow(await viewed(textOnly))).toHaveTextContent(
      "Text-only email is never tracked.",
    );
  });

  it.each([{ opens: true }, {}, { opens: false, other: false }, "off"])(
    "shows a step whose tracking it cannot read (%j) raw, as it does any such step",
    async (tracking) => {
      const panel = await viewed({ ...SEND, tracking });
      expect(panel).toHaveTextContent(
        "This Send email step has fields this dashboard cannot read.",
      );
    },
  );

  it("shows the live version's tracking under a changed one", async () => {
    const user = userEvent.setup();
    render(
      <WorkflowFlow
        definition={withSteps({ ...SEND, tracking: { clicks: false } })}
        mode="view"
        compare={{ version: 5, live: { version: 4, definition: withSteps(SEND) } }}
      />,
    );
    const panel = await openStep(user, 1);
    expect(node("Step 1. Send email. Welcome")).toHaveAccessibleDescription(/Changed in v5/);
    expect(within(trackingRow(panel)).getByText(/In live v4:/).parentElement).toHaveTextContent(
      "In live v4: Follows the workflow's and the project's settings",
    );
  });

  it("turns tracking off for the step with two boxes, and only off", async () => {
    const user = userEvent.setup();
    const { last } = editing(withSteps(SEND));
    const panel = await openStep(user, 1);
    await user.click(within(panel).getByRole("button", { name: "Tracking settings" }));
    const group = within(panel).getByRole("group", { name: "Tracking" });
    expect(group).toHaveAccessibleDescription(/A step can only turn tracking off/);
    const opens = within(group).getByRole("checkbox", { name: "Do not track opens" });
    const clicks = within(group).getByRole("checkbox", { name: "Do not track clicks" });
    expect(opens).not.toBeChecked();
    await user.click(opens);
    expect(last().steps[0]).toEqual({ ...SEND, tracking: { opens: false } });
    await user.click(clicks);
    expect(last().steps[0]).toEqual({ ...SEND, tracking: { opens: false, clicks: false } });
    await user.click(opens);
    expect(last().steps[0]).toEqual({ ...SEND, tracking: { clicks: false } });
    await user.click(clicks);
    // With neither off the step follows its project, which an absent tracking says: the API
    // refuses an empty one.
    expect(last().steps[0]).toEqual(SEND);
    expect(within(panel).queryByText("Other fields")).toBeNull();
  });

  it("gives back a step's tracking in its own order when a box is unchecked and checked again", async () => {
    const user = userEvent.setup();
    const step = { ...SEND, tracking: { clicks: false, opens: false }, subject: "Hi" };
    const { last } = editing(withSteps(step));
    const panel = await openStep(user, 1);
    await user.click(within(panel).getByRole("button", { name: "Tracking settings" }));
    const opens = within(panel).getByRole("checkbox", { name: "Do not track opens" });
    await user.click(opens);
    await user.click(opens);
    expect(JSON.stringify(last().steps[0])).toBe(JSON.stringify(step));
  });

  it("shows the server's issues about tracking with its boxes", async () => {
    const user = userEvent.setup();
    const definition = withSteps({ ...SEND, tracking: { opens: false } });
    editing(definition, [
      { path: "definition.steps.0.tracking", message: "must turn off opens, clicks, or both" },
    ]);
    const panel = await openStep(user, 1);
    expect(within(panel).getByRole("group", { name: "Tracking" })).toHaveTextContent(
      "must turn off opens, clicks, or both",
    );
  });
});
