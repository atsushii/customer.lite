// SPDX-License-Identifier: AGPL-3.0-only
import type {
  DeliveryMetrics,
  MetricsQuery,
  NormalizedProviderEvent,
  ProjectScope,
  ProviderEventType,
  SendTags,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import { approvalClient } from "./approval-client";
import type { ProjectExecutorHarness } from "./harness";
import { attempt, queuedMessages } from "./operator-alerts";

// metrics.get's figures on every target (ADR 0047): totals from the first-time
// facts, and a period's report that places each message by its cohort time,
// counted in the report's time zone, grouped and filtered by workflow, version,
// and step, and never counting another project's messages.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SUBJECT = "Your account";

interface Sent {
  id: string;
  tags: SendTags;
  providerMessageId: string;
}

let events = 0;
let providerMessages = 0;

/** Moves the clock forward to the next UTC midnight, so a test's days are its own. */
function nextUtcDay(h: ProjectExecutorHarness): number {
  const day = (Math.floor(h.clock.now() / DAY) + 1) * DAY;
  h.clock.set(day);
  return day;
}

async function metrics(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  query: Partial<MetricsQuery["report"] & { timezone: string }> = {},
): Promise<DeliveryMetrics> {
  const { timezone = "UTC", ...report } = query;
  return h.executor.execute(scope, "getMetrics", {
    timezone,
    report:
      report.from === undefined
        ? null
        : {
            from: report.from,
            to: report.to!,
            interval: report.interval ?? "none",
            groupBy: report.groupBy ?? null,
            workflowId: report.workflowId ?? null,
            version: report.version ?? null,
            stepId: report.stepId ?? null,
          },
  });
}

/** A new customer's signup, which queues (or, without an address, skips) a message of each live workflow. */
async function signup(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  customerId: string,
  email: string | null = `${customerId}@example.test`,
): Promise<string[]> {
  await h.executor.execute(scope, "upsertCustomer", { id: customerId, email });
  await h.executor.execute(scope, "ingestEvent", { customerId, name: "signup" });
  const messages = (await h.executor.execute(scope, "listMessages", { customerId, limit: 10 }))
    .items;
  return messages.map((m) => m.id);
}

async function accept(h: ProjectExecutorHarness, scope: ProjectScope, id: string): Promise<Sent> {
  const providerMessageId = `pm_metrics_${++providerMessages}`;
  const claimed = await attempt(h, scope, id, { status: "accepted", providerMessageId });
  return { id, tags: claimed.tags, providerMessageId };
}

function event(message: Sent, type: ProviderEventType): NormalizedProviderEvent {
  return {
    providerEventId: `metrics_ev_${++events}`,
    type,
    providerMessageId: message.providerMessageId,
    occurredAt: 0,
    tags: message.tags,
  };
}

const apply = (h: ProjectExecutorHarness, scope: ProjectScope, list: NormalizedProviderEvent[]) =>
  h.executor.execute(scope, "applyProviderEvents", { events: list });

/** Saves a new version of a sending workflow and makes it live. */
async function liveWorkflow(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  id: string,
  subject: string,
): Promise<void> {
  await h.executor.execute(scope, "upsertWorkflow", {
    by: { kind: "project_key", id: "key_test" },
    id,
    name: id,
    definition: {
      trigger: { type: "event", event: "signup" },
      steps: [{ id: "mail", type: "send_email", from: "team@example.test", subject, body: "Hi" }],
    },
  });
  const client = approvalClient(h, scope);
  await client.activate(id);
}

const rate = (count: number, outOf: number) => ({
  count,
  outOf,
  of: "sent",
  value: outOf === 0 ? null : count / outOf,
});

export function describeDeliveryMetrics(harness: () => ProjectExecutorHarness): void {
  describe("delivery metrics", () => {
    it("counts the delivered, bounced, and complained totals from the facts, sent or not", async () => {
      const h = harness();
      const scope = h.newProject();
      const [first, second] = await queuedMessages(h, scope, 2);
      const complained = await accept(h, scope, first!);
      const bounced = await accept(h, scope, second!);
      await apply(h, scope, [
        event(complained, "send"),
        event(complained, "delivered"),
        event(complained, "complaint"),
        event(bounced, "hard_bounce"),
      ]);

      // The delivery status of the first is `complained`; it was delivered too.
      expect(await metrics(h, scope)).toEqual({
        billableEmails: 1,
        delivered: 1,
        bounced: 1,
        complained: 1,
        timezone: "UTC",
        report: null,
      });
    });

    it("reports sent, rates over sent, one delivery outcome per sent message, and skips by reason", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      const ids = await queuedMessages(h, scope, 6);
      const accepted: Sent[] = [];
      for (const id of ids.slice(0, 5)) accepted.push(await accept(h, scope, id));
      await attempt(h, scope, ids[5]!, {
        status: "rejected",
        retryable: false,
        providerReason: "invalid_recipient",
      });
      const [delivered, bounced, pending, complained, unsent] = accepted;
      await signup(h, scope, "no_address", null);
      await apply(h, scope, [
        event(delivered!, "send"),
        event(delivered!, "delivered"),
        event(bounced!, "send"),
        event(bounced!, "hard_bounce"),
        event(pending!, "send"),
        event(pending!, "delayed"),
        event(complained!, "send"),
        event(complained!, "delivered"),
        event(complained!, "complaint"),
        // Bounced without a Send event: in the bounced total, not in the bounce rate.
        event(unsent!, "hard_bounce"),
      ]);

      const { report } = await metrics(h, scope, { from, to: from + DAY });
      expect(report).toEqual({
        from,
        to: from + DAY,
        interval: "none",
        groupBy: null,
        total: {
          messages: 7,
          sent: 4,
          delivered: 2,
          bounced: 2,
          complained: 1,
          // Sent untracked: no link was rewritten, so no click rate.
          clickTracked: 0,
          clicks: 0,
          humanClicks: 0,
          openTracked: 0,
          opens: 0,
          humanOpens: 0,
          rates: {
            delivery: rate(2, 4),
            bounce: rate(1, 4),
            complaint: rate(1, 4),
            humanClick: { count: 0, outOf: 0, of: "clickTracked", value: null },
            humanOpen: { count: 0, outOf: 0, of: "openTracked", value: null },
            machineOpenShare: { count: 0, outOf: 0, of: "opens", value: null },
          },
          deliveryOutcomes: { problem: 2, delivered_ok: 1, pending: 1 },
          skipped: { no_address: 1 },
          // The store counts stored reasons; the metrics views show them as users see them (ADR 0077).
          failed: { provider_rejected: 1 },
        },
        intervals: [],
        groups: [],
        caveats: ["opens_unreliable"],
      });
    });

    it("has no rate value out of no sent message", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      const { report } = await metrics(h, scope, { from, to: from + DAY, interval: "day" });
      expect(report?.total.rates.delivery).toEqual(rate(0, 0));
      expect(report?.intervals).toEqual([
        expect.objectContaining({ start: from, end: from + DAY, partial: false, messages: 0 }),
      ]);
    });

    it("places a message by its first claim, or its creation when never claimed", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      const [claimedLater] = await queuedMessages(h, scope, 2);
      h.clock.advance(DAY + HOUR);
      await accept(h, scope, claimedLater!);

      const { report } = await metrics(h, scope, { from, to: from + 3 * DAY, interval: "day" });
      expect(report?.intervals.map((i) => [i.date, i.messages])).toEqual([
        [new Date(from).toISOString().slice(0, 10), 1],
        [new Date(from + DAY).toISOString().slice(0, 10), 1],
        [new Date(from + 2 * DAY).toISOString().slice(0, 10), 0],
      ]);
    });

    it("counts days in the report's time zone, and marks the intervals the period cuts short", async () => {
      const h = harness();
      const scope = h.newProject();
      const midnight = nextUtcDay(h);
      // 18:00 UTC is 23:30 in Kolkata (+05:30); 19:00 UTC is 00:30 the next day there.
      h.clock.set(midnight + 18 * HOUR);
      await queuedMessages(h, scope, 1);
      h.clock.set(midnight + 19 * HOUR);
      await signup(h, scope, "late");

      const from = midnight + 12 * HOUR;
      const { timezone, report } = await metrics(h, scope, {
        from,
        to: midnight + 36 * HOUR,
        interval: "day",
        timezone: "Asia/Kolkata",
      });
      expect(timezone).toBe("Asia/Kolkata");
      expect(
        report?.intervals.map((i) => [i.start - midnight, i.end - midnight, i.partial, i.messages]),
      ).toEqual([
        [-5.5 * HOUR, 18.5 * HOUR, true, 1],
        [18.5 * HOUR, 42.5 * HOUR, true, 1],
      ]);
    });

    it("counts Monday-to-Sunday weeks in the report's time zone", async () => {
      const h = harness();
      const scope = h.newProject();
      let day = nextUtcDay(h) / DAY;
      while ((day + 3) % 7 !== 0) day += 1; // 1970-01-01 was a Thursday
      const monday = day * DAY;
      // Sunday 23:00 UTC is Monday 08:00 in Tokyo; Monday 01:00 UTC is Monday everywhere here.
      h.clock.set(monday - HOUR);
      await queuedMessages(h, scope, 1);
      h.clock.set(monday + HOUR);
      await signup(h, scope, "monday");

      const period = { from: monday - 7 * DAY, to: monday + 7 * DAY, interval: "week" as const };
      const utc = (await metrics(h, scope, period)).report;
      expect(utc?.intervals.map((i) => [i.start, i.partial, i.messages])).toEqual([
        [monday - 7 * DAY, false, 1],
        [monday, false, 1],
      ]);
      const tokyo = (await metrics(h, scope, { ...period, timezone: "Asia/Tokyo" })).report;
      expect(tokyo?.intervals.map((i) => [i.start, i.partial, i.messages])).toEqual([
        [monday - 7 * DAY - 9 * HOUR, true, 0],
        [monday - 9 * HOUR, false, 2],
        [monday + 7 * DAY - 9 * HOUR, true, 0],
      ]);
    });

    it("counts a day of 23 hours where daylight saving time starts", async () => {
      const h = harness();
      const scope = h.newProject();
      // New York moves 02:00 to 03:00 on 14 March 2027; that day is 05:00 to 04:00 UTC.
      const { report } = await metrics(h, scope, {
        from: Date.UTC(2027, 2, 13, 5),
        to: Date.UTC(2027, 2, 16, 4),
        interval: "day",
        timezone: "America/New_York",
      });
      expect(report?.intervals.map((i) => [i.date, (i.end - i.start) / HOUR])).toEqual([
        ["2027-03-13", 24],
        ["2027-03-14", 23],
        ["2027-03-15", 24],
      ]);
    });

    it("groups and filters by workflow, version, and step", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      const [v1] = await queuedMessages(h, scope, 1);
      await liveWorkflow(h, scope, "welcome", `${SUBJECT} again`);
      await liveWorkflow(h, scope, "other", "Other");
      await signup(h, scope, "second");
      await accept(h, scope, v1!);

      const to = from + DAY;
      const byWorkflow = (await metrics(h, scope, { from, to, groupBy: "workflow" })).report;
      expect(
        byWorkflow?.groups.map((g) => [g.workflowId, g.version, g.stepId, g.messages]),
      ).toEqual([
        ["other", null, null, 1],
        ["welcome", null, null, 2],
      ]);
      expect(byWorkflow?.caveats).toEqual(["opens_unreliable"]);

      const byVersion = (
        await metrics(h, scope, { from, to, groupBy: "version", workflowId: "welcome" })
      ).report;
      expect(byVersion?.groups.map((g) => [g.workflowId, g.version, g.messages])).toEqual([
        ["welcome", 1, 1],
        ["welcome", 2, 1],
      ]);
      expect(byVersion?.caveats).toEqual(["versions_not_concurrent", "opens_unreliable"]);
      expect(byVersion?.total.messages).toBe(2);

      const byStep = (await metrics(h, scope, { from, to, groupBy: "step" })).report;
      expect(byStep?.groups.map((g) => [g.workflowId, g.stepId, g.messages])).toEqual([
        ["other", "mail", 1],
        ["welcome", "mail", 2],
      ]);

      const filtered = (
        await metrics(h, scope, { from, to, workflowId: "welcome", version: 2, stepId: "mail" })
      ).report;
      expect(filtered?.total.messages).toBe(1);
    });

    it("never counts another project's messages", async () => {
      const h = harness();
      const scope = h.newProject();
      const neighbour = h.newProject();
      const from = nextUtcDay(h);
      const [ours] = await queuedMessages(h, scope, 1);
      const [theirs, alsoTheirs] = await queuedMessages(h, neighbour, 2);
      for (const [project, id] of [
        [scope, ours],
        [neighbour, theirs],
        [neighbour, alsoTheirs],
      ] as const) {
        const sent = await accept(h, project, id!);
        await apply(h, project, [event(sent, "send"), event(sent, "delivered")]);
      }

      const { delivered, report } = await metrics(h, scope, {
        from,
        to: from + DAY,
        groupBy: "workflow",
      });
      expect(delivered).toBe(1);
      expect(report?.total).toMatchObject({ messages: 1, sent: 1, delivered: 1 });
      expect(report?.groups.map((g) => g.messages)).toEqual([1]);
    });

    it("keeps its counts when provider events repeat or arrive out of order", async () => {
      const h = harness();
      const scope = h.newProject();
      const from = nextUtcDay(h);
      const [id] = await queuedMessages(h, scope, 1);
      const sent = await accept(h, scope, id!);
      const delivered = event(sent, "delivered");
      // The delivery before its Send event, then each again, one under a new provider event ID.
      await apply(h, scope, [delivered]);
      await apply(h, scope, [event(sent, "send")]);
      const query = { from, to: from + DAY };
      const first = await metrics(h, scope, query);
      expect(first.report?.total).toMatchObject({
        sent: 1,
        delivered: 1,
        deliveryOutcomes: { problem: 0, delivered_ok: 1, pending: 0 },
      });

      h.clock.advance(HOUR);
      await apply(h, scope, [delivered, event(sent, "delivered"), event(sent, "send")]);
      expect(await metrics(h, scope, query)).toEqual(first);
    });
  });
}
