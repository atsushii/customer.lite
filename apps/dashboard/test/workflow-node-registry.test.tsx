// SPDX-License-Identifier: AGPL-3.0-only
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { anyStepNode } from "../src/workflows/nodes/contract";
import {
  newStep,
  readStep,
  STEP_NODES,
  stepInWords,
  stepTypeLabel,
  WORKFLOW_NODES,
  type WorkflowNodes,
} from "../src/workflows/nodes/registry";
import { StepContent, StepSummary } from "../src/workflows/step-views";
import type { StepType } from "../src/workflows/definition";
import { sendWebhookNode } from "./fixtures/send-webhook-node";

const webhook = { id: "notify", type: "send_webhook", url: "https://hooks.example.test/run" };

/** The dashboard's node types with one more registered, as a new step type's module would be. */
const withWebhook: WorkflowNodes = {
  ...WORKFLOW_NODES,
  steps: { ...WORKFLOW_NODES.steps, send_webhook: anyStepNode(sendWebhookNode) },
};

describe("the registry of workflow node types", () => {
  it("has a node type for each step type of the API, named by its type", () => {
    for (const [type, node] of Object.entries(STEP_NODES)) expect(node.type).toBe(type);
  });

  it("makes new steps that their own node type reads", () => {
    for (const type of Object.keys(STEP_NODES) as StepType[]) {
      const step = newStep(type, []);
      expect(step.type).toBe(type);
      expect(readStep(step)?.node.type).toBe(type);
    }
  });

  it("shows a step of a type it does not have as unknown", () => {
    render(<StepSummary step={webhook} />);
    expect(screen.getByText("send_webhook")).toBeInTheDocument();
    expect(stepTypeLabel(webhook)).toBe("Unknown step");
  });

  it("shows a new step type once its module is registered, with no other change", () => {
    expect(stepTypeLabel(webhook, withWebhook)).toBe("Send webhook");
    expect(stepInWords(webhook, withWebhook)).toBe("a webhook");
    const { unmount } = render(<StepSummary step={webhook} nodes={withWebhook} />);
    expect(screen.getByText("Post to https://hooks.example.test/run")).toBeInTheDocument();
    unmount();
    render(<StepContent step={webhook} mode="view" nodes={withWebhook} />);
    expect(screen.getByText("Posts to https://hooks.example.test/run")).toBeInTheDocument();
  });

  it("shows a registered type whose fields it cannot read as that type, raw", () => {
    const broken = { id: "notify", type: "send_webhook", url: 3 };
    expect(stepInWords(broken, withWebhook)).toBe("a Send webhook step this dashboard cannot read");
    render(<StepContent step={broken} mode="view" nodes={withWebhook} />);
    expect(
      screen.getByText("This Send webhook step has fields this dashboard cannot read."),
    ).toBeInTheDocument();
  });
});
