// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowDefinition } from "../src/workflows/definition";
import { DiagramView } from "../src/workflows/DiagramView";
import { anyStepNode } from "../src/workflows/nodes/contract";
import { WORKFLOW_NODES, type WorkflowNodes } from "../src/workflows/nodes/registry";
import { WorkflowViews, WORKFLOW_VIEW_STORAGE_KEY } from "../src/workflows/WorkflowViews";
import { sendWebhookNode } from "./fixtures/send-webhook-node";

const WELCOME: FlowDefinition = {
  trigger: { type: "event", event: "signup.completed" },
  steps: [
    {
      id: "welcome",
      type: "send_email",
      from: "hello@acme.example",
      subject: "Welcome",
      body: "Hi",
    },
    { id: "wait", type: "delay", seconds: 3 * 86_400 },
    { id: "is-pro", type: "condition", attribute: "plan", operator: "equals", value: "pro" },
    { id: "tips", type: "send_email", from: "hello@acme.example", subject: "Tips", body: "Hi" },
  ],
};

const node = (name: string) => screen.getByRole("button", { name });

afterEach(() => {
  try {
    localStorage.clear();
  } catch {
    // No storage: nothing to clear.
  }
});

describe("DiagramView", () => {
  it("lists the trigger and the steps in run order as named nodes, then the run's completion", () => {
    render(<DiagramView definition={WELCOME} label="Steps of version 3" />);
    const list = screen.getByRole("list", { name: "Steps of version 3" });
    const nodes = within(list)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("data-flow-node"));
    expect(nodes).toEqual([
      node("Trigger. When signup.completed is received"),
      node("Step 1. Send email. Welcome"),
      node("Step 2. Delay. Wait 3 days"),
      node('Step 3. Condition. If plan equals "pro"'),
      node("Step 4. Send email. Tips"),
    ]);
    const items = within(list).getAllByRole("listitem");
    expect(items.at(-1)).toHaveTextContent("The run completes.");
  });

  it("draws a condition's fork with its ways labelled, and says where not met goes", () => {
    render(<DiagramView definition={WELCOME} label="Steps" />);
    expect(screen.getByText("Met")).toBeInTheDocument();
    expect(screen.getByText("Not met")).toBeInTheDocument();
    expect(screen.getByText("Exits")).toBeInTheDocument();
    // The lines and ends of splits are decoration; the node says it in words.
    expect(screen.getByText("Not met").closest("[aria-hidden='true']")).not.toBeNull();
    expect(screen.getByText("Exits").closest("[aria-hidden='true']")).not.toBeNull();
    expect(node('Step 3. Condition. If plan equals "pro"')).toHaveAccessibleDescription(
      /Not met: the run exits/,
    );
  });

  it("says a step after an exit never runs, and draws no completion", () => {
    const definition: FlowDefinition = {
      trigger: { type: "event", event: "signup.completed" },
      steps: [
        { id: "stop", type: "exit" },
        { id: "late", type: "delay", seconds: 60 },
      ],
    };
    render(<DiagramView definition={definition} label="Steps" />);
    expect(node("Step 2. Delay. Wait 1 minute")).toHaveAccessibleDescription(
      /Never runs: an exit comes before it/,
    );
    expect(screen.queryByText("The run completes.")).toBeNull();
  });

  it("draws a run by its steps' types, also for a step it cannot read", () => {
    const definition: FlowDefinition = {
      trigger: { type: "event", event: "signup.completed" },
      steps: [
        // A condition with no attribute, and an exit with no ID: the dashboard reads neither.
        { id: "odd", type: "condition", operator: "equals" },
        { type: "exit" },
        { id: "late", type: "delay", seconds: 60 },
      ],
    };
    render(<DiagramView definition={definition} label="Steps" />);
    expect(screen.getByText("Not met")).toBeInTheDocument();
    expect(node("Step 3. Delay. Wait 1 minute")).toHaveAccessibleDescription(
      /Never runs: an exit comes before it/,
    );
  });

  it("opens a node's panel beside the diagram, and Escape closes it back to the node", async () => {
    const user = userEvent.setup();
    render(<DiagramView definition={WELCOME} label="Steps" />);
    const email = node("Step 1. Send email. Welcome");
    await user.click(email);
    expect(email).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("region", { name: "Step 1: Send email" });
    expect(within(panel).getByRole("heading", { name: "Step 1: Send email" })).toHaveFocus();
    expect(within(panel).getByText("hello@acme.example")).toBeInTheDocument();
    // The panel is not inside the diagram's list: it sits beside it.
    expect(screen.getByRole("list", { name: "Steps" }).contains(panel)).toBe(false);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Step 1: Send email" })).toBeNull();
    expect(email).toHaveFocus();
  });

  it("shows the summary in the panel's place while no node is selected", () => {
    render(<DiagramView definition={WELCOME} label="Steps" />);
    expect(screen.getByRole("group", { name: "Summary of these steps" })).toHaveTextContent(
      "4 steps. Sends 2 emails.",
    );
  });

  it("moves between nodes in run order with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<DiagramView definition={WELCOME} label="Steps" />);
    node("Trigger. When signup.completed is received").focus();
    await user.keyboard("{ArrowDown}");
    expect(node("Step 1. Send email. Welcome")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(node("Step 2. Delay. Wait 3 days")).toHaveFocus();
  });

  it("opens the step a link names", () => {
    render(<DiagramView definition={WELCOME} label="Steps" openStep={{ id: "wait", key: "1" }} />);
    expect(screen.getByRole("region", { name: "Step 2: Delay" })).toBeInTheDocument();
  });

  it("puts a step's counts under its node", () => {
    render(
      <DiagramView
        definition={WELCOME}
        label="Steps"
        stepAside={(id) => (id === "welcome" ? "12 sent" : null)}
      />,
    );
    expect(
      within(node("Step 1. Send email. Welcome").closest("li")!).getByText("12 sent"),
    ).toBeInTheDocument();
  });

  it("marks the steps changed from the live version", () => {
    const live = {
      ...WELCOME,
      steps: WELCOME.steps.map((step) =>
        step.id === "wait" ? { ...step, seconds: 86_400 } : step,
      ),
    };
    render(
      <DiagramView
        definition={WELCOME}
        label="Steps"
        compare={{ version: 5, live: { version: 4, definition: live } }}
      />,
    );
    expect(node("Step 2. Delay. Wait 3 days")).toHaveAccessibleDescription(/Changed in v5/);
  });

  it("zooms in and out in steps, and back to 100%", async () => {
    const user = userEvent.setup();
    render(<DiagramView definition={WELCOME} label="Steps" />);
    const toolbar = screen.getByRole("toolbar", { name: "Diagram" });
    expect(within(toolbar).getByRole("status")).toHaveTextContent("100%");
    await user.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
    expect(within(toolbar).getByRole("status")).toHaveTextContent("110%");
    await user.click(within(toolbar).getByRole("button", { name: "Zoom out" }));
    await user.click(within(toolbar).getByRole("button", { name: "Zoom out" }));
    expect(within(toolbar).getByRole("status")).toHaveTextContent("90%");
    await user.click(within(toolbar).getByRole("button", { name: "Fit to width" }));
    // Without layout (jsdom has none) the diagram fits at full size.
    expect(within(toolbar).getByRole("status")).toHaveTextContent("100%");
  });

  it("fits a wide diagram to the room it has, and zooms in from there to the next level", async () => {
    const user = userEvent.setup();
    const { container } = render(<DiagramView definition={WELCOME} label="Steps" />);
    const viewport = container.querySelector<HTMLElement>(".diagram-viewport")!;
    const grid = screen.getByRole("list", { name: "Steps" });
    Object.defineProperty(viewport, "clientWidth", { value: 432 });
    Object.defineProperty(grid, "offsetWidth", { value: 800 });
    const toolbar = screen.getByRole("toolbar", { name: "Diagram" });
    await user.click(within(toolbar).getByRole("button", { name: "Fit to width" }));
    expect(within(toolbar).getByRole("status")).toHaveTextContent("54%");
    await user.click(within(toolbar).getByRole("button", { name: "Zoom in" }));
    expect(within(toolbar).getByRole("status")).toHaveTextContent("67%");
  });

  it("draws a step type added as a node module, with no other change", async () => {
    const user = userEvent.setup();
    const nodes: WorkflowNodes = {
      ...WORKFLOW_NODES,
      steps: { ...WORKFLOW_NODES.steps, send_webhook: anyStepNode(sendWebhookNode) },
    };
    const definition: FlowDefinition = {
      trigger: { type: "event", event: "signup.completed" },
      steps: [{ id: "notify", type: "send_webhook", url: "https://hooks.example.test/run" }],
    };
    render(<DiagramView definition={definition} label="Steps" nodes={nodes} />);
    await user.click(node("Step 1. Send webhook. Post to https://hooks.example.test/run"));
    expect(screen.getByText("Posts to https://hooks.example.test/run")).toBeInTheDocument();
  });
});

describe("WorkflowViews", () => {
  it("shows the diagram first, and the list once List is pressed, remembered for next time", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<WorkflowViews definition={WELCOME} label="Steps" />);
    const diagram = screen.getByRole("button", { name: "Diagram" });
    const list = screen.getByRole("button", { name: "List" });
    expect(diagram).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("toolbar", { name: "Diagram" })).toBeInTheDocument();
    await user.click(list);
    // The buttons now stand over the list; the one pressed keeps the focus.
    const pressed = screen.getByRole("button", { name: "List" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    expect(pressed).toHaveFocus();
    expect(screen.queryByRole("toolbar", { name: "Diagram" })).toBeNull();
    // The same nodes, drawn as the chain.
    expect(node("Step 1. Send email. Welcome")).toBeInTheDocument();
    expect(localStorage.getItem(WORKFLOW_VIEW_STORAGE_KEY)).toBe("list");
    unmount();
    render(<WorkflowViews definition={WELCOME} label="Steps" />);
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the selected view when storage cannot be read", async () => {
    const user = userEvent.setup();
    const { getItem, setItem } = Storage.prototype;
    const blocked = () => {
      throw new Error("blocked");
    };
    Storage.prototype.getItem = blocked;
    Storage.prototype.setItem = blocked;
    try {
      render(<WorkflowViews definition={WELCOME} label="Steps" />);
      expect(screen.getByRole("button", { name: "Diagram" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await user.click(screen.getByRole("button", { name: "List" }));
      expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    } finally {
      Storage.prototype.getItem = getItem;
      Storage.prototype.setItem = setItem;
    }
  });

  it("opens the step a link names once, not again in the other view", async () => {
    const user = userEvent.setup();
    render(
      <WorkflowViews definition={WELCOME} label="Steps" openStep={{ id: "wait", key: "1" }} />,
    );
    expect(screen.getByRole("region", { name: "Step 2: Delay" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "List" }));
    expect(screen.queryByRole("region", { name: "Step 2: Delay" })).toBeNull();
  });

  it("says in the list too that a step after an exit never runs, and the run does not complete", async () => {
    const user = userEvent.setup();
    const definition: FlowDefinition = {
      trigger: { type: "event", event: "signup.completed" },
      steps: [
        { id: "stop", type: "exit" },
        { id: "late", type: "delay", seconds: 60 },
      ],
    };
    render(<WorkflowViews definition={definition} label="Steps" />);
    await user.click(screen.getByRole("button", { name: "List" }));
    expect(node("Step 2. Delay. Wait 1 minute")).toHaveAccessibleDescription(
      /Never runs: an exit comes before it/,
    );
    expect(screen.queryByText("The run completes.")).toBeNull();
  });
});
