// SPDX-License-Identifier: AGPL-3.0-only
import {
  MESSAGE_EVENT_TYPES,
  WEBHOOK_ERROR_CLASSES,
  type MessageEventType,
  type WebhookEndpointRecord,
  type WebhookErrorClass,
  type WebhookFailure,
} from "@customer-lite/core";
import type { Insertable, Selectable } from "kysely";
import type { DB } from "./schema";

// A webhook endpoint's row (ADR 0059): its secrets as ciphertext with their last four characters,
// the earlier ones and its event types as JSON, and its last failure in columns of its own. A value
// a newer build wrote and this one does not know (an event type, an error class) is left out, so
// a rollback never makes an endpoint unreadable.

type EndpointRow = Selectable<DB["webhook_endpoints"]>;

export function webhookEndpointToRow(
  projectId: string,
  e: WebhookEndpointRecord,
): Insertable<DB["webhook_endpoints"]> {
  return {
    project_id: projectId,
    id: e.id,
    name: e.name,
    url: e.url,
    event_types: JSON.stringify(e.eventTypes),
    frequency: e.frequency,
    enabled: e.enabled ? 1 : 0,
    secret_ciphertext: e.secret.ciphertext,
    secret_last4: e.secret.last4,
    earlier_secrets: JSON.stringify(e.earlierSecrets),
    last_failure_at: e.lastFailure?.at ?? null,
    last_failure_status: e.lastFailure?.status ?? null,
    last_failure_error: e.lastFailure?.errorClass ?? null,
    last_failure_given_up: e.lastFailure === null ? null : e.lastFailure.givenUp ? 1 : 0,
    last_given_up_at: e.lastGivenUpAt,
    last_delivered_at: e.lastDeliveredAt,
    idempotency_key: e.idempotencyKey,
    created_at: e.createdAt,
    updated_at: e.updatedAt,
  };
}

function failureFromRow(r: EndpointRow): WebhookFailure | null {
  if (r.last_failure_at === null) return null;
  const failed = { at: r.last_failure_at, givenUp: r.last_failure_given_up === 1 };
  if (r.last_failure_status !== null) {
    return { ...failed, status: r.last_failure_status, errorClass: null };
  }
  const errorClass = r.last_failure_error;
  if (!WEBHOOK_ERROR_CLASSES.includes(errorClass as WebhookErrorClass)) return null;
  return { ...failed, status: null, errorClass: errorClass as WebhookErrorClass };
}

export function webhookEndpointFromRow(r: EndpointRow): WebhookEndpointRecord {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    eventTypes: (JSON.parse(r.event_types) as string[]).filter((type): type is MessageEventType =>
      MESSAGE_EVENT_TYPES.includes(type as MessageEventType),
    ),
    frequency: r.frequency as WebhookEndpointRecord["frequency"],
    enabled: r.enabled === 1,
    secret: { ciphertext: r.secret_ciphertext, last4: r.secret_last4 },
    earlierSecrets: JSON.parse(r.earlier_secrets) as WebhookEndpointRecord["earlierSecrets"],
    lastFailure: failureFromRow(r),
    lastGivenUpAt: r.last_given_up_at,
    lastDeliveredAt: r.last_delivered_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    idempotencyKey: r.idempotency_key,
  };
}
