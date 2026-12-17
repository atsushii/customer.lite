// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ClaimSendResult,
  ClickJob,
  EngagementWindows,
  OpenJob,
  ProjectScope,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import type { ProjectExecutorHarness } from "./harness";
import { attempt, queuedMessages } from "./operator-alerts";

// Recorded clicks and opens on every target (ADR 0046, ADR 0047): the store
// applies each once per event ID, only to a stored message of its own project,
// with its own timing rules, and writes the first-time click and open facts once.

const WINDOWS: EngagementWindows = { prefetchMs: 60_000, burstMs: 2_000 };
const MAX_RECORDS = 3;
const MINUTE = 60_000;

let events = 0;

/** A message accepted by the provider's response, and so a message whose links could be clicked. */
async function acceptedMessage(h: ProjectExecutorHarness, scope: ProjectScope): Promise<string> {
  return (await accepted(h, scope)).id;
}

async function accepted(h: ProjectExecutorHarness, scope: ProjectScope) {
  const [id] = await queuedMessages(h, scope);
  const providerMessageId = `pm_${id}`;
  const claimed = await attempt(h, scope, id!, { status: "accepted", providerMessageId });
  return { id: id!, tags: claimed.tags, providerMessageId };
}

/** Sends the message, with its links rewritten and the pixel added or not, and applies its Send event. */
async function sent(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  id: string,
  tracked: boolean,
  trackedOpens = false,
) {
  const claimed: ClaimSendResult = await h.executor.execute(scope, "claimSend", {
    messageId: id,
    provider: "fake",
  });
  if (claimed.status !== "claimed") throw new Error("not claimed");
  const providerMessageId = `pm_${id}`;
  await h.executor.execute(scope, "recordOutcome", {
    messageId: id,
    attemptId: claimed.tags.attemptId,
    tracked: { clicks: tracked, opens: trackedOpens },
    result: { status: "accepted", providerMessageId },
  });
  await h.executor.execute(scope, "applyProviderEvents", {
    events: [
      {
        providerEventId: `send_${id}`,
        type: "send",
        providerMessageId,
        occurredAt: 0,
        tags: claimed.tags,
      },
    ],
  });
}

function click(scope: ProjectScope, messageId: string, extra: Partial<ClickJob> = {}): ClickJob {
  return {
    v: 1,
    kind: "click",
    eventId: `evt_${++events}`,
    projectId: scope.projectId,
    messageId,
    linkIndex: 0,
    at: 0,
    class: "direct",
    reason: null,
    classifierVersion: "test-1",
    ...extra,
  };
}

function opened(scope: ProjectScope, messageId: string, extra: Partial<OpenJob> = {}): OpenJob {
  return {
    v: 1,
    kind: "open",
    eventId: `evt_${++events}`,
    projectId: scope.projectId,
    messageId,
    at: 0,
    class: "direct",
    reason: null,
    classifierVersion: "test-1",
    ...extra,
  };
}

export function describeEngagementRecording(harness: () => ProjectExecutorHarness): void {
  describe("recorded clicks and opens", () => {
    const record = (h: ProjectExecutorHarness, scope: ProjectScope, jobs: (ClickJob | OpenJob)[]) =>
      h.executor.execute(scope, "recordEngagements", {
        jobs,
        windows: WINDOWS,
        maxRecordsPerMessage: MAX_RECORDS,
      });
    const message = async (h: ProjectExecutorHarness, scope: ProjectScope, id: string) =>
      (await h.executor.execute(scope, "getMessage", { id }))!;
    const engagements = (h: ProjectExecutorHarness, scope: ProjectScope, messageId: string) =>
      h.executor.execute(scope, "listEngagements", { messageId });

    it("writes the first click and the first human click once, at the click's time, and marks the message tracked", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const accepted = h.clock.now();
      expect((await message(h, scope, id)).trackedClicks).toBe(false);

      const first = accepted + 5 * MINUTE;
      h.clock.set(first + 1_000);
      expect(await record(h, scope, [click(scope, id, { at: first })])).toEqual({
        applied: 1,
        duplicates: 0,
        unmatched: 0,
        capped: 0,
        closed: 0,
      });
      await record(h, scope, [click(scope, id, { at: first + MINUTE, linkIndex: 1 })]);

      expect(await message(h, scope, id)).toMatchObject({
        firstClickAt: first,
        firstHumanClickAt: first,
        trackedClicks: true,
      });
      expect(await engagements(h, scope, id)).toEqual([
        expect.objectContaining({
          kind: "click",
          linkIndex: 0,
          at: first,
          class: "direct",
          reason: null,
        }),
        expect.objectContaining({ linkIndex: 1, at: first + MINUTE, classifierVersion: "test-1" }),
      ]);
    });

    it("applies a click once per event ID, however often the queue delivers it", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const job = click(scope, id, { at: h.clock.now() + 5 * MINUTE });
      await record(h, scope, [job]);
      expect(await record(h, scope, [job, job])).toEqual({
        applied: 0,
        duplicates: 2,
        unmatched: 0,
        capped: 0,
        closed: 0,
      });
      expect(await engagements(h, scope, id)).toHaveLength(1);
    });

    it("writes nothing for a click of another project or of a message it does not hold", async () => {
      const h = harness();
      const scope = h.newProject();
      const other = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      expect(
        await record(h, other, [
          click(scope, id, { at }),
          click(other, id, { at }),
          click(other, "msg_missing", { at }),
        ]),
      ).toEqual({ applied: 0, duplicates: 0, unmatched: 3, capped: 0, closed: 0 });
      expect(await engagements(h, other, id)).toEqual([]);
      expect(await engagements(h, scope, id)).toEqual([]);
      expect((await message(h, scope, id)).firstClickAt).toBeNull();
    });

    it("keeps a machine's click out of the first human click", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      await record(h, scope, [click(scope, id, { at, class: "machine", reason: "scanner" })]);
      expect(await message(h, scope, id)).toMatchObject({
        firstClickAt: at,
        firstHumanClickAt: null,
      });
      expect(await engagements(h, scope, id)).toEqual([
        expect.objectContaining({ class: "machine", reason: "scanner" }),
      ]);
    });

    it("takes a click within the prefetch window after acceptance for a machine's", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 10_000;
      await record(h, scope, [click(scope, id, { at })]);
      expect(await engagements(h, scope, id)).toEqual([
        expect.objectContaining({ class: "machine", reason: "prefetch" }),
      ]);
      expect((await message(h, scope, id)).firstHumanClickAt).toBeNull();
    });

    it("takes a click on another link within the burst window for a machine's, and keeps the earlier click's class", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      await record(h, scope, [click(scope, id, { at, linkIndex: 0 })]);
      await record(h, scope, [click(scope, id, { at: at + 1_000, linkIndex: 1 })]);
      expect((await engagements(h, scope, id)).map((e) => [e.class, e.reason])).toEqual([
        ["direct", null],
        ["machine", "burst"],
      ]);
    });

    it("takes a click on another link within the burst window for a machine's, whichever arrives first", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      await record(h, scope, [click(scope, id, { at: at + 1_000, linkIndex: 1 })]);
      await record(h, scope, [click(scope, id, { at, linkIndex: 0 })]);
      expect(
        (await engagements(h, scope, id)).map((e) => [e.linkIndex, e.class, e.reason]),
      ).toEqual([
        [0, "machine", "burst"],
        [1, "direct", null],
      ]);
      // Facts are written by the first click applied and never moved.
      expect(await message(h, scope, id)).toMatchObject({
        firstClickAt: at + 1_000,
        firstHumanClickAt: at + 1_000,
      });
    });

    it("applies the clicks of one batch in the order they happened", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      await record(h, scope, [
        click(scope, id, { at: at + 1_000, linkIndex: 1 }),
        click(scope, id, { at, linkIndex: 0 }),
      ]);
      expect(
        (await engagements(h, scope, id)).map((e) => [e.linkIndex, e.class, e.reason]),
      ).toEqual([
        [0, "direct", null],
        [1, "machine", "burst"],
      ]);
      expect(await message(h, scope, id)).toMatchObject({
        firstClickAt: at,
        firstHumanClickAt: at,
      });
    });

    it("takes a click on a message that bounced for a machine's, even after a complaint", async () => {
      const h = harness();
      const scope = h.newProject();
      const bounced = await accepted(h, scope);
      await h.executor.execute(scope, "applyProviderEvents", {
        events: (["hard_bounce", "complaint"] as const).map((type) => ({
          providerEventId: `${type}_${bounced.id}`,
          type,
          providerMessageId: bounced.providerMessageId,
          occurredAt: 0,
          tags: bounced.tags,
        })),
      });
      expect(await message(h, scope, bounced.id)).toMatchObject({ deliveryStatus: "complained" });
      await record(h, scope, [click(scope, bounced.id, { at: h.clock.now() + 5 * MINUTE })]);
      expect(await engagements(h, scope, bounced.id)).toEqual([
        expect.objectContaining({ class: "machine", reason: "bounced" }),
      ]);
    });

    it("keeps at most the maximum of recorded clicks per message, and counts the rest", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      const jobs = [0, 1, 2, 3, 4].map((i) => click(scope, id, { at: at + i * MINUTE }));
      expect(await record(h, scope, jobs)).toEqual({
        applied: MAX_RECORDS,
        duplicates: 0,
        unmatched: 0,
        capped: 2,
        closed: 0,
      });
      expect(await engagements(h, scope, id)).toHaveLength(MAX_RECORDS);
      expect((await message(h, scope, id)).firstClickAt).toBe(at);
    });

    it("stores no machine click past the cap while no person has clicked", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      const scanner = (i: number) =>
        click(scope, id, { at: at + i * MINUTE, class: "machine", reason: "scanner" });
      await record(h, scope, [0, 1, 2].map(scanner));
      expect(await record(h, scope, [3, 4].map(scanner))).toMatchObject({ applied: 0, capped: 2 });
      expect(await engagements(h, scope, id)).toHaveLength(MAX_RECORDS);
      expect((await message(h, scope, id)).firstHumanClickAt).toBeNull();
    });

    it("still writes the first human click once the message keeps the most clicks", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      const scanned = [0, 1, 2].map((i) =>
        click(scope, id, { at: at + i * MINUTE, class: "machine", reason: "scanner" }),
      );
      const person = click(scope, id, { at: at + 10 * MINUTE });
      // The click that writes a fact is stored past the cap, so the records show it.
      expect(await record(h, scope, [...scanned, person])).toMatchObject({ applied: 4, capped: 0 });
      expect((await engagements(h, scope, id)).map((e) => e.class)).toEqual([
        "machine",
        "machine",
        "machine",
        "direct",
      ]);
      // Redelivered to a full message whose facts are written, it changes nothing.
      expect(await record(h, scope, [person])).toMatchObject({ applied: 0, capped: 1 });
      expect(await engagements(h, scope, id)).toHaveLength(MAX_RECORDS + 1);
      expect(await message(h, scope, id)).toMatchObject({
        firstClickAt: at,
        firstHumanClickAt: at + 10 * MINUTE,
      });
    });

    it("counts clicks in reports among the sent messages whose links were rewritten", async () => {
      const h = harness();
      const scope = h.newProject();
      const start = h.clock.now();
      const [clicked, unclicked, untracked, scanned, unsent] = await queuedMessages(h, scope, 5);
      // Accepted and clicked, so tracked, but with no Send event: not sent, so not counted.
      await attempt(h, scope, unsent!, { status: "accepted", providerMessageId: `pm_${unsent}` });
      await sent(h, scope, clicked!, true);
      await sent(h, scope, unclicked!, true);
      await sent(h, scope, untracked!, false);
      await sent(h, scope, scanned!, true);
      const at = h.clock.now() + 5 * MINUTE;
      await record(h, scope, [
        click(scope, clicked!, { at }),
        click(scope, scanned!, { at, class: "machine", reason: "scanner" }),
        click(scope, unsent!, { at }),
      ]);
      const listed = await h.executor.execute(scope, "listMessages", {
        fact: ["sentAt", "trackedClicks", "firstHumanClickAt"],
        period: { from: start, to: at + MINUTE },
        limit: 10,
      });
      expect(listed.items.map((row) => row.id)).toEqual([clicked]);
      expect((await message(h, scope, unsent!)).trackedClicks).toBe(true);

      const { report } = await h.executor.execute(scope, "getMetrics", {
        timezone: "UTC",
        report: {
          from: start,
          to: at + MINUTE,
          interval: "none",
          groupBy: null,
          workflowId: null,
          version: null,
          stepId: null,
        },
      });
      expect(report!.total).toMatchObject({
        sent: 4,
        clickTracked: 3,
        clicks: 2,
        humanClicks: 1,
        rates: { humanClick: { count: 1, outOf: 3, of: "clickTracked", value: 1 / 3 } },
      });
    });

    it("writes the first open and the first human open once, at the open's time, and marks the message tracked", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      expect((await message(h, scope, id)).trackedOpens).toBe(false);
      await record(h, scope, [opened(scope, id, { at, class: "machine", reason: "apple_mpp" })]);
      await record(h, scope, [opened(scope, id, { at: at + MINUTE })]);
      await record(h, scope, [opened(scope, id, { at: at + 2 * MINUTE })]);

      expect(await message(h, scope, id)).toMatchObject({
        firstOpenAt: at,
        firstHumanOpenAt: at + MINUTE,
        trackedOpens: true,
        // An open is no click.
        firstClickAt: null,
        trackedClicks: false,
      });
      expect(await engagements(h, scope, id)).toEqual([
        expect.objectContaining({
          kind: "open",
          linkIndex: null,
          class: "machine",
          reason: "apple_mpp",
        }),
        expect.objectContaining({
          kind: "open",
          linkIndex: null,
          at: at + MINUTE,
          class: "direct",
        }),
        expect.objectContaining({ kind: "open", at: at + 2 * MINUTE }),
      ]);
    });

    it("applies an open once per event ID, and lists a message's opens and clicks in time order", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      const open = opened(scope, id, { at });
      await record(h, scope, [open, click(scope, id, { at: at + MINUTE })]);
      expect(await record(h, scope, [open])).toMatchObject({ applied: 0, duplicates: 1 });
      expect((await engagements(h, scope, id)).map((e) => e.kind)).toEqual(["open", "click"]);
    });

    it("writes nothing for an open of another project", async () => {
      const h = harness();
      const scope = h.newProject();
      const other = h.newProject();
      const id = await acceptedMessage(h, scope);
      expect(
        await record(h, other, [opened(scope, id, { at: h.clock.now() + 5 * MINUTE })]),
      ).toMatchObject({ applied: 0, unmatched: 1 });
      expect((await message(h, scope, id)).firstOpenAt).toBeNull();
    });

    it("takes an open within the prefetch window, or of a bounced message, for a machine's, but never for a burst", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const now = h.clock.now();
      await record(h, scope, [opened(scope, id, { at: now + 10_000 })]);
      // A click just before is no burst for an open.
      await record(h, scope, [
        click(scope, id, { at: now + 5 * MINUTE }),
        opened(scope, id, { at: now + 5 * MINUTE + 500 }),
      ]);
      expect((await engagements(h, scope, id)).map((e) => [e.kind, e.class, e.reason])).toEqual([
        ["open", "machine", "prefetch"],
        ["click", "direct", null],
        ["open", "direct", null],
      ]);

      // Another project: the harness gives one accepted message each.
      const other = h.newProject();
      const bounced = await accepted(h, other);
      await h.executor.execute(other, "applyProviderEvents", {
        events: [
          {
            providerEventId: `hard_bounce_${bounced.id}`,
            type: "hard_bounce",
            providerMessageId: bounced.providerMessageId,
            occurredAt: 0,
            tags: bounced.tags,
          },
        ],
      });
      await record(h, other, [opened(other, bounced.id, { at: h.clock.now() + 5 * MINUTE })]);
      expect(await engagements(h, other, bounced.id)).toEqual([
        expect.objectContaining({ class: "machine", reason: "bounced" }),
      ]);
    });

    it("caps opens and clicks apart, so a message's opens never crowd out its clicks", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      const at = h.clock.now() + 5 * MINUTE;
      const opens = [0, 1, 2, 3].map((i) => opened(scope, id, { at: at + i * MINUTE }));
      expect(await record(h, scope, opens)).toMatchObject({ applied: MAX_RECORDS, capped: 1 });
      const clicks = [0, 1, 2].map((i) => click(scope, id, { at: at + 10 * MINUTE + i * MINUTE }));
      expect(await record(h, scope, clicks)).toMatchObject({ applied: MAX_RECORDS, capped: 0 });
    });

    it("records nothing in a closed workspace's store, and counts what it dropped (ADR 0064)", async () => {
      const h = harness();
      const scope = h.newProject();
      const id = await acceptedMessage(h, scope);
      await h.executor.execute(scope, "replaceSenderReplica", {
        version: 1_000,
        providerTenant: null,
        providerRegion: null,
        verifiedDomains: [],
        workspaceState: "closed",
      });
      const at = h.clock.now() + 5 * MINUTE;
      expect(await record(h, scope, [click(scope, id, { at }), opened(scope, id, { at })])).toEqual(
        { applied: 0, duplicates: 0, unmatched: 0, capped: 0, closed: 2 },
      );
      expect(await engagements(h, scope, id)).toEqual([]);
      expect(await message(h, scope, id)).toMatchObject({ firstClickAt: null, firstOpenAt: null });
    });

    it("counts opens in reports among the sent messages that went out with the pixel", async () => {
      const h = harness();
      const scope = h.newProject();
      const start = h.clock.now();
      const [read, unread, untracked, proxied] = await queuedMessages(h, scope, 4);
      await sent(h, scope, read!, false, true);
      await sent(h, scope, unread!, false, true);
      await sent(h, scope, untracked!, false, false);
      await sent(h, scope, proxied!, false, true);
      expect((await message(h, scope, read!)).trackedOpens).toBe(true);
      expect((await message(h, scope, untracked!)).trackedOpens).toBe(false);
      const at = h.clock.now() + 5 * MINUTE;
      await record(h, scope, [
        opened(scope, read!, { at }),
        opened(scope, proxied!, { at, class: "machine", reason: "apple_mpp" }),
      ]);

      const listed = await h.executor.execute(scope, "listMessages", {
        fact: ["sentAt", "trackedOpens", "firstHumanOpenAt"],
        period: { from: start, to: at + MINUTE },
        limit: 10,
      });
      expect(listed.items.map((row) => row.id)).toEqual([read]);
      const { report } = await h.executor.execute(scope, "getMetrics", {
        timezone: "UTC",
        report: {
          from: start,
          to: at + MINUTE,
          interval: "none",
          groupBy: null,
          workflowId: null,
          version: null,
          stepId: null,
        },
      });
      expect(report!.total).toMatchObject({
        sent: 4,
        openTracked: 3,
        opens: 2,
        humanOpens: 1,
        rates: {
          humanOpen: { count: 1, outOf: 3, of: "openTracked", value: 1 / 3 },
          machineOpenShare: { count: 1, outOf: 2, of: "opens", value: 1 / 2 },
        },
      });
      expect(report!.caveats).toContain("opens_unreliable");
    });
  });
}
