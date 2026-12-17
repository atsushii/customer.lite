// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  apiActions,
  invokeApiAction,
  type ActionDeps,
  type DeliveryMetrics,
  type MetricsQuery,
  unrestrictedApiAccess,
} from "../src/index";
import { scopeForTest } from "../src/testing";

// metrics.get's input (ADR 0047): a period of two instants, an IANA time zone,
// an interval, and a dimension to group and filter by. Every refusal is a
// validation_error naming the field.

const scope = scopeForTest("wsp_1", "prj_1");
const action = apiActions.find((a) => a.name === "metrics.get")!;
const DAY = 86_400_000;
const FROM = Date.UTC(2026, 10, 1);

const answer: DeliveryMetrics = {
  billableEmails: 0,
  delivered: 0,
  bounced: 0,
  complained: 0,
  timezone: "UTC",
  report: null,
};

async function call(input: Record<string, unknown>) {
  const commands: MetricsQuery[] = [];
  const deps = {
    apiAccess: unrestrictedApiAccess,
    clock: { now: () => 0 },
    executor: {
      execute: async (_scope: unknown, name: string, query: MetricsQuery) => {
        expect(name).toBe("getMetrics");
        commands.push(query);
        return { ...answer, timezone: query.timezone };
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

describe("metrics.get input", () => {
  it("answers the all-time totals in UTC without a period", async () => {
    const { output, command } = await call({});
    expect(command).toEqual({ timezone: "UTC", report: null });
    expect(output).toEqual(answer);
  });

  it("passes a period from query-string text, with its defaults", async () => {
    const { command } = await call({ from: String(FROM), to: String(FROM + DAY) });
    expect(command).toEqual({
      timezone: "UTC",
      report: {
        from: FROM,
        to: FROM + DAY,
        interval: "none",
        groupBy: null,
        workflowId: null,
        version: null,
        stepId: null,
      },
    });
  });

  it("repeats the time zone it was given", async () => {
    const { output } = await call({ timezone: "Asia/Kathmandu" });
    expect(output).toMatchObject({ timezone: "Asia/Kathmandu" });
  });

  it("refuses an unknown time zone or an offset, naming timezone", async () => {
    for (const timezone of ["Mars/Olympus", "+05:30", ""]) {
      await expect(call({ timezone })).rejects.toMatchObject(refused("timezone"));
    }
  });

  it("refuses half a period, or a period that does not end after it starts", async () => {
    await expect(call({ from: FROM })).rejects.toMatchObject(refused("to"));
    await expect(call({ to: FROM })).rejects.toMatchObject(refused("from"));
    await expect(call({ from: FROM, to: FROM })).rejects.toMatchObject(refused("to"));
    await expect(call({ from: -1, to: FROM })).rejects.toMatchObject(refused("from"));
    // Past the year 9999, a date has no four-digit year.
    await expect(call({ from: FROM, to: Date.UTC(10_000, 0, 1) })).rejects.toMatchObject(
      refused("to"),
    );
  });

  it("refuses more than 92 intervals, naming to", async () => {
    await expect(call({ from: FROM, to: FROM + 92 * DAY, interval: "day" })).resolves.toBeDefined();
    await expect(call({ from: FROM, to: FROM + 93 * DAY, interval: "day" })).rejects.toMatchObject(
      refused("to"),
    );
  });

  it("refuses an interval, a grouping, or a filter without a period", async () => {
    for (const input of [{ interval: "day" }, { groupBy: "workflow" }, { workflowId: "welcome" }]) {
      await expect(call(input)).rejects.toMatchObject(refused("from"));
    }
  });

  it("refuses a version or step without its workflow, and an unknown grouping", async () => {
    const period = { from: FROM, to: FROM + DAY };
    await expect(call({ ...period, version: 2 })).rejects.toMatchObject(refused("version"));
    await expect(call({ ...period, stepId: "mail" })).rejects.toMatchObject(refused("stepId"));
    await expect(call({ ...period, groupBy: "variant" })).rejects.toMatchObject(refused("groupBy"));
  });
});
