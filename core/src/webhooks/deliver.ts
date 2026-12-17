// SPDX-License-Identifier: AGPL-3.0-only
import { scopeForWebhookBatch, type ProjectScope } from "../auth";
import type { ProjectCommands } from "../commands";
import { logError } from "../log";
import type {
  CommandInput,
  ControlStore,
  OutboundHttpResult,
  ProjectExecutor,
  SecretCipher,
} from "../ports";

import type { LinkOrigins } from "../tracking/rewrite";
import type { WebhookBatchJob } from "./batch";
import { webhookDeliveryRecordDue } from "./endpoint-status";
import {
  sendWebhookEvents,
  webhookEventBody,
  webhookSigningKeys,
  type WebhookSendDeps,
} from "./request";

// The `webhooks` queue's consumer (ADR 0059): one batch per queue message, read from its
// project's store in one call, signed, and posted to its endpoint. Every failure is one outcome,
// a retry on the ladder or, after the last attempt, a batch given up; it never throws.

/**
 * The delay of the retry after each failed attempt, by attempt: 1 min, 5 min, 30 min, 2 h, 5 h,
 * 10 h, and 10 h, about 28 hours in all, within Cloudflare Queues' 24-hour delay limit.
 */
export const WEBHOOK_RETRY_DELAYS_SECONDS = [60, 300, 1_800, 7_200, 18_000, 36_000, 36_000];

/** A batch is tried at most this many times; after the last it is given up. */
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_SECONDS.length + 1;

/** What becomes of one queue message: acknowledged (sent, dropped, or given up), or retried after a delay. */
export type WebhookBatchOutcome = { ack: true } | { ack: false; delaySeconds: number };

const ACK: WebhookBatchOutcome = { ack: true };

/**
 * The outcome of a failed attempt `attempts` (the queue's count, the first being 1): a retry with
 * the ladder's delay for it, or, from the last attempt on, the batch given up.
 */
export function afterFailedWebhookAttempt(attempts: number): WebhookBatchOutcome {
  if (attempts >= WEBHOOK_MAX_ATTEMPTS) return ACK;
  return { ack: false, delaySeconds: WEBHOOK_RETRY_DELAYS_SECONDS[Math.max(attempts, 1) - 1]! };
}

export interface WebhookDeliveryDeps extends WebhookSendDeps {
  executor: ProjectExecutor<ProjectCommands>;
  control: Pick<ControlStore, "findProject">;
  /** Decrypts the endpoints' signing secrets; null where `SECRET_KEK_ID` is not set (`secret_unavailable`). */
  cipher: SecretCipher | null;
  /** The link rules a click's `link.url` is found by: the tracking origin and the app's host. */
  linkOrigins: LinkOrigins;
}

/** What `recordWebhookBatchOutcome` takes of a batch's outcome. */
type BatchOutcomeRecord = Omit<
  CommandInput<ProjectCommands["recordWebhookBatchOutcome"]>,
  "endpointId"
>;

/** Only the error's name: its text can hold what logs never carry (ADR 0032). */
const nameOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/**
 * Delivers one batch, attempt `attempts` of it. A batch whose project is gone or in another
 * workspace, or whose endpoint is gone or disabled, is dropped; so are the events the endpoint no
 * longer takes and those whose message is gone. The rest go as signed requests, one after
 * another, stopping at the first failure. A failure is recorded as the endpoint's `lastFailure`,
 * and the next success clears it; a batch given up also sets `lastGivenUpAt`. A success records
 * `lastDeliveredAt`, at most once every `WEBHOOK_DELIVERY_RECORD_INTERVAL_MS`. A batch that
 * arrives past the last attempt (a crash's redelivery) is given up before any request. A batch of
 * a closed workspace is acknowledged with no request and nothing recorded, once its store holds
 * its events again in the webhook outbox, to go after a reopen (ADR 0064).
 */
export async function deliverWebhookBatch(
  deps: WebhookDeliveryDeps,
  job: WebhookBatchJob,
  attempts: number,
): Promise<WebhookBatchOutcome> {
  const what = `webhook batch of ${job.events.length} events for endpoint ${job.endpointId}`;
  let scope: ProjectScope | null;
  try {
    scope = await scopeForWebhookBatch(deps.control, job);
  } catch (error) {
    // No scope to record a give-up in: the log says it.
    return failedWebhookAttempt(attempts, `${what}: the control plane failed (${nameOf(error)})`);
  }
  if (scope === null) {
    logError(
      `dropping a ${what}: project ${job.projectId} is gone or not in workspace ${job.workspaceId}`,
    );
    return ACK;
  }
  const record = async (outcome: BatchOutcomeRecord) => {
    try {
      await deps.executor.execute(scope, "recordWebhookBatchOutcome", {
        endpointId: job.endpointId,
        ...outcome,
      });
    } catch (error) {
      logError(`recording how a ${what} went failed (${nameOf(error)})`);
    }
  };
  try {
    return await deliverInScope(deps, scope, job, attempts, what, record);
  } catch (error) {
    const outcome = failedWebhookAttempt(attempts, `${what} failed (${nameOf(error)})`);
    if (outcome.ack) await record({ givenUpAt: deps.clock.now() });
    return outcome;
  }
}

/**
 * Logs a failed attempt that has no status or error class to record, and returns its outcome:
 * a retry on the ladder, or, from the last attempt on, the batch given up, which the log says.
 */
export function failedWebhookAttempt(attempts: number, why: string): WebhookBatchOutcome {
  const outcome = afterFailedWebhookAttempt(attempts);
  logError(`${why} at attempt ${attempts}${outcome.ack ? ", given up" : ""}`);
  return outcome;
}

async function deliverInScope(
  deps: WebhookDeliveryDeps,
  scope: ProjectScope,
  job: WebhookBatchJob,
  attempts: number,
  what: string,
  record: (outcome: BatchOutcomeRecord) => Promise<void>,
): Promise<WebhookBatchOutcome> {
  const now = deps.clock.now();
  const read = await deps.executor.execute(scope, "readWebhookBatch", {
    endpointId: job.endpointId,
    events: job.events,
    linkOrigins: deps.linkOrigins,
  });
  if (read.status === "workspace_closed") {
    // Nothing is sent or recorded while the workspace is closed (ADR 0064): the store holds the
    // batch's events again, and hands them over after a reopen.
    logError(`returning a ${what} to its store: its workspace is closed`);
    return ACK;
  }
  if (read.status === "endpoint_gone") {
    logError(`dropping a ${what}: the endpoint is gone or disabled`);
    return ACK;
  }
  if (attempts > WEBHOOK_MAX_ATTEMPTS) {
    logError(`giving up a ${what}: it arrived at attempt ${attempts}`);
    await record({ givenUpAt: now });
    return ACK;
  }
  const dropped = job.events.length - read.events.length;
  if (dropped > 0) {
    logError(`dropping ${dropped} of a ${what}: it no longer takes them, or their message is gone`);
  }
  if (read.events.length === 0) return ACK;
  const keys = await webhookSigningKeys(deps.cipher, scope.projectId, read.endpoint);
  let failure: OutboundHttpResult | { status: null; errorClass: "secret_unavailable" };
  if (keys === null) {
    failure = { status: null, errorClass: "secret_unavailable" };
  } else {
    const sent = await sendWebhookEvents(
      deps,
      { endpointId: read.endpoint.id, url: read.endpoint.url, keys },
      read.events.map(({ event, message, linkUrl }) =>
        webhookEventBody(scope.projectId, event, message, linkUrl),
      ),
    );
    if (sent.delivered) {
      // One write clears a failure; otherwise a success writes only when its time is due, so a
      // busy endpoint costs one write per interval.
      const { failing, lastDeliveredAt } = read.endpoint;
      const deliveredAt = deps.clock.now();
      if (failing) {
        await record({ lastFailure: null, deliveredAt });
      } else if (webhookDeliveryRecordDue(lastDeliveredAt, deliveredAt)) {
        await record({ deliveredAt });
      }
      return ACK;
    }
    failure = sent.failure;
  }
  const givenUp = attempts >= WEBHOOK_MAX_ATTEMPTS;
  logError(
    `${what} failed with ${failure.status ?? failure.errorClass} at attempt ${attempts}` +
      (givenUp ? ", given up" : ""),
  );
  await record({
    lastFailure: { at: now, givenUp, ...failure },
    ...(givenUp ? { givenUpAt: now } : {}),
  });
  return afterFailedWebhookAttempt(attempts);
}
