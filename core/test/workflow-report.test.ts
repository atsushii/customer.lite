// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { MessageCount } from "../src/reports/message-counts";
import { workflowReport, type WorkflowReportCounts } from "../src/reports/workflow-report";
import type { WorkflowStep } from "../src/engine/definition";

// metrics.workflow's answer (ADR 0047): each version with a run started in the
// period, its first run, its runs by status and reason, and each of its steps
// in definition order with the runs that reached it, waited there, or ended
// there, and, for a send step, the figures of those runs' messages there.

const FROM = Date.UTC(2026, 10, 1);
const TO = Date.UTC(2026, 10, 8);

const steps: WorkflowStep[] = [
  { id: "wait", type: "delay", seconds: 60 },
  { id: "check", type: "condition", attribute: "plan", operator: "exists" },
  { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
];

function counts(overrides: Partial<WorkflowReportCounts> = {}): WorkflowReportCounts {
  return {
    definitions: new Map([[1, steps]]),
    runs: [],
    reached: [],
    ended: [],
    firstRuns: [],
    messages: [],
    ...overrides,
  };
}

const message = (overrides: Partial<MessageCount>): MessageCount => ({
  interval: 0,
  workflowId: "wf_1",
  version: 1,
  stepId: "mail",
  state: "accepted",
  reason: null,
  has: {},
  count: 1,
  ...overrides,
});

describe("workflowReport", () => {
  it("answers no versions when no run started in the period", () => {
    expect(workflowReport({ workflowId: "wf_1", from: FROM, to: TO }, counts())).toEqual({
      workflowId: "wf_1",
      from: FROM,
      to: TO,
      cohort: "runs_started",
      caveats: ["versions_not_concurrent", "opens_unreliable"],
      versions: [],
    });
  });

  it("counts a version's runs by status, and exits and failures by reason", () => {
    const report = workflowReport(
      { workflowId: "wf_1", from: FROM, to: TO },
      counts({
        runs: [
          { version: 1, status: "completed", reason: null, waitingAt: null, count: 5 },
          { version: 1, status: "exited", reason: "condition_not_met", waitingAt: null, count: 3 },
          { version: 1, status: "exited", reason: "exit_step", waitingAt: null, count: 1 },
          { version: 1, status: "failed", reason: "step_missing", waitingAt: null, count: 2 },
          { version: 1, status: "waiting", reason: null, waitingAt: "wait", count: 4 },
        ],
        firstRuns: [{ version: 1, at: FROM - 1000 }],
      }),
    );
    expect(report.versions).toHaveLength(1);
    expect(report.versions[0]).toMatchObject({
      version: 1,
      firstRunAt: FROM - 1000,
      runs: { started: 15, active: 0, waiting: 4, completed: 5, exited: 4, failed: 2 },
      exitedBy: { condition_not_met: 3, exit_step: 1 },
      failedBy: { step_missing: 2 },
    });
  });

  it("says beside each step how many of its runs wait there now, and exited or failed there, by reason", () => {
    const report = workflowReport(
      { workflowId: "wf_1", from: FROM, to: TO },
      counts({
        runs: [
          { version: 1, status: "waiting", reason: null, waitingAt: "wait", count: 4 },
          { version: 1, status: "exited", reason: "condition_not_met", waitingAt: null, count: 3 },
          { version: 1, status: "failed", reason: "step_missing", waitingAt: null, count: 1 },
        ],
        reached: [
          { version: 1, stepId: "wait", runs: 8 },
          { version: 1, stepId: "check", runs: 4 },
        ],
        ended: [
          { version: 1, stepId: "check", status: "exited", reason: "condition_not_met", runs: 3 },
          { version: 1, stepId: "check", status: "failed", reason: "step_missing", runs: 1 },
        ],
        firstRuns: [{ version: 1, at: FROM }],
      }),
    );
    const [wait, check, mail] = report.versions[0]!.steps;
    expect(wait).toEqual({
      stepId: "wait",
      type: "delay",
      reached: 8,
      waiting: 4,
      exitedBy: {},
      failedBy: {},
    });
    expect(check).toEqual({
      stepId: "check",
      type: "condition",
      reached: 4,
      waiting: 0,
      exitedBy: { condition_not_met: 3 },
      failedBy: { step_missing: 1 },
    });
    expect(mail).toMatchObject({ reached: 0, waiting: 0, exitedBy: {}, failedBy: {} });
  });

  it("lists every step of the version in definition order, reached or not", () => {
    const report = workflowReport(
      { workflowId: "wf_1", from: FROM, to: TO },
      counts({
        runs: [
          { version: 1, status: "exited", reason: "condition_not_met", waitingAt: null, count: 3 },
        ],
        reached: [
          { version: 1, stepId: "check", runs: 3 },
          { version: 1, stepId: "wait", runs: 3 },
        ],
        firstRuns: [{ version: 1, at: FROM }],
      }),
    );
    const [version] = report.versions;
    expect(version!.steps.map((s) => [s.stepId, s.type, s.reached])).toEqual([
      ["wait", "delay", 3],
      ["check", "condition", 3],
      ["mail", "send_email", 0],
    ]);
    expect(version!.steps[0]).not.toHaveProperty("delivery");
    expect(version!.steps[2]!.delivery).toMatchObject({ messages: 0, sent: 0 });
  });

  it("gives a send step the delivery figures of its messages", () => {
    const report = workflowReport(
      { workflowId: "wf_1", from: FROM, to: TO },
      counts({
        runs: [{ version: 1, status: "completed", reason: null, waitingAt: null, count: 3 }],
        reached: [{ version: 1, stepId: "mail", runs: 3 }],
        firstRuns: [{ version: 1, at: FROM }],
        messages: [
          message({ has: { sentAt: true, deliveredAt: true, complainedAt: true } }),
          message({ has: { sentAt: true, deliveredAt: true } }),
          message({ state: "skipped", reason: "unsubscribed", has: {} }),
        ],
      }),
    );
    const mail = report.versions[0]!.steps.find((s) => s.stepId === "mail")!;
    expect(mail.delivery).toMatchObject({
      messages: 3,
      sent: 2,
      delivered: 2,
      complained: 1,
      rates: { delivery: { count: 2, outOf: 2, of: "sent", value: 1 } },
      deliveryOutcomes: { problem: 1, delivered_ok: 1, pending: 0 },
      skipped: { unsubscribed: 1 },
    });
  });

  it("answers each version apart, in ascending order, with its own steps", () => {
    const v2: WorkflowStep[] = [
      { id: "mail2", type: "send_email", from: "team@example.test", subject: "Yo", body: "Yo" },
    ];
    const report = workflowReport(
      { workflowId: "wf_1", from: FROM, to: TO },
      counts({
        definitions: new Map([
          [1, steps],
          [2, v2],
        ]),
        runs: [
          { version: 2, status: "completed", reason: null, waitingAt: null, count: 7 },
          { version: 1, status: "completed", reason: null, waitingAt: null, count: 2 },
        ],
        reached: [
          { version: 2, stepId: "mail2", runs: 7 },
          { version: 1, stepId: "mail", runs: 2 },
        ],
        firstRuns: [
          { version: 2, at: FROM + 10 },
          { version: 1, at: FROM - 10 },
        ],
        messages: [
          message({ version: 2, stepId: "mail2", count: 7, has: { sentAt: true } }),
          message({ version: 1, stepId: "mail", count: 2, has: { sentAt: true } }),
        ],
      }),
    );
    expect(report.versions.map((v) => [v.version, v.firstRunAt, v.runs.started])).toEqual([
      [1, FROM - 10, 2],
      [2, FROM + 10, 7],
    ]);
    expect(report.versions[1]!.steps).toEqual([
      expect.objectContaining({
        stepId: "mail2",
        reached: 7,
        delivery: expect.objectContaining({ sent: 7 }),
      }),
    ]);
    expect(report.versions[0]!.steps.find((s) => s.stepId === "mail")!.delivery!.sent).toBe(2);
  });
});
