// SPDX-License-Identifier: AGPL-3.0-only
import type {
  NormalizedProviderEvent,
  ProjectScope,
  ProviderEventType,
  WorkflowReport,
  WorkflowStep,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";
import { attempt } from "./operator-alerts";

// metrics.workflow's figures on every target (ADR 0047): one workflow's funnel
// by version over the runs started in the period, however late their steps
// ran or their messages were sent, and never counting another workflow's or
// another project's runs.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const EVENT = "trial_started";

const FUNNEL: WorkflowStep[] = [
  { id: "wait", type: "delay", seconds: 60 },
  { id: "check", type: "condition", attribute: "plan", operator: "exists" },
  { id: "mail", type: "send_email", from: "team@example.test", subject: "Trial", body: "Hi" },
];

let providerMessages = 0;
let providerEvents = 0;

/** Moves the clock forward to the next UTC midnight, so a test's days are its own. */
function nextUtcDay(h: ProjectExecutorHarness): number {
  const day = (Math.floor(h.clock.now() / DAY) + 1) * DAY;
  h.clock.set(day);
  return day;
}

async function liveWorkflow(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  id: string,
  steps: WorkflowStep[],
): Promise<void> {
  await h.executor.execute(scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id,
    name: id,
    definition: { trigger: { type: "event", event: EVENT }, steps },
  });
  const client = approvalClient(h, scope);
  await client.activate(id);
}

async function setUp(h: ProjectExecutorHarness, scope: ProjectScope): Promise<void> {
  await h.executor.execute(scope, "replaceSenderReplica", {
    version: 1,
    providerTenant: null,
    providerRegion: null,
    verifiedDomains: ["example.test"],
    workspaceState: "open",
  });
  await liveWorkflow(h, scope, "trial", FUNNEL);
}

async function start(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  customerId: string,
  attributes: Record<string, string> = {},
): Promise<void> {
  await h.executor.execute(scope, "upsertCustomer", {
    id: customerId,
    email: `${customerId}@example.test`,
    attributes,
  });
  await h.executor.execute(scope, "ingestEvent", { customerId, name: EVENT });
}

async function messageOf(h: ProjectExecutorHarness, scope: ProjectScope, customerId: string) {
  const [message] = (await h.executor.execute(scope, "listMessages", { customerId, limit: 1 }))
    .items;
  return message!;
}

/** Sends the customer's message and applies the provider's events for it. */
async function send(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  customerId: string,
  types: ProviderEventType[],
): Promise<void> {
  const providerMessageId = `pm_wfm_${++providerMessages}`;
  const message = await messageOf(h, scope, customerId);
  const claimed = await attempt(h, scope, message.id, { status: "accepted", providerMessageId });
  const events: NormalizedProviderEvent[] = types.map((type) => ({
    providerEventId: `wfm_ev_${++providerEvents}`,
    type,
    providerMessageId,
    occurredAt: 0,
    tags: claimed.tags,
  }));
  await h.executor.execute(scope, "applyProviderEvents", { events });
}

const report = (
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  workflowId: string,
  from: number,
  to: number,
): Promise<WorkflowReport | null> =>
  h.executor.execute(scope, "getWorkflowMetrics", { workflowId, from, to });

export function describeWorkflowMetrics(harness: () => ProjectExecutorHarness): void {
  describe("workflow metrics", () => {
    it("counts the runs started in the period through each step, with the send step's figures", async () => {
      const h = harness();
      const scope = h.newProject();
      const firstRun = nextUtcDay(h);
      await setUp(h, scope);
      // Started before the period: it sets the version's first run, and is counted nowhere else.
      await start(h, scope, "early", { plan: "pro" });

      const from = firstRun + HOUR;
      h.clock.set(from);
      await start(h, scope, "paid1", { plan: "pro" });
      await start(h, scope, "paid2", { plan: "pro" });
      await start(h, scope, "free");
      h.clock.advance(2 * MINUTE);
      await h.fireWake(scope);
      // Still waiting at the delay when the report is read.
      await start(h, scope, "late", { plan: "pro" });
      // Its run started before the period, so its message is not counted, though it is sent in it.
      await send(h, scope, "early", ["send", "delivered"]);

      // Sent after the period: still counted, by its run's start.
      h.clock.set(from + 2 * DAY);
      await send(h, scope, "paid1", ["send", "delivered", "complaint"]);

      expect(await report(h, scope, "trial", from, from + DAY)).toEqual({
        workflowId: "trial",
        from,
        to: from + DAY,
        cohort: "runs_started",
        caveats: ["versions_not_concurrent", "opens_unreliable"],
        versions: [
          {
            version: 1,
            firstRunAt: firstRun,
            runs: { started: 4, active: 0, waiting: 1, completed: 2, exited: 1, failed: 0 },
            exitedBy: { condition_not_met: 1 },
            failedBy: {},
            steps: [
              {
                stepId: "wait",
                type: "delay",
                reached: 4,
                waiting: 1,
                exitedBy: {},
                failedBy: {},
              },
              {
                stepId: "check",
                type: "condition",
                reached: 3,
                waiting: 0,
                exitedBy: { condition_not_met: 1 },
                failedBy: {},
              },
              {
                stepId: "mail",
                type: "send_email",
                reached: 2,
                waiting: 0,
                exitedBy: {},
                failedBy: {},
                delivery: {
                  messages: 2,
                  sent: 1,
                  delivered: 1,
                  bounced: 0,
                  complained: 1,
                  // Sent untracked: no link was rewritten, so no click rate.
                  clickTracked: 0,
                  clicks: 0,
                  humanClicks: 0,
                  openTracked: 0,
                  opens: 0,
                  humanOpens: 0,
                  rates: {
                    delivery: { count: 1, outOf: 1, of: "sent", value: 1 },
                    bounce: { count: 0, outOf: 1, of: "sent", value: 0 },
                    complaint: { count: 1, outOf: 1, of: "sent", value: 1 },
                    humanClick: { count: 0, outOf: 0, of: "clickTracked", value: null },
                    humanOpen: { count: 0, outOf: 0, of: "openTracked", value: null },
                    machineOpenShare: { count: 0, outOf: 0, of: "opens", value: null },
                  },
                  deliveryOutcomes: { problem: 1, delivered_ok: 0, pending: 0 },
                  skipped: {},
                  failed: {},
                },
              },
            ],
          },
        ],
      });
    });

    it("answers each version apart, and leaves out the runs started outside the period", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      await setUp(h, scope);
      await start(h, scope, "v1_customer");
      const v2Steps: WorkflowStep[] = [
        { id: "mail", type: "send_email", from: "team@example.test", subject: "v2", body: "Hi" },
      ];
      h.clock.advance(HOUR);
      const v2Start = h.clock.now();
      await liveWorkflow(h, scope, "trial", v2Steps);
      await start(h, scope, "v2_customer");
      h.clock.set(from + DAY);
      await start(h, scope, "after_the_period");

      const answer = await report(h, scope, "trial", from, from + DAY);
      expect(answer!.versions.map((v) => [v.version, v.runs.started])).toEqual([
        [1, 1],
        [2, 1],
      ]);
      expect(answer!.versions[1]).toMatchObject({
        version: 2,
        firstRunAt: v2Start,
        runs: { started: 1, completed: 1 },
        steps: [{ stepId: "mail", type: "send_email", reached: 1, delivery: { messages: 1 } }],
      });
      expect((await report(h, scope, "trial", from + DAY, from + 2 * DAY))!.versions).toEqual([
        expect.objectContaining({
          version: 2,
          firstRunAt: v2Start,
          runs: expect.objectContaining({ started: 1 }),
        }),
      ]);
    });

    it("never counts another workflow's runs or another project's", async () => {
      const h = harness();
      const scope = h.newProject();
      const other = h.newProject();
      const from = nextUtcDay(h);
      await setUp(h, scope);
      await liveWorkflow(h, scope, "other", FUNNEL);
      await setUp(h, other);
      await start(h, other, "elsewhere", { plan: "pro" });

      expect((await report(h, scope, "trial", from, from + DAY))!.versions).toEqual([]);
      await start(h, scope, "here", { plan: "pro" });
      const versions = (await report(h, scope, "trial", from, from + DAY))!.versions;
      expect(versions.map((v) => v.runs.started)).toEqual([1]);
    });

    it("counts a step whose ID is trigger like any other step", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      await setUp(h, scope);
      await liveWorkflow(h, scope, "named", [
        { id: "mail", type: "send_email", from: "team@example.test", subject: "Hi", body: "Hi" },
        { id: "trigger", type: "exit" },
      ]);
      await start(h, scope, "named_customer");

      const [version] = (await report(h, scope, "named", from, from + DAY))!.versions;
      expect(version!.steps).toEqual([
        expect.objectContaining({
          stepId: "mail",
          type: "send_email",
          reached: 1,
          delivery: expect.objectContaining({ messages: 1 }),
        }),
        {
          stepId: "trigger",
          type: "exit",
          reached: 1,
          waiting: 0,
          exitedBy: { exit_step: 1 },
          failedBy: {},
        },
      ]);
    });

    it("answers null for a workflow the project does not have", async () => {
      const h = harness();
      const scope = h.newProject();
      const other = h.newProject();
      await setUp(h, other);
      const from = nextUtcDay(h);
      expect(await report(h, scope, "trial", from, from + DAY)).toBeNull();
    });
  });
}
