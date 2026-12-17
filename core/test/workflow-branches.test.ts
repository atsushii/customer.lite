// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { advanceRun } from "../src/engine/run";
import { workflowDefinitionViewSchema } from "../src/actions/views";
import { workflowDefinitionSchema } from "../src/engine/definition";
import type { CommandEnv, ProjectTx, RunRecord, StepLogEntry } from "../src/index";
import { scopeForTest } from "../src/testing";

const branch = {
  id: "choose",
  type: "if_else",
  match: "all",
  conditions: [{ source: "attribute", attribute: "plan", operator: "equals", value: "pro" }],
};
const definition = {
  trigger: { type: "event", event: "signup" },
  steps: [
    { id: "trial", type: "exit" },
    { id: "pause", type: "delay", seconds: 10 },
    branch,
    { id: "pro", type: "exit" },
  ],
  graph: {
    version: 1,
    entryStepId: "choose",
    transitions: {
      choose: { yes: "pause", no: "trial" },
      pause: { next: "pro" },
    },
  },
};

describe("workflow graph validation", () => {
  it("normalizes graph steps by ID and reads the stored definition back", () => {
    const parsed = workflowDefinitionSchema.parse(definition);
    expect(parsed).toEqual({
      ...definition,
      steps: [branch, definition.steps[1], definition.steps[3], definition.steps[0]],
    });
    expect(workflowDefinitionViewSchema.parse(parsed)).toEqual(parsed);
  });

  it("preserves straight-line order and absence of graph", () => {
    const legacy = {
      trigger: definition.trigger,
      steps: [definition.steps[3], definition.steps[1]],
    };
    expect(workflowDefinitionSchema.parse(legacy)).toEqual(legacy);
    expect(workflowDefinitionViewSchema.parse(legacy)).toEqual(legacy);
  });

  it("rejects an If / Else step with no graph", () => {
    const parsed = workflowDefinitionSchema.safeParse({
      trigger: definition.trigger,
      steps: [branch],
    });
    expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ path: ["graph"] }));
  });

  it.each([
    ["entry cannot point nowhere", { entryStepId: "missing" }, ["graph", "entryStepId"]],
    [
      "branch cannot point nowhere",
      { transitions: { choose: { yes: "missing", no: "trial" }, pause: { next: "pro" } } },
      ["graph", "transitions", "choose", "yes"],
    ],
    [
      "cycle cannot loop to entry",
      { transitions: { choose: { yes: "pause", no: "trial" }, pause: { next: "choose" } } },
      ["graph", "transitions", "pause", "next"],
    ],
    [
      "paths cannot join",
      { transitions: { choose: { yes: "pause", no: "pro" }, pause: { next: "pro" } } },
      ["graph", "transitions", "choose", "no"],
    ],
    [
      "steps cannot be disconnected",
      { transitions: { choose: { yes: "pause", no: null }, pause: { next: "pro" } } },
      ["steps", 0, "id"],
    ],
    [
      "delays need a transition",
      { transitions: { choose: { yes: "pause", no: "trial" } } },
      ["graph", "transitions", "pause"],
    ],
  ])("rejects invalid graphs: %s", (_name, graph, path) => {
    const parsed = workflowDefinitionSchema.safeParse({
      ...definition,
      graph: { ...definition.graph, ...graph },
    });
    expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ path }));
  });
});

const run: RunRecord = {
  id: "run_1",
  workflowId: "welcome",
  version: 1,
  activationEpoch: 1,
  customerId: "ada",
  eventId: "evt_1",
  status: "active",
  reason: null,
  currentStepId: null,
  wakeAt: null,
  wakeFailures: 0,
  quarantinedAt: null,
  createdAt: 1_000,
  updatedAt: 1_000,
};

function runStore(attributes: Record<string, string | boolean | number | null>) {
  const puts: RunRecord[] = [];
  const logs: StepLogEntry[] = [];
  let now = 1_000;
  const customers = { get: vi.fn(async () => ({ attributes })) };
  const tx = {
    customers,
    runs: { put: async (run: RunRecord) => void puts.push(run) },
    entries: { leave: async () => {} },
    stepLogs: { append: async (entry: StepLogEntry) => void logs.push(entry) },
    wakeAt: async () => {},
  } as unknown as ProjectTx;
  const env: CommandEnv = {
    scope: scopeForTest("wsp_1", "prj_1"),
    clock: { now: () => now },
    ids: { next: (prefix: string) => `${prefix}_1`, secret: () => "s".repeat(43) },
  };
  return {
    tx,
    env,
    puts,
    logs,
    customers,
    setNow: (time: number) => (now = time),
  };
}

describe("branch execution", () => {
  it("continues through Yes after a delay without reevaluating the branch", async () => {
    const attributes = { plan: "pro" };
    const s = runStore(attributes);
    const saved = workflowDefinitionSchema.parse(definition);
    await advanceRun(s.tx, s.env, { ...run }, saved);
    const waiting = s.puts.at(-1)!;
    expect(waiting).toMatchObject({ status: "waiting", currentStepId: "pause", wakeAt: 11_000 });
    attributes.plan = "trial";
    s.setNow(11_000);
    await advanceRun(s.tx, s.env, waiting, saved);
    expect(s.customers.get).toHaveBeenCalledExactlyOnceWith(run.customerId);
    expect(s.puts.at(-1)).toMatchObject({ status: "exited", currentStepId: "pro" });
    expect(s.logs.map(({ stepId, outcome }) => [stepId, outcome])).toEqual([
      ["choose", "completed:branch_yes"],
      ["pause", "waiting:delay"],
      ["pause", "completed"],
      ["pro", "exited:exit_step"],
    ]);
  });

  it("routes No directly and leaves the Yes delay untouched", async () => {
    const s = runStore({ plan: "trial" });
    await advanceRun(s.tx, s.env, { ...run }, workflowDefinitionSchema.parse(definition));
    expect(s.puts).toEqual([expect.objectContaining({ status: "exited", currentStepId: "trial" })]);
    expect(s.logs.map(({ stepId, outcome }) => [stepId, outcome])).toEqual([
      ["choose", "completed:branch_no"],
      ["trial", "exited:exit_step"],
    ]);
  });

  it("completes an empty branch and does not coerce missing values into a not-equals match", async () => {
    const s = runStore({});
    const saved = workflowDefinitionSchema.parse({
      ...definition,
      steps: [{ ...branch, conditions: [{ ...branch.conditions[0], operator: "not_equals" }] }],
      graph: { ...definition.graph, transitions: { choose: { yes: null, no: null } } },
    });
    await advanceRun(s.tx, s.env, { ...run }, saved);
    expect(s.puts.at(-1)).toMatchObject({ status: "completed", currentStepId: "choose" });
    expect(s.logs[0]?.outcome).toBe("completed:branch_no");
  });
});
