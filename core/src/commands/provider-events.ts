// SPDX-License-Identifier: AGPL-3.0-only
import { UNKNOWN_OUTCOME_WINDOW_MS } from "../engine/run";
import type { NormalizedProviderEvent, ProjectCommand } from "../ports";
import type { ProviderEventFact } from "../messages/facts";
import type { DeliveryStatus } from "../records";
import { outboxAlert } from "../messages/alerts";
import { produceMessageEvent } from "../messages/events";
import type { MessageEventType } from "../webhooks/event-types";
import { outranksDeliveryStatus } from "../messages/states";
import { settleReservation } from "../messages/reservations";
import {
  logLateSend,
  transitionMessage,
  updateMessage,
  type MessageChange,
} from "../messages/transitions";

export interface ApplyProviderEventsResult {
  applied: number;
  duplicates: number;
  /** Events whose tags do not match a stored message and attempt; dropped, never written. */
  unmatched: number;
}

/** The delivery status each event type reports (ADR 0034); `send` and `rendering_failure` report none. */
const DELIVERY_STATUS: Partial<Record<NormalizedProviderEvent["type"], DeliveryStatus>> = {
  delayed: "delayed",
  delivered: "delivered",
  soft_bounce: "soft_bounced",
  reject: "content_rejected",
  hard_bounce: "bounced",
  complaint: "complained",
};

/** The first-time fact each event type reports (ADR 0047); `rendering_failure` reports none. */
const FACT: Partial<Record<NormalizedProviderEvent["type"], ProviderEventFact>> = {
  send: "sentAt",
  delivered: "deliveredAt",
  delayed: "delayedAt",
  soft_bounce: "softBouncedAt",
  hard_bounce: "bouncedAt",
  complaint: "complainedAt",
  reject: "rejectedAt",
};

/** The message event each provider event type produces (ADR 0059); `rendering_failure` produces none yet. */
const MESSAGE_EVENT: Partial<Record<NormalizedProviderEvent["type"], MessageEventType>> = {
  send: "message.sent",
  delivered: "message.delivered",
  delayed: "message.delayed",
  soft_bounce: "message.soft_bounced",
  hard_bounce: "message.bounced",
  complaint: "message.complained",
  reject: "message.content_rejected",
};

/**
 * Applies provider events for one project. Each event is confirmed against the
 * stored message row (message ID, attempt ID, provider message ID) before any
 * write, and deduplicated by provider event ID; the ledger holds at most one
 * charge per message, so duplicates and replays cannot inflate metrics
 * (ADR 0012). Late and out-of-order events never regress state. The first
 * event of each kind sets the message's fact for it, at the time it is applied
 * here; later ones of that kind leave the fact as it is (ADR 0047).
 */
export const applyProviderEvents: ProjectCommand<
  { events: NormalizedProviderEvent[] },
  ApplyProviderEventsResult
> = async (tx, input, env) => {
  const result: ApplyProviderEventsResult = { applied: 0, duplicates: 0, unmatched: 0 };
  const now = env.clock.now();

  for (const event of input.events) {
    let message = await tx.messages.get(event.tags.messageId);
    if (
      message === null ||
      event.tags.projectId !== env.scope.projectId ||
      message.attemptId !== event.tags.attemptId ||
      (message.providerMessageId !== null && message.providerMessageId !== event.providerMessageId)
    ) {
      result.unmatched += 1;
      continue;
    }
    const fresh = await tx.providerEvents.insertIfAbsent({
      providerEventId: event.providerEventId,
      messageId: message.id,
      type: event.type,
      receivedAt: now,
    });
    if (!fresh) {
      result.duplicates += 1;
      continue;
    }
    result.applied += 1;

    // What the event itself says about the message, written once.
    const change: MessageChange = {};
    if (message.providerMessageId === null) change.providerMessageId = event.providerMessageId;
    const fact = FACT[event.type];
    const first = fact !== undefined && message[fact] === null;
    if (first) change[fact] = now;
    const status = DELIVERY_STATUS[event.type];
    if (status !== undefined && outranksDeliveryStatus(status, message.deliveryStatus)) {
      change.deliveryStatus = status;
    }
    // One billing rule (ADR 0012): a Send event within 72 hours of the attempt bills the message.
    const billed =
      event.type === "send" && now - (message.attemptedAt ?? now) <= UNKNOWN_OUTCOME_WINDOW_MS;
    if (billed && (message.state === "sending" || message.state === "unknown")) {
      message = await transitionMessage(
        tx,
        env,
        message,
        { state: "accepted", reason: null },
        { ...change, deadlineAt: null },
      );
    } else {
      // The Send event window of an accepted message ends with its Send event.
      if (billed && message.state === "accepted") change.deadlineAt = null;
      const current = message;
      const changed = (Object.keys(change) as (keyof MessageChange)[]).some(
        (key) => change[key] !== current[key],
      );
      if (changed) message = await updateMessage(tx, env, message, change);
    }
    // Every applied event reports, a late Send event's included; a duplicate never reaches here.
    const type = MESSAGE_EVENT[event.type];
    if (type !== undefined) await produceMessageEvent(tx, env, message, { type, at: now, first });

    if (event.type === "send") {
      if (!billed) {
        // Not billed; recorded so "was it sent?" is answered truthfully, and alerted (ADR 0012).
        await logLateSend(tx, env, message);
        await outboxAlert(tx, env, message, "accepted:late");
        continue;
      }
      await tx.ledger.insertIfAbsent({ messageId: message.id, kind: "charge", at: now });
      // The billed Send event consumes the attempt's reservation (ADR 0013), once.
      await settleReservation(tx, env, event.tags, "consume");
      continue;
    }

    if (event.type === "reject" || event.suppressionList !== undefined) {
      // The provider accepted the message but never attempted delivery: it refused it (a
      // reject) or dropped it for a suppression list. Either way it is not billed (ADR 0034).
      // The ledger's uniqueness makes this once per message, however often the event comes.
      const reversed = await tx.ledger.insertIfAbsent({
        messageId: message.id,
        kind: "reversal",
        at: now,
      });
      // Only the account's list alerts: it holds every workspace's history, so the provider's
      // suppression is misconfigured. The first reversal is the first such event.
      // Its unit goes back to its lease's source once per message (ADR 0063): given back if a
      // Send event consumed it, else released, so a Send event after it consumes nothing.
      if (reversed) await settleReservation(tx, env, event.tags, "return");
      if (reversed && event.suppressionList === "account") {
        await outboxAlert(tx, env, message, "bounced:account_suppression_list");
      }
    }
    // Only the workspace's own history suppresses: never an account-list bounce, which
    // may come from another workspace, nor a soft bounce or a reject.
    const suppresses =
      event.type === "complaint" ||
      (event.type === "hard_bounce" && event.suppressionList !== "account");
    if (suppresses && message.toAddress !== null) {
      await tx.suppressions.add({ address: message.toAddress, reason: event.type, at: now });
    }
  }
  return result;
};
