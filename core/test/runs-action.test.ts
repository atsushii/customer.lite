// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  apiActions,
  invokeApiAction,
  runListOrder,
  type ActionDeps,
  type Page,
  type RunListFilter,
  type RunRecord,
  unrestrictedApiAccess,
} from "../src/index";
import { encodeCursor, scopeForTest } from "../src/testing";

// runs.list (ADR 0061): one workflow's or one customer's runs, newest started
// first by a cursor, each with where it is now. Every refusal is a
// validation_error naming the field.

const scope = scopeForTest("wsp_1", "prj_1");
const action = (name: string) => apiActions.find((a) => a.name === name)!;

const run: RunRecord = {
  id: "run_1",
  workflowId: "welcome",
  version: 2,
  activationEpoch: 1,
  customerId: "ada",
  eventId: "evt_1",
  status: "waiting",
  reason: null,
  currentStepId: "pause",
  wakeAt: 5_000,
  wakeFailures: 0,
  quarantinedAt: null,
  createdAt: 1_000,
  updatedAt: 2_000,
};

async function call(name: string, input: Record<string, unknown>, page?: Page<RunRecord>) {
  const commands: { name: string; input: unknown }[] = [];
  const deps = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    executor: {
      execute: async (_scope: unknown, command: string, commandInput: unknown) => {
        commands.push({ name: command, input: commandInput });
        if (command === "listRuns") return page ?? { items: [run], next: null };
        throw new Error(`unexpected command ${command}`);
      },
    },
  } as unknown as ActionDeps;
  const output = await invokeApiAction(
    action(name),
    { principal: "project_key", credential: "api_key", keyId: "key_1", scope, apiScopes: ["read"] },
    deps,
    input,
  );
  return {
    output: output as { runs: Record<string, unknown>[]; nextCursor: string | null },
    command: commands[0],
  };
}

const refused = (path: string, message?: string) => ({
  code: "validation_error",
  issues: [message === undefined ? { path } : { path, message }],
});

describe("runs.list", () => {
  it("is a read for any member, on GET /api/runs", () => {
    expect(action("runs.list")).toMatchObject({
      method: "GET",
      path: "/api/runs",
      principal: "any",
      target: "project",
      role: "member",
      scope: "read",
      annotations: { readOnly: true, idempotent: true, destructive: false },
    });
  });

  it("refuses a call with neither a workflow nor a customer, on workflowId", async () => {
    await expect(call("runs.list", {})).rejects.toMatchObject(
      refused("workflowId", "workflowId or customerId is required"),
    );
    await expect(call("runs.list", { status: "waiting" })).rejects.toMatchObject(
      refused("workflowId", "workflowId or customerId is required"),
    );
  });

  it("passes its filters and the cursor's position to the command, and a left-out filter as none", async () => {
    const after = { at: 1_000, id: "run_0" };
    const { command } = await call("runs.list", {
      workflowId: "welcome",
      status: "waiting",
      limit: "10",
      cursor: encodeCursor("runs", after),
    });
    expect(command).toEqual({
      name: "listRuns",
      input: { workflowId: "welcome", status: "waiting", limit: 10, after },
    });
    expect((await call("runs.list", { customerId: "ada" })).command).toEqual({
      name: "listRuns",
      input: { customerId: "ada", limit: 50, after: null },
    });
  });

  it("refuses active, an unknown status, another list's cursor, and a limit out of range", async () => {
    for (const status of ["active", "quarantined", "sending"]) {
      await expect(call("runs.list", { workflowId: "welcome", status })).rejects.toMatchObject(
        refused("status"),
      );
    }
    for (const list of ["messages", "events", "customers", "changes"] as const) {
      await expect(
        call("runs.list", {
          workflowId: "welcome",
          cursor: encodeCursor(list, { at: 1, id: "a" }),
        }),
      ).rejects.toMatchObject(refused("cursor"));
    }
    for (const limit of [0, 101]) {
      await expect(call("runs.list", { workflowId: "welcome", limit })).rejects.toMatchObject(
        refused("limit"),
      );
    }
  });

  it("answers each run with where it is now, and the next page's cursor", async () => {
    const next = { at: 1_000, id: "run_1" };
    const { output } = await call("runs.list", { workflowId: "welcome" }, { items: [run], next });
    expect(output).toEqual({
      runs: [
        {
          id: "run_1",
          eventId: run.eventId,
          workflowId: "welcome",
          version: 2,
          customerId: "ada",
          status: "waiting",
          reason: null,
          currentStepId: "pause",
          waitingUntil: 5_000,
          quarantinedAt: null,
          startedAt: 1_000,
          updatedAt: 2_000,
        },
      ],
      nextCursor: encodeCursor("runs", next),
    });
  });

  it("lists a quarantined run as waiting, with quarantinedAt and no waitingUntil", async () => {
    const quarantined = { ...run, wakeFailures: 5, quarantinedAt: 3_000 };
    const { output } = await call(
      "runs.list",
      { workflowId: "welcome" },
      { items: [quarantined], next: null },
    );
    expect(output.runs[0]).toMatchObject({
      status: "waiting",
      waitingUntil: null,
      quarantinedAt: 3_000,
    });
    // Wake failure counts stay internal.
    expect(Object.keys(output.runs[0]!)).not.toContain("wakeFailures");
    expect(output.runs[0]?.eventId).toBe(run.eventId);
  });

  it("shows no wait or quarantine on a finished run, also one whose row carries the flag", async () => {
    const ended = {
      ...run,
      status: "failed" as const,
      reason: "version_missing",
      wakeAt: null,
      quarantinedAt: 3_000,
    };
    const { output } = await call(
      "runs.list",
      { customerId: "ada" },
      { items: [ended], next: null },
    );
    expect(output.runs[0]).toMatchObject({
      status: "failed",
      reason: "version_missing",
      currentStepId: "pause",
      waitingUntil: null,
      quarantinedAt: null,
    });
  });
});

describe("the orders of runs.list", () => {
  it("reads one customer's runs whenever a customer is given, else one workflow's waiting or all its runs", () => {
    for (const [filter, order] of [
      [{ customerId: "ada", workflowId: null, status: null }, "customer"],
      [{ customerId: "ada", workflowId: "welcome", status: "waiting" }, "customer"],
      [{ customerId: null, workflowId: "welcome", status: "waiting" }, "workflow_waiting"],
      [{ customerId: null, workflowId: "welcome", status: null }, "workflow"],
      [{ customerId: null, workflowId: "welcome", status: "completed" }, "workflow"],
    ] satisfies [RunListFilter, string][]) {
      expect(runListOrder(filter), JSON.stringify(filter)).toBe(order);
    }
  });
});
