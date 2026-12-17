// SPDX-License-Identifier: AGPL-3.0-only
import type { MessageStatus } from "../messages/states";
import type { EngagementClass } from "../tracking/engagement";
import type { MessageEventType } from "./event-types";

// A message event as the project store keeps it until it is sent, and as the `webhooks` queue
// carries it (ADR 0059): IDs and codes only, never an address, a URL, or a customer ID. The
// consumer reads the rest from the store when it sends the batch.

/** Why a message failed: a `message.failed` event's `reason`. */
export type MessageFailureReason = Extract<MessageStatus, { state: "failed" }>["reason"];

/** A recorded click's or open's class, exactly as it was recorded (ADR 0046). */
export interface MessageEventEngagement {
  class: EngagementClass;
  reason: string | null;
  classifierVersion: string;
}

/** One message event, by IDs and codes. */
export interface MessageEvent {
  /** `mev_…`: the same in every attempt and in every endpoint's batch. */
  id: string;
  type: MessageEventType;
  /** When it was recorded: a click's or open's by the tracker's clock, else when it was applied. */
  at: number;
  messageId: string;
  /** For `message.opened` and `message.clicked`; null otherwise. */
  engagement: MessageEventEngagement | null;
  /** For `message.clicked`: the link's index in the HTML part (ADR 0055); null otherwise. */
  linkIndex: number | null;
  /** For `message.failed`; null otherwise. */
  reason: MessageFailureReason | null;
}

/** At most this many events go in one queue message, so one batch (`WEBHOOK_BATCH_MAX_EVENTS`). */
export const WEBHOOK_BATCH_MAX_EVENTS = 100;

/** The `kind` of a webhook batch on the `webhooks` queue. */
export const WEBHOOK_BATCH_KIND = "webhook_batch";

/** One batch: the events of one endpoint of one project, retried as a whole. */
export interface WebhookBatchJob {
  v: 1;
  kind: typeof WEBHOOK_BATCH_KIND;
  workspaceId: string;
  projectId: string;
  endpointId: string;
  events: MessageEvent[];
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
/** A code: an event type, a class, a reason, or a classifier version, as this or a newer build writes it. */
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
// A field added to a job or an event is a new `v`: a version-1 consumer drops a version-1 batch
// whose keys differ from these.
const JOB_KEYS = ["endpointId", "events", "kind", "projectId", "v", "workspaceId"];
const EVENT_KEYS = ["at", "engagement", "id", "linkIndex", "messageId", "reason", "type"];

const hasKeys = (value: Record<string, unknown>, expected: readonly string[]) => {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, i) => key === expected[i]);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCodeOrNull = (value: unknown) =>
  value === null || (typeof value === "string" && CODE.test(value));

// A reason or a classifier version as the tracking queue lets an engagement record it (1 to 64
// characters of any kind), so every engagement the store records passes here too.
const isShortText = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 64;

function isEngagement(value: unknown): boolean {
  if (value === null) return true;
  return (
    isRecord(value) &&
    hasKeys(value, ["class", "classifierVersion", "reason"]) &&
    typeof value.class === "string" &&
    CODE.test(value.class) &&
    (value.reason === null || isShortText(value.reason)) &&
    isShortText(value.classifierVersion)
  );
}

function isEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasKeys(value, EVENT_KEYS) &&
    typeof value.id === "string" &&
    ID.test(value.id) &&
    // A type this build does not know is kept: no endpoint takes it, so it is dropped as one.
    typeof value.type === "string" &&
    CODE.test(value.type) &&
    Number.isSafeInteger(value.at) &&
    (value.at as number) >= 0 &&
    typeof value.messageId === "string" &&
    ID.test(value.messageId) &&
    isEngagement(value.engagement) &&
    (value.linkIndex === null ||
      (Number.isSafeInteger(value.linkIndex) && (value.linkIndex as number) >= 0)) &&
    isCodeOrNull(value.reason)
  );
}

/**
 * Reads a `webhooks` queue body. Anything but exactly a version-1 batch of 1 to
 * `WEBHOOK_BATCH_MAX_EVENTS` well-formed events is null, so the consumer never guesses at a
 * payload it does not know.
 */
export function parseWebhookBatchJob(body: unknown): WebhookBatchJob | null {
  if (!isRecord(body) || !hasKeys(body, JOB_KEYS)) return null;
  const ok =
    body.v === 1 &&
    body.kind === WEBHOOK_BATCH_KIND &&
    typeof body.workspaceId === "string" &&
    ID.test(body.workspaceId) &&
    typeof body.projectId === "string" &&
    ID.test(body.projectId) &&
    typeof body.endpointId === "string" &&
    ID.test(body.endpointId) &&
    Array.isArray(body.events) &&
    body.events.length >= 1 &&
    body.events.length <= WEBHOOK_BATCH_MAX_EVENTS &&
    body.events.every(isEvent);
  return ok ? (body as unknown as WebhookBatchJob) : null;
}
