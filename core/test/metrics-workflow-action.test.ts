// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  apiActions,
  invokeApiAction,
  type ActionDeps,
  type WorkflowReportQuery,
  type WorkflowReport,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// metrics.workflow's input (ADR 0047): a workflow and a period of two instants,
// at most 92 days, with no interval and so no time zone. Every refusal is a
// validation_error naming the field, and a workflow the project does not have
// is not_found.

const scope = scopeForTest("wsp_1", "prj_1");
const action = apiActions.find((a) => a.name === "metrics.workflow")!;
const DAY = 86_400_000;
const FROM = Date.UTC(2026, 10, 1);

const answer = (query: WorkflowReportQuery): WorkflowReport => ({
  ...query,
  cohort: "runs_started",
  caveats: ["versions_not_concurrent"],
  versions: [
    {
      version: 1,
      firstRunAt: FROM - DAY,
      runs: { started: 2, active: 0, waiting: 0, completed: 1, exited: 1, failed: 0 },
      exitedBy: { condition_not_met: 1 },
      failedBy: {},
      steps: [
        {
          stepId: "check",
          type: "condition",
          reached: 2,
          waiting: 0,
          exitedBy: { condition_not_met: 1 },
          failedBy: {},
        },
        {
          stepId: "mail",
          type: "send_email",
          reached: 1,
          waiting: 0,
          exitedBy: {},
          failedBy: {},
          delivery: {
            messages: 1,
            sent: 0,
            delivered: 0,
            bounced: 0,
            complained: 0,
            clickTracked: 0,
            clicks: 0,
            humanClicks: 0,
            openTracked: 0,
            opens: 0,
            humanOpens: 0,
            rates: {
              delivery: { count: 0, outOf: 0, of: "sent", value: null },
              bounce: { count: 0, outOf: 0, of: "sent", value: null },
              complaint: { count: 0, outOf: 0, of: "sent", value: null },
              humanClick: { count: 0, outOf: 0, of: "clickTracked", value: null },
              humanOpen: { count: 0, outOf: 0, of: "openTracked", value: null },
              machineOpenShare: { count: 0, outOf: 0, of: "opens", value: null },
            },
            deliveryOutcomes: { problem: 0, delivered_ok: 0, pending: 0 },
            skipped: {},
            failed: {},
          },
        },
      ],
    },
  ],
});

async function call(input: Record<string, unknown>, found = true) {
  const commands: WorkflowReportQuery[] = [];
  const deps = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    executor: {
      execute: async (_scope: unknown, name: string, query: WorkflowReportQuery) => {
        expect(name).toBe("getWorkflowMetrics");
        commands.push(query);
        return found ? answer(query) : null;
      },
    },
  } as unknown as ActionDeps;
  const output = await invokeApiAction(
    action,
    { principal: "project_key", credential: "api_key", keyId: "key_1", scope, apiScopes: ["read"] },
    deps,
    input,
  );
  return { output, command: commands[0] };
}

const refused = (path: string) => ({ code: "validation_error", issues: [{ path }] });

describe("metrics.workflow", () => {
  it("is a read-only member action at GET /api/workflows/:id/metrics", () => {
    expect(action).toMatchObject({
      method: "GET",
      path: "/api/workflows/:id/metrics",
      role: "member",
      scope: "read",
      target: "project",
      principal: "any",
      annotations: { readOnly: true, idempotent: true, destructive: false },
    });
  });

  it("passes the workflow and a period from query-string text, and answers the report", async () => {
    const { output, command } = await call({
      id: "trial",
      from: String(FROM),
      to: String(FROM + DAY),
    });
    expect(command).toEqual({ workflowId: "trial", from: FROM, to: FROM + DAY });
    expect(output).toEqual(answer({ workflowId: "trial", from: FROM, to: FROM + DAY }));
  });

  it("answers not_found for a workflow the project does not have", async () => {
    await expect(call({ id: "nope", from: FROM, to: FROM + DAY }, false)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("needs a period that ends after it starts, within the years a date can name", async () => {
    await expect(call({ id: "trial" })).rejects.toMatchObject({ code: "validation_error" });
    await expect(call({ id: "trial", from: FROM })).rejects.toMatchObject(refused("to"));
    await expect(call({ id: "trial", to: FROM })).rejects.toMatchObject(refused("from"));
    await expect(call({ id: "trial", from: FROM, to: FROM })).rejects.toMatchObject(refused("to"));
    await expect(call({ id: "trial", from: -1, to: DAY })).rejects.toMatchObject(refused("from"));
    await expect(
      call({ id: "trial", from: Date.UTC(9999, 11, 29), to: Date.UTC(10_000, 0, 1) }),
    ).rejects.toMatchObject(refused("to"));
  });

  it("refuses a period longer than 92 days, naming to, wherever in the day it starts", async () => {
    const midday = FROM + DAY / 2;
    await expect(call({ id: "trial", from: midday, to: midday + 92 * DAY })).resolves.toBeDefined();
    await expect(
      call({ id: "trial", from: midday, to: midday + 92 * DAY + 1 }),
    ).rejects.toMatchObject(refused("to"));
    await expect(call({ id: "trial", from: FROM, to: FROM + 92 * DAY })).resolves.toBeDefined();
    await expect(call({ id: "trial", from: FROM, to: FROM + 92 * DAY + 1 })).rejects.toMatchObject(
      refused("to"),
    );
  });
});
