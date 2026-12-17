// SPDX-License-Identifier: AGPL-3.0-only
import { recordChange } from "../changes/record";
import { isWorkspaceClosed } from "./sender-replica";
import type { ProjectCommand } from "../ports";
import {
  UNKNOWN_WORKFLOW,
  WEBHOOK_ENDPOINT_SETTINGS,
  type CallerPrincipalRef,
  type MessageRecord,
  type StoredSecret,
  type WebhookEndpointRecord,
  type WebhookEndpointSettings,
  type WebhookFailure,
} from "../records";
import type { LinkOrigins } from "../tracking/rewrite";
import type { MessageEvent } from "../webhooks/batch";
import { clickedLinkUrls } from "../webhooks/link";
import type { EventMessageFields } from "../webhooks/request";

// A project's webhook endpoints (ADR 0059), in its store. The action handlers validate the input,
// check the URL rule, and mint and encrypt secrets; these commands only store what they are given,
// so the store holds a secret's ciphertext and never its plaintext (ADR 0021).

/** How many endpoints a project may have: the same on every plan, not a plan value. */
export const MAX_WEBHOOK_ENDPOINTS = 10;

/** How long a secret a rotation replaced keeps signing beside the new one. */
export const WEBHOOK_SECRET_OVERLAP_MS = 24 * 60 * 60 * 1000;

/** How many replaced secrets an endpoint keeps signing with, so a request carries at most three signatures. */
export const MAX_EARLIER_WEBHOOK_SECRETS = 2;

/** The endpoint as it signs at `now`: an earlier secret only until it expires. */
function withLiveSecrets(endpoint: WebhookEndpointRecord, now: number): WebhookEndpointRecord {
  const live = endpoint.earlierSecrets.filter((s) => s.expiresAt > now);
  return live.length === endpoint.earlierSecrets.length
    ? endpoint
    : { ...endpoint, earlierSecrets: live };
}

export type CreateWebhookEndpointResult =
  | { status: "created"; endpoint: WebhookEndpointRecord }
  /** The idempotency key created this endpoint before; nothing was written. */
  | { status: "duplicate"; endpoint: WebhookEndpointRecord }
  | { status: "limit_reached" };

/**
 * Stores a new endpoint and records its creation, unless the idempotency key
 * already created one (`duplicate`, answered before the limit, so a replay never reads as the
 * 11th) or the project has `MAX_WEBHOOK_ENDPOINTS` already.
 */
export const createWebhookEndpoint: ProjectCommand<
  WebhookEndpointSettings & {
    id: string;
    secret: StoredSecret;
    idempotencyKey: string | null;
    by: CallerPrincipalRef;
  },
  CreateWebhookEndpointResult
> = async (tx, input, env) => {
  const now = env.clock.now();
  if (input.idempotencyKey !== null) {
    const created = await tx.webhookEndpoints.getByIdempotencyKey(input.idempotencyKey);
    if (created !== null) return { status: "duplicate", endpoint: withLiveSecrets(created, now) };
  }
  if ((await tx.webhookEndpoints.list()).length >= MAX_WEBHOOK_ENDPOINTS) {
    return { status: "limit_reached" };
  }
  const { by, ...fields } = input;
  const endpoint: WebhookEndpointRecord = {
    ...fields,
    earlierSecrets: [],
    lastFailure: null,
    lastGivenUpAt: null,
    lastDeliveredAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await tx.webhookEndpoints.put(endpoint);
  await recordChange(tx, env, now, by, {
    kind: "webhook_endpoint_created",
    webhookEndpointId: endpoint.id,
  });
  return { status: "created", endpoint };
};

export const listWebhookEndpoints: ProjectCommand<
  Record<string, never>,
  WebhookEndpointRecord[]
> = async (tx, _input, env) => {
  const now = env.clock.now();
  return (await tx.webhookEndpoints.list()).map((endpoint) => withLiveSecrets(endpoint, now));
};

export const getWebhookEndpoint: ProjectCommand<
  { id: string },
  WebhookEndpointRecord | null
> = async (tx, input, env) => {
  const endpoint = await tx.webhookEndpoints.get(input.id);
  return endpoint && withLiveSecrets(endpoint, env.clock.now());
};

/**
 * Sets the given settings of an endpoint; null when the project has no such endpoint. A change
 * updates `updatedAt` and is recorded by `by`, with the names of the settings it changed, never
 * their values; setting what it has does neither.
 */
export const updateWebhookEndpoint: ProjectCommand<
  {
    id: string;
    settings: Partial<WebhookEndpointSettings>;
    by: CallerPrincipalRef;
  },
  WebhookEndpointRecord | null
> = async (tx, input, env) => {
  const endpoint = await tx.webhookEndpoints.get(input.id);
  if (endpoint === null) return null;
  const now = env.clock.now();
  const changed = WEBHOOK_ENDPOINT_SETTINGS.filter(
    (field) =>
      input.settings[field] !== undefined &&
      JSON.stringify(input.settings[field]) !== JSON.stringify(endpoint[field]),
  );
  if (changed.length === 0) return withLiveSecrets(endpoint, now);
  // Only the changed settings differ from the stored ones, so the given settings can be laid over.
  const updated: WebhookEndpointRecord = { ...endpoint, ...input.settings, updatedAt: now };
  await tx.webhookEndpoints.put(updated);
  await recordChange(tx, env, now, input.by, {
    kind: "webhook_endpoint_updated",
    webhookEndpointId: endpoint.id,
    fields: changed,
  });
  return withLiveSecrets(updated, now);
};

/** Deletes the endpoint and records it; false when the project has no such endpoint. */
export const deleteWebhookEndpoint: ProjectCommand<
  { id: string; by: CallerPrincipalRef },
  boolean
> = async (tx, input, env) => {
  if (!(await tx.webhookEndpoints.delete(input.id))) return false;
  await recordChange(tx, env, env.clock.now(), input.by, {
    kind: "webhook_endpoint_deleted",
    webhookEndpointId: input.id,
  });
  return true;
};

/**
 * Makes `secret` the endpoint's signing secret; null when the project has no such endpoint. The
 * secret it replaces keeps signing for `WEBHOOK_SECRET_OVERLAP_MS` from now, and every earlier one
 * until its own expiry, but at most `MAX_EARLIER_WEBHOOK_SECRETS` of them: a rotation while two
 * still sign drops the older. So a receiver that deployed any of the last three secrets keeps
 * working through up to two rotations within 24 hours.
 */
export const rotateWebhookEndpointSecret: ProjectCommand<
  { id: string; secret: StoredSecret; by: CallerPrincipalRef },
  WebhookEndpointRecord | null
> = async (tx, input, env) => {
  const stored = await tx.webhookEndpoints.get(input.id);
  if (stored === null) return null;
  const now = env.clock.now();
  const endpoint = withLiveSecrets(stored, now);
  const rotated: WebhookEndpointRecord = {
    ...endpoint,
    secret: input.secret,
    earlierSecrets: [
      { ...endpoint.secret, expiresAt: now + WEBHOOK_SECRET_OVERLAP_MS },
      ...endpoint.earlierSecrets,
    ].slice(0, MAX_EARLIER_WEBHOOK_SECRETS),
    updatedAt: now,
  };
  await tx.webhookEndpoints.put(rotated);
  await recordChange(tx, env, now, input.by, {
    kind: "webhook_endpoint_secret_rotated",
    webhookEndpointId: endpoint.id,
  });
  return rotated;
};

/**
 * What a batch's consumer reads of its endpoint: where it posts, how it signs, when it was last
 * delivered to, and whether it is failing.
 */
export type WebhookBatchEndpoint = Pick<
  WebhookEndpointRecord,
  "id" | "url" | "secret" | "earlierSecrets" | "lastDeliveredAt"
> & {
  /** Whether the endpoint has a `lastFailure` for the next success to clear. */
  failing: boolean;
};

/** One event of a batch, with what the store holds of its message now. */
export interface WebhookBatchEvent {
  event: MessageEvent;
  message: EventMessageFields;
  /** A click's link, origin and path only; null for any other type, and when the version cannot say. */
  linkUrl: string | null;
}

export type WebhookBatchRead =
  /**
   * The store's workspace is closed (ADR 0064): nothing is read, and the batch's events are back
   * in the store's webhook outbox, to go after a reopen; the consumer acknowledges the batch.
   */
  | { status: "workspace_closed" }
  /** The endpoint is gone or disabled, which drops the whole batch. */
  | { status: "endpoint_gone" }
  | {
      status: "ready";
      endpoint: WebhookBatchEndpoint;
      /** The events to send: those the endpoint takes, whose message is still there, in batch order. */
      events: WebhookBatchEvent[];
    };

const eventMessageFields = (message: MessageRecord): EventMessageFields => {
  const known = message.workflowId !== UNKNOWN_WORKFLOW;
  return {
    customerId: message.customerId,
    email: message.toAddress,
    workflowId: known ? message.workflowId : null,
    workflowVersion: known ? message.workflowVersion : null,
    stepId: message.stepId,
  };
};

/**
 * The webhook consumer's one store read of a batch (ADR 0059): the endpoint, and for each event it
 * still takes (enabled, with the event's type) whose message is still there, the message's
 * customer, address, workflow, and step, and a click's link from the message's version, found by
 * `linkOrigins`'s rules. A batch read for a gone or disabled endpoint reads no message. In a
 * closed workspace's store it reads nothing and writes the batch's events back to the webhook
 * outbox for that endpoint (ADR 0064), so a batch queued before the closure is not lost on the
 * ladder; the drain hands them over again after a reopen.
 */
export const readWebhookBatch: ProjectCommand<
  { endpointId: string; events: MessageEvent[]; linkOrigins: LinkOrigins },
  WebhookBatchRead
> = async (tx, input, env) => {
  if (await isWorkspaceClosed(tx)) {
    for (const event of input.events) {
      await tx.webhookOutbox({ endpointId: input.endpointId, event });
    }
    return { status: "workspace_closed" };
  }
  const stored = await tx.webhookEndpoints.get(input.endpointId);
  if (stored === null || !stored.enabled) return { status: "endpoint_gone" };
  const endpoint = withLiveSecrets(stored, env.clock.now());
  const messages = new Map<string, MessageRecord | null>();
  const links = new Map<string, Map<number, string | null> | null>();
  const linksOf = async (message: MessageRecord): Promise<Map<number, string | null> | null> => {
    if (message.workflowId === UNKNOWN_WORKFLOW) return null;
    const key = `${message.workflowId}\u0000${message.workflowVersion}\u0000${message.stepId}`;
    if (!links.has(key)) {
      const version = await tx.workflows.getVersion(message.workflowId, message.workflowVersion);
      const step = version?.definition.steps.find((s) => s.id === message.stepId);
      const html = step?.type === "send_email" ? (step.html ?? null) : null;
      links.set(key, html === null ? null : clickedLinkUrls(html, input.linkOrigins));
    }
    return links.get(key)!;
  };
  const events: WebhookBatchEvent[] = [];
  for (const event of input.events) {
    if (!(endpoint.eventTypes as readonly string[]).includes(event.type)) continue;
    if (!messages.has(event.messageId)) {
      messages.set(event.messageId, await tx.messages.get(event.messageId));
    }
    const message = messages.get(event.messageId);
    if (message == null) continue;
    let linkUrl: string | null = null;
    if (event.type === "message.clicked" && event.linkIndex !== null) {
      linkUrl = (await linksOf(message))?.get(event.linkIndex) ?? null;
    }
    events.push({ event, message: eventMessageFields(message), linkUrl });
  }
  return {
    status: "ready",
    endpoint: {
      id: endpoint.id,
      url: endpoint.url,
      secret: endpoint.secret,
      earlierSecrets: endpoint.earlierSecrets,
      lastDeliveredAt: endpoint.lastDeliveredAt,
      failing: endpoint.lastFailure !== null,
    },
    events,
  };
};

/**
 * Records how a batch went (ADR 0059): `lastFailure` as given, null clearing it, or kept when
 * left out; `givenUpAt` as `lastGivenUpAt` when given, which nothing clears; and `deliveredAt` as
 * `lastDeliveredAt` when given and later than the one recorded, so batches recorded out of order
 * never move it back (ADR 0059, amendment of 2026-11-25). Nothing for an endpoint that is gone;
 * none changes `updatedAt`, which is the settings' time.
 */
export const recordWebhookBatchOutcome: ProjectCommand<
  {
    endpointId: string;
    lastFailure?: WebhookFailure | null;
    givenUpAt?: number;
    deliveredAt?: number;
  },
  void
> = async (tx, input) => {
  const endpoint = await tx.webhookEndpoints.get(input.endpointId);
  if (endpoint === null) return;
  const { deliveredAt } = input;
  await tx.webhookEndpoints.put({
    ...endpoint,
    lastFailure: input.lastFailure === undefined ? endpoint.lastFailure : input.lastFailure,
    lastGivenUpAt: input.givenUpAt ?? endpoint.lastGivenUpAt,
    lastDeliveredAt:
      deliveredAt !== undefined && deliveredAt > (endpoint.lastDeliveredAt ?? -Infinity)
        ? deliveredAt
        : endpoint.lastDeliveredAt,
  });
};

/** A project sends at most one test every this many milliseconds, whatever the endpoint. */
export const WEBHOOK_TEST_INTERVAL_MS = 10_000;

export type ClaimWebhookTestResult =
  | { status: "claimed"; endpoint: WebhookEndpointRecord }
  | { status: "not_found" }
  | { status: "rate_limited" };

/**
 * Claims the project's next test send (ADR 0059) for one of its endpoints, enabled or not: the
 * store keeps the time of the last claim, and a claim within `WEBHOOK_TEST_INTERVAL_MS` of it is
 * `rate_limited`, with nothing written.
 */
export const claimWebhookTest: ProjectCommand<{ id: string }, ClaimWebhookTestResult> = async (
  tx,
  input,
  env,
) => {
  const endpoint = await tx.webhookEndpoints.get(input.id);
  if (endpoint === null) return { status: "not_found" };
  const now = env.clock.now();
  const last = await tx.webhookEndpoints.lastTestAt();
  if (last !== null && now - last < WEBHOOK_TEST_INTERVAL_MS) return { status: "rate_limited" };
  await tx.webhookEndpoints.setLastTestAt(now);
  return { status: "claimed", endpoint: withLiveSecrets(endpoint, now) };
};
