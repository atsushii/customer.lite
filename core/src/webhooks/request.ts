// SPDX-License-Identifier: AGPL-3.0-only
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { deriveId } from "../hash";
import type { Clock, OutboundHttp, OutboundHttpResult, SecretCipher, Signer } from "../ports";
import type { StoredSecret } from "../records";
import { viewReasonOfCode } from "../messages/view-reasons";
import type { MessageEvent } from "./batch";
import { bytesToBase64, WEBHOOK_SIGNING_SECRET_PURPOSE, webhookSigningKey } from "./secret";

// The request a receiver gets (ADR 0059): a `POST` whose body is `{"events":[...]}`, each event in
// the Standard Webhooks `type`/`timestamp`/`data` shape, signed with the Standard Webhooks headers.
// A batch whose events do not fit in one body goes as several requests, one after another.

/** The largest body of one request, the whole body counted: below the 100 KB frameworks take by default. */
export const WEBHOOK_BATCH_MAX_BYTES = 96_000;

export const WEBHOOK_USER_AGENT = "Customer.lite-Webhooks";

/** A message event as the receiver gets it. Fields are only ever added. */
export interface WebhookEventBody {
  id: string;
  type: string;
  /** When we recorded the event, in milliseconds since the Unix epoch. */
  timestamp: number;
  projectId: string;
  data: Record<string, unknown>;
}

/** What the store holds of an event's message when its batch is sent. */
export interface EventMessageFields {
  customerId: string;
  /** The address of the message's last send attempt; null when it has none. */
  email: string | null;
  /** Null, with the version, for a message whose workflow is unknown (ADR 0047). */
  workflowId: string | null;
  workflowVersion: number | null;
  stepId: string;
}

/** The receiver's form of a message event; `linkUrl` is the clicked link's origin and path, or null. */
export function webhookEventBody(
  projectId: string,
  event: MessageEvent,
  message: EventMessageFields,
  linkUrl: string | null,
): WebhookEventBody {
  const data: Record<string, unknown> = { messageId: event.messageId, ...message };
  if (event.type === "message.opened" || event.type === "message.clicked") {
    data.engagement = event.engagement;
  }
  if (event.type === "message.clicked") data.link = { index: event.linkIndex, url: linkUrl };
  // The reason as messages show it (ADR 0077): the stored one can name the installation's sending.
  if (event.type === "message.failed") {
    data.reason = event.reason === null ? null : viewReasonOfCode(event.reason);
  }
  return { id: event.id, type: event.type, timestamp: event.at, projectId, data };
}

/** The length of `text` in UTF-8 bytes, as a body or a queue message is measured. */
export const utf8ByteLength = (text: string): number => utf8ToBytes(text).length;
const byteLength = utf8ByteLength;

/** The body of a request that holds these events, as each was serialized. */
const bodyOf = (events: readonly string[]) => `{"events":[${events.join(",")}]}`;

/** One request's body and the IDs of the events in it. */
export interface WebhookRequestBody {
  body: string;
  eventIds: string[];
}

/**
 * Packs events, in order, into as few bodies of at most `maxBytes` (UTF-8, the whole body) as
 * that order allows. An event too large for any body goes alone; bounded fields keep every real
 * event far below the limit.
 */
export function packWebhookRequests(
  events: readonly WebhookEventBody[],
  maxBytes: number = WEBHOOK_BATCH_MAX_BYTES,
): WebhookRequestBody[] {
  const empty = byteLength(bodyOf([]));
  const requests: WebhookRequestBody[] = [];
  let serialized: string[] = [];
  let ids: string[] = [];
  let bytes = empty;
  for (const event of events) {
    const json = JSON.stringify(event);
    const size = byteLength(json) + (serialized.length > 0 ? 1 : 0);
    if (serialized.length > 0 && bytes + size > maxBytes) {
      requests.push({ body: bodyOf(serialized), eventIds: ids });
      serialized = [];
      ids = [];
      bytes = empty;
    }
    bytes += byteLength(json) + (serialized.length > 0 ? 1 : 0);
    serialized.push(json);
    ids.push(event.id);
  }
  if (serialized.length > 0) requests.push({ body: bodyOf(serialized), eventIds: ids });
  return requests;
}

/**
 * A request's `webhook-id`: `whr_` and a hash of the endpoint and the sorted IDs of the events in
 * its body, so a retry of the same events repeats it and any other request has its own.
 */
export function webhookRequestId(endpointId: string, eventIds: readonly string[]): string {
  return deriveId("whr", endpointId, ...[...eventIds].sort());
}

/**
 * The HMAC keys an endpoint signs with: its secret's, then each earlier one's, decrypted under
 * the endpoint's binding. The endpoint must be read with its live secrets only
 * (`withLiveSecrets`), as every store read for a send is. Null when any does not decrypt (its
 * key is not set, or the ciphertext is not this endpoint's), which is `secret_unavailable`:
 * a request signed without one of them could fail at a receiver that deployed that secret.
 */
export async function webhookSigningKeys(
  cipher: SecretCipher | null,
  projectId: string,
  endpoint: { id: string; secret: StoredSecret; earlierSecrets: readonly StoredSecret[] },
): Promise<Uint8Array[] | null> {
  if (cipher === null) return null;
  const binding = { projectId, purpose: WEBHOOK_SIGNING_SECRET_PURPOSE, recordId: endpoint.id };
  const secrets = [endpoint.secret, ...endpoint.earlierSecrets];
  const keys: Uint8Array[] = [];
  for (const { ciphertext } of secrets) {
    const decrypted = await cipher.decrypt(ciphertext, binding);
    const key = decrypted.ok ? webhookSigningKey(decrypted.plaintext) : null;
    if (key === null) return null;
    keys.push(key);
  }
  return keys;
}

/** The Standard Webhooks headers of one request, with one `v1,` signature per key. */
export async function signedWebhookHeaders(
  signer: Signer,
  keys: readonly Uint8Array[],
  request: { id: string; timestampSeconds: number; body: string },
): Promise<Record<string, string>> {
  const content = utf8ToBytes(`${request.id}.${request.timestampSeconds}.${request.body}`);
  const signatures = await Promise.all(
    keys.map(async (key) => `v1,${bytesToBase64(await signer.hmacSha256(key, content))}`),
  );
  return {
    "content-type": "application/json",
    "user-agent": WEBHOOK_USER_AGENT,
    "webhook-id": request.id,
    "webhook-timestamp": String(request.timestampSeconds),
    "webhook-signature": signatures.join(" "),
  };
}

export interface WebhookSendDeps {
  http: OutboundHttp;
  signer: Signer;
  clock: Clock;
}

const isSuccess = (result: OutboundHttpResult) =>
  result.status !== null && result.status >= 200 && result.status < 300;

/**
 * Sends `events` to the endpoint as signed requests, one after another, and stops at the first
 * that does not answer 2xx. `delivered` with the last request's status when every request
 * answered 2xx; otherwise the failing request's result.
 */
export async function sendWebhookEvents(
  deps: WebhookSendDeps,
  target: { endpointId: string; url: string; keys: readonly Uint8Array[] },
  events: readonly WebhookEventBody[],
): Promise<
  { delivered: true; status: number } | { delivered: false; failure: OutboundHttpResult }
> {
  let status = 0;
  for (const { body, eventIds } of packWebhookRequests(events)) {
    const headers = await signedWebhookHeaders(deps.signer, target.keys, {
      id: webhookRequestId(target.endpointId, eventIds),
      timestampSeconds: Math.floor(deps.clock.now() / 1000),
      body,
    });
    const result = await deps.http.post({ url: target.url, headers, body });
    if (!isSuccess(result)) return { delivered: false, failure: result };
    status = result.status!;
  }
  return { delivered: true, status };
}
