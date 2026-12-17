// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { endRun } from "../src/engine/run";
import type { CommandEnv, ProjectTx, RunRecord, StepLogEntry } from "../src/index";
import { scopeForTest } from "../src/testing";

// endRun (ADR 0061): a run that ends stores the step it logs as its current step, so a run list
// names the step a finished run ended at; a run ended before its first step keeps none.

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

function store() {
  const puts: RunRecord[] = [];
  const logs: StepLogEntry[] = [];
  const tx = {
    runs: { put: async (r: RunRecord) => void puts.push(r) },
    entries: { leave: async () => {} },
    stepLogs: { append: async (entry: StepLogEntry) => void logs.push(entry) },
  } as unknown as ProjectTx;
  const env: CommandEnv = {
    scope: scopeForTest("wsp_1", "prj_1"),
    clock: { now: () => 2_000 },
    ids: { next: (prefix: string) => `${prefix}_1`, secret: () => "s".repeat(43) },
  };
  return { tx, env, puts, logs };
}

describe("endRun", () => {
  it("stores the step it logs, also the run's first step", async () => {
    const s = store();
    await endRun(s.tx, s.env, run, "exited", "condition_not_met", "check");
    expect(s.puts).toEqual([
      {
        ...run,
        status: "exited",
        reason: "condition_not_met",
        currentStepId: "check",
        wakeAt: null,
        updatedAt: 2_000,
      },
    ]);
    expect(s.logs.map((l) => [l.stepId, l.outcome])).toEqual([
      ["check", "exited:condition_not_met"],
    ]);
  });

  it("stores no step for a run that ends before its first step, and logs the trigger", async () => {
    const s = store();
    await endRun(s.tx, s.env, run, "completed", null, null);
    expect(s.puts[0]).toMatchObject({ status: "completed", currentStepId: null });
    expect(s.logs.map((l) => [l.stepId, l.outcome])).toEqual([["trigger", "completed"]]);
  });
});
