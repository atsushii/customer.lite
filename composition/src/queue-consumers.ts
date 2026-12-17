// SPDX-License-Identifier: AGPL-3.0-only
// The queue consumers (ADR 0079, decision 1): the delivery jobs (ADR 0011), the clicks and opens
// (ADR 0046), and the webhook batches (ADR 0059), each acknowledged or retried, over the
// platform-neutral `QueueMessage` a root adapts its queue's messages to.
import { webCryptoSigner } from "@customer-lite/adapter-webcrypto";
import {
  deliverJob,
  deliverWebhookBatch,
  failedWebhookAttempt,
  logError,
  parseDeliveryJob,
  parseTrackingJob,
  parseWebhookBatchJob,
  PROJECT_STORE_PURGED,
  recordEngagementJobs,
  TRACKING_JOB_KINDS,
  WEBHOOK_BATCH_KIND,
  type DeliveryJob,
  type QueueMessage,
  type TrackingJob,
  type WebhookBatchOutcome,
  type WebhookDeliveryDeps,
} from "@customer-lite/core";
import { webhookLinkOriginsFromEnv, webhookOwnHosts } from "./config";
import type { Ports } from "./ports";
import { ConfigurationError } from "./settings";
import { buildWiringOrLog, webhookCipherOrLog } from "./wiring";

export type { QueueMessage } from "@customer-lite/core";

/** How long a delivery job waits before it is retried while the configuration is refused. */
const REFUSED_CONFIGURATION_RETRY_DELAY_SECONDS = 60;

/** How long a click or open waits before it is retried after its project's store failed. */
const ENGAGEMENT_RETRY_DELAY_SECONDS = 30;

/** How long a queue message this code is too old to read waits before it is retried. */
const NEWER_PAYLOAD_RETRY_DELAY_SECONDS = 300;

/** The `kind` and version a queue message names, if it names them. */
function envelope(body: unknown): { kind: string | null; v: unknown } {
  if (typeof body !== "object" || body === null) return { kind: null, v: undefined };
  const { kind, v } = body as { kind?: unknown; v?: unknown };
  return { kind: typeof kind === "string" ? kind : null, v };
}

/**
 * What the webhook consumer needs (ADR 0059), built apart from the rest of the wiring, so a
 * setting only the API reads never holds back a batch, and a refused one retries batches on
 * the ladder rather than on the shared paths' fixed delays.
 */
function webhookDeliveryOf(ports: Ports): WebhookDeliveryDeps {
  const ownHosts = webhookOwnHosts(ports.settings);
  return {
    executor: ports.executor,
    control: ports.stores.control,
    cipher: webhookCipherOrLog(ports),
    http: ports.webhookHttp(ownHosts),
    signer: webCryptoSigner,
    clock: ports.clock,
    linkOrigins: webhookLinkOriginsFromEnv(ports.settings),
  };
}

/**
 * Consumes the `webhook_batch` messages of a queue batch, all at once: each is acknowledged or
 * retried by its own outcome, so a slow receiver holds only its own message.
 */
async function consumeWebhookBatches(
  messages: readonly QueueMessage[],
  ports: Ports,
): Promise<void> {
  if (messages.length === 0) return;
  let deps: WebhookDeliveryDeps | null = null;
  try {
    deps = webhookDeliveryOf(ports);
  } catch (error) {
    logError(
      error instanceof ConfigurationError
        ? `refusing webhook batches: ${error.message}`
        : `refusing webhook batches: wiring them threw ${error instanceof Error ? error.name : typeof error}`,
    );
  }
  await Promise.all(
    messages.map(async (message) => {
      const job = parseWebhookBatchJob(message.body);
      let outcome: WebhookBatchOutcome;
      if (job === null && envelope(message.body).v === 1) {
        logError("dropping a webhook batch with an unknown payload");
        outcome = { ack: true };
      } else if (job === null) {
        outcome = failedWebhookAttempt(
          message.attempts,
          "a webhook batch newer than this release reads",
        );
      } else if (deps === null) {
        outcome = failedWebhookAttempt(
          message.attempts,
          "a webhook batch while its wiring is refused",
        );
      } else {
        outcome = await deliverWebhookBatch(deps, job, message.attempts);
      }
      if (outcome.ack) message.ack();
      else message.retry({ delaySeconds: outcome.delaySeconds });
    }),
  );
}

/** The delivery jobs and the clicks and opens of a queue batch. */
async function consumeOthers(messages: readonly QueueMessage[], ports: Ports): Promise<void> {
  const built = buildWiringOrLog(ports);
  if (built === null) {
    for (const message of messages) {
      message.retry({ delaySeconds: REFUSED_CONFIGURATION_RETRY_DELAY_SECONDS });
    }
    return;
  }
  const { delivery, engagementRecording } = built;
  const engagements: { message: QueueMessage; job: TrackingJob }[] = [];
  const deliveries: { message: QueueMessage; job: DeliveryJob }[] = [];
  for (const message of messages) {
    const { kind, v } = envelope(message.body);
    const job =
      kind !== null && TRACKING_JOB_KINDS.includes(kind)
        ? parseTrackingJob(message.body)
        : kind === "deliver"
          ? parseDeliveryJob(message.body)
          : null;
    if (job !== null && job.kind === "deliver") deliveries.push({ message, job });
    else if (job !== null) engagements.push({ message, job });
    else if (
      kind === null ||
      (v === 1 && (TRACKING_JOB_KINDS.includes(kind) || kind === "deliver"))
    ) {
      logError("dropping a queue message with an unknown payload");
      message.ack();
    } else {
      // Another kind or version, from a producer deployed before this code: retried rather than
      // dropped, until the queue's retries run out, when it goes to the dead-letter queue if one
      // is set (`tracking` has one).
      logError("retrying a queue message newer than this release reads");
      message.retry({ delaySeconds: NEWER_PAYLOAD_RETRY_DELAY_SECONDS });
    }
  }
  if (engagements.length > 0) {
    const { failed } = await recordEngagementJobs(
      engagementRecording,
      engagements.map((engagement) => engagement.job),
    );
    // Each is applied once per event ID, so a retried project records none twice.
    for (const { message, job } of engagements) {
      if (failed.has(job.projectId)) {
        message.retry({ delaySeconds: ENGAGEMENT_RETRY_DELAY_SECONDS });
      } else message.ack();
    }
  }
  for (const { message, job } of deliveries) {
    try {
      await deliverJob(delivery, job);
      message.ack();
    } catch (error) {
      // A purged store (ADR 0064) refuses the job and never will take it: it is done, as a
      // closed store's job is, rather than retried until the queue drops it.
      if (error instanceof Error && error.message === PROJECT_STORE_PURGED) {
        message.ack();
        continue;
      }
      // Redelivery is crash recovery: claimSend makes a repeated job a no-op once claimed.
      logError("delivery job failed", error);
      message.retry();
    }
  }
}

/**
 * Consumes a queue batch. Messages are told apart by the `kind` they name, not by the queue they
 * came on, so no queue name is needed, which each deployment chooses: `click` and `open` from the
 * tracker's `tracking` queue (ADR 0046), `deliver` from the deliveries queue, and `webhook_batch`
 * from the webhooks queue (ADR 0059). Webhook batches are routed first, before anything else is
 * built, so the shared paths never retry them. It rejects with what either path threw, once both
 * have settled.
 */
export async function consumeQueueMessages(
  messages: readonly QueueMessage[],
  ports: Ports,
): Promise<void> {
  const webhookBatches: QueueMessage[] = [];
  const others: QueueMessage[] = [];
  for (const message of messages) {
    if (envelope(message.body).kind === WEBHOOK_BATCH_KIND) webhookBatches.push(message);
    else others.push(message);
  }
  const results = await Promise.allSettled([
    consumeWebhookBatches(webhookBatches, ports),
    others.length > 0 ? consumeOthers(others, ports) : Promise.resolve(),
  ]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}
