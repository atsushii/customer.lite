// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createFakeProjectClient } from "../src/project/fake-project-client";
import type { WorkflowSummary } from "../src/project/project-client";
import { pausedWorkflows, sendingHeld } from "../src/project/paused-workflows";
import { PROJECT, T0, TRIAL, WELCOME } from "./workflow-fixtures";

const PAUSE = { at: T0, by: { kind: "user" as const, id: "usr_1" } };

async function summaries(): Promise<Record<string, WorkflowSummary>> {
  const client = createFakeProjectClient({
    workflows: {
      [PROJECT.id]: [
        WELCOME,
        TRIAL,
        { ...WELCOME, id: "wf_stopped", status: "stopped" },
        { ...TRIAL, id: "wf_own", paused: PAUSE },
        { ...WELCOME, id: "wf_own_stopped", status: "stopped", paused: PAUSE },
      ],
    },
  });
  const listed = await client.listWorkflows(PROJECT.id);
  return Object.fromEntries(listed.map((workflow) => [workflow.id, workflow]));
}

describe("sendingHeld", () => {
  it("holds an active workflow while all of the project's sending is paused, and no draft or stopped one", async () => {
    const workflows = await summaries();
    expect(sendingHeld(workflows[WELCOME.id]!, PAUSE)).toBe(true);
    expect(sendingHeld(workflows[TRIAL.id]!, PAUSE)).toBe(false);
    expect(sendingHeld(workflows.wf_stopped!, PAUSE)).toBe(false);
    expect(sendingHeld(workflows[WELCOME.id]!, null)).toBe(false);
  });

  it("holds a workflow whose own sending is paused, whatever its status", async () => {
    const workflows = await summaries();
    expect(sendingHeld(workflows.wf_own!, null)).toBe(true);
    expect(sendingHeld(workflows.wf_own_stopped!, null)).toBe(true);
    expect(pausedWorkflows(Object.values(workflows)).map(({ workflow }) => workflow.id)).toEqual([
      "wf_own",
      "wf_own_stopped",
    ]);
  });
});
