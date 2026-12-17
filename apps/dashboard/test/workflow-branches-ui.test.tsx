// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { FlowDefinition } from "../src/workflows/definition";
import { InShortRows } from "../src/workflows/InShort";
import { WorkflowFlow } from "../src/workflows/WorkflowFlow";
import { WorkflowViews } from "../src/workflows/WorkflowViews";

const legacy: FlowDefinition = {
  trigger: { type: "event", event: "signup.completed" },
  steps: [{ id: "wait", type: "delay", seconds: 3600 }],
};

const branching: FlowDefinition = {
  ...legacy,
  steps: [
    { id: "wait", type: "delay", seconds: 3600 },
    { id: "stop", type: "exit" },
    {
      id: "split",
      type: "if_else",
      match: "all",
      conditions: [{ source: "attribute", attribute: "company", operator: "exists" }],
    },
  ],
  graph: {
    version: 1,
    entryStepId: "split",
    transitions: { split: { yes: "wait", no: "stop" }, wait: { next: null } },
  },
};

function Editor({ initial }: { initial: FlowDefinition }) {
  const [definition, setDefinition] = useState(initial);
  return (
    <>
      <WorkflowFlow definition={definition} mode="edit" onChange={setDefinition} />
      <output aria-label="Draft">{JSON.stringify(definition)}</output>
    </>
  );
}

function draft(): FlowDefinition {
  return JSON.parse(screen.getByLabelText("Draft").textContent ?? "{}") as FlowDefinition;
}

describe("workflow branch editing", () => {
  it("inserts an If/Else step into a linear flow and adds a distinct No path", async () => {
    const user = userEvent.setup();
    render(<Editor initial={legacy} />);
    await user.click(screen.getByRole("button", { name: "Add a step after the trigger" }));
    await user.click(screen.getByRole("button", { name: "If/Else" }));
    await user.click(screen.getByRole("button", { name: "Keep existing steps on Yes" }));
    expect(draft().graph).toEqual({
      version: 1,
      entryStepId: "if-else-1",
      transitions: { "if-else-1": { yes: "wait", no: null }, wait: { next: null } },
    });

    await user.click(screen.getByRole("button", { name: "Add a step on the No path of step 1" }));
    await user.click(screen.getByRole("button", { name: "Exit" }));
    expect(draft().graph).toEqual({
      version: 1,
      entryStepId: "if-else-1",
      transitions: { "if-else-1": { yes: "wait", no: "exit-1" }, wait: { next: null } },
    });
  });

  it("keeps the existing continuation on No when the editor chooses it", async () => {
    const user = userEvent.setup();
    render(<Editor initial={legacy} />);
    await user.click(screen.getByRole("button", { name: "Add a step after the trigger" }));
    await user.click(screen.getByRole("button", { name: "If/Else" }));
    expect(draft().graph).toBeUndefined();
    const yes = await screen.findByRole("button", { name: "Keep existing steps on Yes" });
    expect(yes).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Keep existing steps on No" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(draft().graph).toMatchObject({
      entryStepId: "if-else-1",
      transitions: { "if-else-1": { yes: null, no: "wait" } },
    });
  });

  it("edits comparisons on a branch node while preserving the saved topology", async () => {
    const user = userEvent.setup();
    render(<Editor initial={branching} />);
    await user.click(screen.getByRole("button", { name: /^Step 3\. If\/Else\./ }));
    const panel = screen.getByRole("region", { name: "Step 3: If/Else" });
    await user.clear(within(panel).getByRole("textbox", { name: "Attribute" }));
    await user.type(within(panel).getByRole("textbox", { name: "Attribute" }), "plan");
    expect(draft().steps[2]).toMatchObject({
      conditions: [{ source: "attribute", attribute: "plan", operator: "exists" }],
    });
    expect(draft().graph).toEqual(branching.graph);
    expect(within(panel).getByRole("button", { name: "Remove step" })).toBeDisabled();
  });

  it("summarizes branch destinations without suggesting all steps run in sequence", () => {
    render(
      <MemoryRouter>
        <InShortRows definition={branching} stepLink={(id) => `/workflows/example?step=${id}`} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Yes: step 1. No: step 2.", { exact: false })).toBeVisible();
    expect(screen.getByRole("link", { name: "Show step 3" })).toHaveAttribute(
      "href",
      "/workflows/example?step=split",
    );
    expect(screen.queryByText(/in order|never runs/i)).not.toBeInTheDocument();
  });

  it("flags a path-only edit and shows the previous destinations", async () => {
    const user = userEvent.setup();
    const live = {
      ...branching,
      graph: {
        version: 1,
        entryStepId: "split",
        transitions: { split: { yes: "stop", no: "wait" }, wait: { next: null } },
      },
    };
    render(
      <WorkflowViews
        definition={branching}
        label="Steps"
        compare={{ version: 2, live: { version: 1, definition: live } }}
      />,
    );
    expect(screen.getByText("Workflow paths changed from live v1.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Step 3.*If\/Else/ }));
    const panel = screen.getByRole("region", { name: "Step 3: If/Else" });
    expect(within(panel).getByText("Yes: step 2. No: step 1.")).toBeVisible();
  });

  it("warns before presenting an unsupported graph's stored steps", () => {
    render(<WorkflowViews definition={{ ...branching, graph: { version: 2 } }} label="Steps" />);
    expect(screen.getByText("This dashboard cannot display the workflow paths.")).toBeVisible();
    expect(screen.queryByText("The run completes.")).not.toBeInTheDocument();
  });

  it("labels both saved paths in the diagram and follows graph order instead of array order", () => {
    render(<WorkflowViews definition={branching} label="Steps" />);
    const list = screen.getByRole("list", { name: "Steps" });
    const nodes = within(list)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("data-flow-node"));
    expect(nodes).toEqual([
      screen.getByRole("button", { name: "Trigger. When signup.completed is received" }),
      screen.getByRole("button", { name: "Step 3. If/Else. If company has a value" }),
      screen.getByRole("button", { name: "Step 1. Delay. Wait 1 hour" }),
      screen.getByRole("button", { name: "Step 2. Exit. The run exits here" }),
    ]);
    expect(nodes[1]).toHaveAccessibleDescription(/Yes: step 1.*No: step 2/);
  });
});
