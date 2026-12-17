// SPDX-License-Identifier: AGPL-3.0-only
import type {
  MessageFact,
  NormalizedProviderEvent,
  ProjectScope,
  ProviderEventType,
  SendTags,
} from "@customer-lite/core";
import { describe, expect, it } from "vitest";
import type { ProjectExecutorHarness } from "./harness";
import { attempt, queuedMessages } from "./operator-alerts";

// A message's first-time facts on every target (ADR 0047): the time we first
// applied each kind of provider event, written once, whatever order or how often
// events arrive. Reports count these, so a duplicate must not move one.

const HOUR = 60 * 60 * 1000;

const NO_FACTS: Record<MessageFact, null> = {
  acceptedAt: null,
  sentAt: null,
  deliveredAt: null,
  delayedAt: null,
  softBouncedAt: null,
  bouncedAt: null,
  complainedAt: null,
  rejectedAt: null,
  unsubscribedAt: null,
  firstClickAt: null,
  firstHumanClickAt: null,
  firstOpenAt: null,
  firstHumanOpenAt: null,
};

/** The fact each provider event reports; a rendering failure reports none. */
const FACT_OF: [ProviderEventType, MessageFact | null][] = [
  ["send", "sentAt"],
  ["delivered", "deliveredAt"],
  ["delayed", "delayedAt"],
  ["soft_bounce", "softBouncedAt"],
  ["hard_bounce", "bouncedAt"],
  ["complaint", "complainedAt"],
  ["reject", "rejectedAt"],
  ["rendering_failure", null],
];

interface Accepted {
  id: string;
  tags: SendTags;
  providerMessageId: string;
}

async function acceptedMessages(
  h: ProjectExecutorHarness,
  scope: ProjectScope,
  count = 1,
): Promise<Accepted[]> {
  const sent: Accepted[] = [];
  for (const [index, id] of (await queuedMessages(h, scope, count)).entries()) {
    const providerMessageId = `pm_${index + 1}`;
    const claimed = await attempt(h, scope, id, { status: "accepted", providerMessageId });
    sent.push({ id, tags: claimed.tags, providerMessageId });
  }
  return sent;
}

let events = 0;

function event(message: Accepted, type: ProviderEventType): NormalizedProviderEvent {
  return {
    providerEventId: `fact_ev_${++events}`,
    type,
    providerMessageId: message.providerMessageId,
    occurredAt: 0,
    tags: message.tags,
  };
}

export function describeMessageFacts(harness: () => ProjectExecutorHarness): void {
  describe("message facts", () => {
    const apply = (
      h: ProjectExecutorHarness,
      scope: ProjectScope,
      list: NormalizedProviderEvent[],
    ) => h.executor.execute(scope, "applyProviderEvents", { events: list });
    const facts = async (h: ProjectExecutorHarness, scope: ProjectScope, id: string) => {
      const message = await h.executor.execute(scope, "getMessage", { id });
      if (message === null) throw new Error(`no message ${id}`);
      return Object.fromEntries(
        (Object.keys(NO_FACTS) as MessageFact[]).map((fact) => [fact, message[fact]]),
      );
    };

    it("has no fact while queued, and only its acceptance once the provider took it", async () => {
      const h = harness();
      const scope = h.newProject();
      const [queued] = await queuedMessages(h, scope);
      expect(await facts(h, scope, queued!)).toEqual(NO_FACTS);
      h.clock.advance(1_000);
      await attempt(h, scope, queued!, { status: "accepted", providerMessageId: "pm_1" });
      expect(await facts(h, scope, queued!)).toEqual({ ...NO_FACTS, acceptedAt: h.clock.now() });
    });

    it("records the acceptance of an unknown outcome when its Send event resolves it", async () => {
      const h = harness();
      const scope = h.newProject();
      const [id] = await queuedMessages(h, scope);
      const claimed = await attempt(h, scope, id!, {
        status: "unknown",
        providerReason: "timeout",
      });
      expect(await facts(h, scope, id!)).toEqual(NO_FACTS);
      h.clock.advance(HOUR);
      await apply(h, scope, [
        event({ id: id!, tags: claimed.tags, providerMessageId: "pm_late" }, "send"),
      ]);
      expect(await facts(h, scope, id!)).toEqual({
        ...NO_FACTS,
        acceptedAt: h.clock.now(),
        sentAt: h.clock.now(),
      });
    });

    it("writes the fact of each provider event at the time it was applied, and no other", async () => {
      const h = harness();
      const scope = h.newProject();
      const acceptedAt = h.clock.now();
      const sent = await acceptedMessages(h, scope, FACT_OF.length);
      for (const [index, [type, fact]] of FACT_OF.entries()) {
        h.clock.advance(1_000);
        await apply(h, scope, [event(sent[index]!, type)]);
        expect(await facts(h, scope, sent[index]!.id), type).toEqual(
          fact === null
            ? { ...NO_FACTS, acceptedAt }
            : { ...NO_FACTS, acceptedAt, [fact]: h.clock.now() },
        );
      }
    });

    it("keeps a fact's first time when the same event is redelivered or reported again", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      const delivered = event(sent!, "delivered");
      await apply(h, scope, [event(sent!, "send"), delivered]);
      const first = await facts(h, scope, sent!.id);
      expect(first).toEqual({
        ...NO_FACTS,
        acceptedAt: h.clock.now(),
        sentAt: h.clock.now(),
        deliveredAt: h.clock.now(),
      });

      h.clock.advance(HOUR);
      // The same event again, and the same kind of event under a new provider event ID.
      expect(
        await apply(h, scope, [delivered, event(sent!, "delivered"), event(sent!, "send")]),
      ).toEqual({ applied: 2, duplicates: 1, unmatched: 0 });
      expect(await facts(h, scope, sent!.id)).toEqual(first);
    });

    it("records a delivery that is reported after a complaint, without changing the complaint", async () => {
      const h = harness();
      const scope = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      const complainedAt = h.clock.now();
      await apply(h, scope, [event(sent!, "complaint")]);
      h.clock.advance(HOUR);
      await apply(h, scope, [event(sent!, "delivered"), event(sent!, "send")]);

      expect(await facts(h, scope, sent!.id)).toEqual({
        ...NO_FACTS,
        acceptedAt: complainedAt,
        complainedAt,
        deliveredAt: complainedAt + HOUR,
        sentAt: complainedAt + HOUR,
      });
      // The delivery status keeps ADR 0034's order: the complaint still wins.
      expect(await h.executor.execute(scope, "getMessage", { id: sent!.id })).toMatchObject({
        deliveryStatus: "complained",
      });
    });

    it("records a Send event after 72 hours as sent, though it is not billed", async () => {
      const h = harness();
      const scope = h.newProject();
      const acceptedAt = h.clock.now();
      const [sent] = await acceptedMessages(h, scope);
      h.clock.advance(72 * HOUR + 1);
      await apply(h, scope, [event(sent!, "send")]);
      expect(await facts(h, scope, sent!.id)).toEqual({
        ...NO_FACTS,
        acceptedAt,
        sentAt: h.clock.now(),
      });
      expect(
        (await h.executor.execute(scope, "getMetrics", { timezone: "UTC", report: null }))
          .billableEmails,
      ).toBe(0);
    });

    it("records a late Send event of a message whose outcome stayed unknown as sent, not as accepted", async () => {
      const h = harness();
      const scope = h.newProject();
      const [id] = await queuedMessages(h, scope);
      const claimed = await attempt(h, scope, id!, {
        status: "unknown",
        providerReason: "timeout",
      });
      h.clock.advance(72 * HOUR + 1);
      await apply(h, scope, [
        event({ id: id!, tags: claimed.tags, providerMessageId: "pm_late" }, "send"),
      ]);
      expect(await facts(h, scope, id!)).toEqual({ ...NO_FACTS, sentAt: h.clock.now() });
      expect(await h.executor.execute(scope, "getMessage", { id: id! })).toMatchObject({
        state: "unknown",
        providerMessageId: "pm_late",
      });
    });

    it("records a late Send event of a message already failed as outcome_unknown as sent, and leaves it failed", async () => {
      const h = harness();
      const scope = h.newProject();
      const [id] = await queuedMessages(h, scope);
      const claimed = await attempt(h, scope, id!, {
        status: "unknown",
        providerReason: "timeout",
      });
      h.clock.advance(72 * HOUR);
      await h.fireWake(scope);
      h.clock.advance(HOUR);
      await apply(h, scope, [
        event({ id: id!, tags: claimed.tags, providerMessageId: "pm_late" }, "send"),
      ]);
      expect(await facts(h, scope, id!)).toEqual({ ...NO_FACTS, sentAt: h.clock.now() });
      expect(await h.executor.execute(scope, "getMessage", { id: id! })).toMatchObject({
        state: "failed",
        reason: "outcome_unknown",
      });
    });

    it("keeps the time of the first claim, the cohort time of reports, when a retry claims again", async () => {
      const h = harness();
      const scope = h.newProject();
      const [id] = await queuedMessages(h, scope);
      const firstClaimedAt = h.clock.now();
      await attempt(h, scope, id!, {
        status: "rejected",
        retryable: true,
        providerReason: "throttled",
      });
      h.clock.advance(HOUR);
      await attempt(h, scope, id!, { status: "accepted", providerMessageId: "pm_retry" });
      expect(await h.executor.execute(scope, "getMessage", { id: id! })).toMatchObject({
        state: "accepted",
        attemptCount: 2,
        firstAttemptedAt: firstClaimedAt,
        attemptedAt: firstClaimedAt + HOUR,
        acceptedAt: firstClaimedAt + HOUR,
      });
    });

    it("writes no fact for an event applied in another project", async () => {
      const h = harness();
      const scope = h.newProject();
      const other = h.newProject();
      const [sent] = await acceptedMessages(h, scope);
      const [theirs] = await acceptedMessages(h, other);
      // Both projects have a message with these IDs' shape; the tags name `scope`.
      expect(await apply(h, other, [event(sent!, "delivered"), event(sent!, "send")])).toEqual({
        applied: 0,
        duplicates: 0,
        unmatched: 2,
      });
      const acceptedOnly = { ...NO_FACTS, acceptedAt: h.clock.now() };
      expect(await facts(h, scope, sent!.id)).toEqual(acceptedOnly);
      expect(await facts(h, other, theirs!.id)).toEqual(acceptedOnly);
    });
  });
}
