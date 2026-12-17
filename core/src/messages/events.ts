// SPDX-License-Identifier: AGPL-3.0-only
import type { CommandEnv, ProjectTx } from "../ports";
import type { MessageRecord } from "../records";
import type { MessageEvent } from "../webhooks/batch";
import type { MessageEventType } from "../webhooks/event-types";

// The one producer of message events (ADR 0059). It sits beside `outboxAlert`, and each caller
// calls it in the transaction that records what the event reports, and only then:
// `applyProviderEvents`, `recordEngagements`, `unsubscribeByLink`, and the message writer when a
// message enters `failed`. It writes one webhook outbox row per enabled endpoint that takes the
// event, IDs and codes only, so a project with no endpoint pays one read of its endpoints.

/** How long the first row of a burst waits for the others before its wake hands them over. */
export const WEBHOOK_BATCH_WAIT_MS = 5_000;

/** What a caller says about the event; the producer gives it its ID. */
export type ProducedMessageEvent = Omit<
  MessageEvent,
  "id" | "messageId" | "engagement" | "linkIndex" | "reason"
> &
  Partial<Pick<MessageEvent, "engagement" | "linkIndex" | "reason">> & {
    type: MessageEventType;
    /**
     * Whether the event writes one of the message's first-time facts for its type (ADR 0047): an
     * endpoint whose `frequency` is `first` takes only these. An open or a click has two, the
     * first of any class and the first that is not a machine's, and either passes.
     */
    first: boolean;
  };

/**
 * Produces a message event about `message`: one row per enabled endpoint whose `eventTypes` hold
 * its type and whose `frequency` it passes, all with one `mev_` ID, the same in every endpoint's
 * batch and every attempt. Nothing, and no ID, when no endpoint takes it.
 */
export async function produceMessageEvent(
  tx: ProjectTx,
  env: CommandEnv,
  message: Pick<MessageRecord, "id">,
  produced: ProducedMessageEvent,
): Promise<void> {
  const takers = (await tx.webhookEndpoints.list()).filter(
    (endpoint) =>
      endpoint.enabled &&
      (endpoint.eventTypes as readonly string[]).includes(produced.type) &&
      (endpoint.frequency === "every" || produced.first),
  );
  if (takers.length === 0) return;
  const event: MessageEvent = {
    id: env.ids.next("mev"),
    type: produced.type,
    at: produced.at,
    messageId: message.id,
    engagement: produced.engagement ?? null,
    linkIndex: produced.linkIndex ?? null,
    reason: produced.reason ?? null,
  };
  for (const endpoint of takers) await tx.webhookOutbox({ endpointId: endpoint.id, event });
}
