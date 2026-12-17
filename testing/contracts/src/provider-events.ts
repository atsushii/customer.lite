// SPDX-License-Identifier: AGPL-3.0-only
import type {
  DeliveryStatus,
  NormalizedProviderEvent,
  ProjectScope,
  ProviderEventType,
  SendTags,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import type { ProjectExecutorHarness } from "./harness";
import { alertsOf, attempt, queuedMessages } from "./operator-alerts";

// Provider events on every target (ADR 0034): what each normalized event does to
// the message's delivery status, the workspace suppression list, the usage
// ledger, and operator alerts, whatever order or how often they arrive.

const HOUR = 60 * 60 * 1000;

/** A message accepted by the provider's response, and the tags of its attempt. */
async function acceptedMessages(h: ProjectExecutorHarness, scope: ProjectScope, count = 1) {
  const ids = await queuedMessages(h, scope, count);
  const sent: { id: string; tags: SendTags; providerMessageId: string; address: string }[] = [];
  for (const [index, id] of ids.entries()) {
    const providerMessageId = `pm_${index + 1}`;
    const claimed = await attempt(h, scope, id, { status: "accepted", providerMessageId });
    sent.push({ id, tags: claimed.tags, providerMessageId, address: `c${index + 1}@example.test` });
  }
  return sent;
}

let events = 0;

function event(
  message: { tags: SendTags; providerMessageId: string },
  type: ProviderEventType,
  extra: Partial<NormalizedProviderEvent> = {},
): NormalizedProviderEvent {
  return {
    providerEventId: `ev_${++events}`,
    type,
    providerMessageId: message.providerMessageId,
    occurredAt: 0,
    tags: message.tags,
    ...extra,
  };
}

/** The event type that reports each delivery status, in ADR 0034's order. */
const REPORTED_BY: Record<DeliveryStatus, ProviderEventType> = {
  delayed: "delayed",
  soft_bounced: "soft_bounce",
  delivered: "delivered",
  content_rejected: "reject",
  bounced: "hard_bounce",
  complained: "complaint",
};
const ORDER = Object.keys(REPORTED_BY) as DeliveryStatus[];

export function describeProviderEvents(harness: () => ProjectExecutorHarness): void {
  describe("provider events", () => {
    const apply = (
      h: ProjectExecutorHarness,
      scope: ProjectScope,
      list: NormalizedProviderEvent[],
    ) => h.executor.execute(scope, "applyProviderEvents", { events: list });
    const message = (h: ProjectExecutorHarness, scope: ProjectScope, id: string) =>
      h.executor.execute(scope, "getMessage", { id });
    const suppressed = (h: ProjectExecutorHarness, scope: ProjectScope, address: string) =>
      h.executor.execute(scope, "contractIsSuppressed", { address });
    const billable = async (h: ProjectExecutorHarness, scope: ProjectScope) =>
      (await h.executor.execute(scope, "getMetrics", { timezone: "UTC", report: null }))
        .billableEmails;

    it("suppresses the address on a hard bounce and a complaint, never on a soft bounce or a reject", async () => {
      const h = harness();
      const scope = h.newProject();
      const [hard, complaint, soft, reject] = await acceptedMessages(h, scope, 4);
      await apply(h, scope, [
        event(hard!, "hard_bounce"),
        event(complaint!, "complaint"),
        event(soft!, "soft_bounce"),
        event(reject!, "reject"),
      ]);
      expect(await suppressed(h, scope, hard!.address)).toBe(true);
      expect(await suppressed(h, scope, complaint!.address)).toBe(true);
      expect(await suppressed(h, scope, soft!.address)).toBe(false);
      expect(await suppressed(h, scope, reject!.address)).toBe(false);
      expect(await message(h, scope, soft!.id)).toMatchObject({ deliveryStatus: "soft_bounced" });
      expect(await message(h, scope, reject!.id)).toMatchObject({
        deliveryStatus: "content_rejected",
      });
    });

    it("suppresses and reverses the charge on a bounce from the tenant's suppression list", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      await apply(h, scope, [event(sent!, "send")]);
      expect(await billable(h, scope)).toBe(1);

      await apply(h, scope, [event(sent!, "hard_bounce", { suppressionList: "tenant" })]);
      expect(await billable(h, scope)).toBe(0);
      expect(await suppressed(h, scope, sent!.address)).toBe(true);
      expect(await message(h, scope, sent!.id)).toMatchObject({ deliveryStatus: "bounced" });
      expect(await alertsOf(h, scope)).toEqual([]);
    });

    it("reverses the charge and alerts once on a bounce from the account's suppression list, without suppressing", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      await apply(h, scope, [event(sent!, "send")]);

      // SES may publish one bounce twice, under different event IDs.
      const bounce = { suppressionList: "account" } as const;
      expect(
        await apply(h, scope, [
          event(sent!, "hard_bounce", bounce),
          event(sent!, "hard_bounce", bounce),
        ]),
      ).toEqual({ applied: 2, duplicates: 0, unmatched: 0 });
      expect(await billable(h, scope)).toBe(0);
      expect(await suppressed(h, scope, sent!.address)).toBe(false);
      expect(await message(h, scope, sent!.id)).toMatchObject({ deliveryStatus: "bounced" });
      const occurrences = await alertsOf(h, scope);
      expect(
        occurrences.map((o) => [o.messageId, o.incident.condition, o.incident.provider]),
      ).toEqual([[sent!.id, "bounced:account_suppression_list", "fake"]]);
      expect(JSON.stringify(occurrences)).not.toContain("@");
    });

    it("reverses the charge of a reject and of a bounce from the provider's global list, alerting neither", async () => {
      const h = harness();
      const scope = h.newProject();
      const [rejected, global] = await acceptedMessages(h, scope, 2);
      await apply(h, scope, [event(rejected!, "send"), event(global!, "send")]);
      expect(await billable(h, scope)).toBe(2);
      await apply(h, scope, [
        event(rejected!, "reject"),
        event(global!, "hard_bounce", { suppressionList: "global" }),
      ]);
      expect(await billable(h, scope)).toBe(0);
      // A reject does not suppress; a global-list bounce suppresses like any hard bounce.
      expect(await suppressed(h, scope, rejected!.address)).toBe(false);
      expect(await suppressed(h, scope, global!.address)).toBe(true);
      expect(await alertsOf(h, scope)).toEqual([]);
    });

    it("neither reverses the charge nor alerts on a plain hard bounce", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      await apply(h, scope, [event(sent!, "send"), event(sent!, "hard_bounce")]);
      expect(await billable(h, scope)).toBe(1);
      expect(await alertsOf(h, scope)).toEqual([]);
    });

    it("reverses only a charge: a suppression-list bounce before its Send event bills nothing, never less", async () => {
      const h = harness();
      const scope = h.newProject();
      const [first, second] = await acceptedMessages(h, scope, 2);
      await apply(h, scope, [event(first!, "send")]);
      await apply(h, scope, [event(second!, "hard_bounce", { suppressionList: "tenant" })]);
      expect(await billable(h, scope)).toBe(1);
      await apply(h, scope, [event(second!, "send")]);
      expect(await billable(h, scope)).toBe(1);
    });

    it("keeps a delivery over a transient bounce in either order, and lets a later permanent bounce win", async () => {
      const h = harness();
      const scope = h.newProject();
      const [softFirst, deliveredFirst, bouncedAfter] = await acceptedMessages(h, scope, 3);
      await apply(h, scope, [event(softFirst!, "soft_bounce"), event(softFirst!, "delivered")]);
      await apply(h, scope, [
        event(deliveredFirst!, "delivered"),
        event(deliveredFirst!, "soft_bounce"),
      ]);
      await apply(h, scope, [
        event(bouncedAfter!, "delivered"),
        event(bouncedAfter!, "hard_bounce"),
      ]);
      expect((await message(h, scope, softFirst!.id))?.deliveryStatus).toBe("delivered");
      expect((await message(h, scope, deliveredFirst!.id))?.deliveryStatus).toBe("delivered");
      expect((await message(h, scope, bouncedAfter!.id))?.deliveryStatus).toBe("bounced");
    });

    it("never moves the delivery status backwards in ADR 0034's order", async () => {
      const h = harness();
      const scope = h.newProject();
      const sent = await acceptedMessages(h, scope, ORDER.length + 1);
      // Each status first, then every status ranked below it: it stays.
      for (const [rank, status] of ORDER.entries()) {
        const target = sent[rank]!;
        await apply(h, scope, [event(target, REPORTED_BY[status])]);
        for (const lower of ORDER.slice(0, rank).reverse()) {
          await apply(h, scope, [event(target, REPORTED_BY[lower])]);
        }
        expect((await message(h, scope, target.id))?.deliveryStatus).toBe(status);
      }
      // In rank order, each status replaces the one before it.
      const ascending = sent[ORDER.length]!;
      for (const status of ORDER) {
        await apply(h, scope, [event(ascending, REPORTED_BY[status])]);
        expect((await message(h, scope, ascending.id))?.deliveryStatus).toBe(status);
      }
    });

    it("records a rendering failure without changing the message", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      const before = await message(h, scope, sent!.id);
      expect(await apply(h, scope, [event(sent!, "rendering_failure")])).toEqual({
        applied: 1,
        duplicates: 0,
        unmatched: 0,
      });
      expect(await message(h, scope, sent!.id)).toEqual(before);
    });

    it("alerts a Send event that arrives after 72 hours, and does not bill it", async () => {
      const h = harness();
      const scope = h.newProject();
      const acceptedAt = h.clock.now();
      const [sent] = await acceptedMessages(h, scope);
      await apply(h, scope, [event(sent!, "delivered")]);
      h.clock.set(acceptedAt + 72 * HOUR + 1);
      await apply(h, scope, [event(sent!, "send")]);
      expect(await billable(h, scope)).toBe(0);
      expect(
        (await alertsOf(h, scope))
          .filter((o) => o.incident.condition === "accepted:late")
          .map((o) => [o.messageId, o.incident.provider]),
      ).toEqual([[sent!.id, "fake"]]);
    });

    it("clears the 72-hour deadline with a Send event that arrives after the Send event window", async () => {
      const h = harness();
      const scope = h.newProject();
      const acceptedAt = h.clock.now();
      const [sent] = await acceptedMessages(h, scope);
      h.clock.set(acceptedAt + HOUR);
      await h.fireWake(scope);
      expect(await message(h, scope, sent!.id)).toMatchObject({
        deadlineAt: acceptedAt + 72 * HOUR,
      });
      expect((await alertsOf(h, scope)).map((o) => o.incident.condition)).toEqual([
        "accepted:send_event_missing",
      ]);

      h.clock.set(acceptedAt + 2 * HOUR);
      await apply(h, scope, [event(sent!, "send")]);
      expect(await message(h, scope, sent!.id)).toMatchObject({
        state: "accepted",
        deadlineAt: null,
      });
      expect(await billable(h, scope)).toBe(1);
      h.clock.set(acceptedAt + 72 * HOUR);
      await h.fireWake(scope);
      expect(await alertsOf(h, scope)).toHaveLength(1);
    });
  });
}
