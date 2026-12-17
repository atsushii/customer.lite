// SPDX-License-Identifier: AGPL-3.0-only
import { hmacSha256Hex, timingSafeEqual } from "@customer-lite/adapter-webcrypto";
import type {
  Clock,
  EmailProvider,
  NormalizedProviderEvent,
  OutgoingEmail,
  ProviderEventType,
  RawWebhookRequest,
  SendContext,
  SendTags,
} from "@customer-lite/core";
import { z } from "zod";

/**
 * A fake email provider for tests and local development. It never sends mail.
 * Like SES, it reports what happened through signed webhooks to the provider
 * event endpoint, and it can deliver each webhook twice to exercise deduplication.
 *
 * Recipients steer the outcome: a local part starting with `reject+` is a
 * permanent rejection, `retry+` a retryable one, `unavailable+` a provider that
 * refuses every message (sending paused), `unknown+` a lost response, and
 * `silent+` an accepted send whose webhooks never come.
 */
export interface FakeEmailProviderOptions {
  webhookSecret: string;
  clock: Clock;
  /**
   * Posts one webhook to the provider event endpoint, as the provider would; resolves once the
   * endpoint has answered, and never rejects, so a failed post does not stop the next one.
   */
  postWebhook: (request: RawWebhookRequest) => Promise<void>;
  /** Keeps a send's posting of its webhooks running after `send` returns. */
  waitUntil: (task: Promise<unknown>) => void;
  /** Deliver every webhook twice, as at-least-once providers do. */
  duplicateWebhooks?: boolean;
  /** Called with every email the fake is asked to send, headers included, so tests can inspect it. */
  onSend?: (sent: FakeSentEmail) => void;
}

/** One `send` call the fake received. */
export interface FakeSentEmail {
  email: OutgoingEmail;
  tags: SendTags;
  context: SendContext;
}

export const FAKE_PROVIDER_NAME = "fake";
export const FAKE_SIGNATURE_HEADER = "x-fake-signature";

const tagsSchema = z.object({
  projectId: z.string(),
  messageId: z.string(),
  attemptId: z.string(),
});
const eventTypes = [
  "send",
  "delivered",
  "delayed",
  "hard_bounce",
  "soft_bounce",
  "complaint",
  "reject",
  "rendering_failure",
] as const satisfies readonly ProviderEventType[];
const payloadSchema = z.object({
  events: z.array(
    z.object({
      id: z.string().min(1),
      type: z.enum(eventTypes),
      providerMessageId: z.string().min(1),
      occurredAt: z.number().int(),
      tags: tagsSchema,
    }),
  ),
});
export type FakeWebhookPayload = z.infer<typeof payloadSchema>;

/** Builds a signed webhook exactly as the fake provider emits it. */
export async function buildFakeWebhook(
  secret: string,
  payload: FakeWebhookPayload,
): Promise<RawWebhookRequest> {
  const body = JSON.stringify(payload);
  return {
    headers: {
      "content-type": "application/json",
      [FAKE_SIGNATURE_HEADER]: await hmacSha256Hex(secret, body),
    },
    body,
  };
}

/**
 * The provider message ID the fake gives an accepted attempt. Users never read it (ADR 0077), so
 * a test that reports on a message as the provider would derives it from the attempt.
 */
export function fakeProviderMessageId(attemptId: string): string {
  return `fake-${attemptId}`;
}

/** The provider event ID is stable per message and type, so a re-emitted event is a duplicate. */
export function fakeProviderEvent(
  type: ProviderEventType,
  providerMessageId: string,
  tags: SendTags,
  occurredAt: number,
): FakeWebhookPayload["events"][number] {
  return { id: `${providerMessageId}:${type}`, type, providerMessageId, occurredAt, tags };
}

export function createFakeEmailProvider(options: FakeEmailProviderOptions): EmailProvider {
  /**
   * Posts one webhook per event, like SES, each twice with duplicates on, in the events' order:
   * each once the one before it is answered, so the endpoint applies them in that order. Posted at
   * once, they would race for the project's lock, and a delivery could be recorded before its send.
   */
  const emit = async (events: FakeWebhookPayload["events"]) => {
    const webhooks: RawWebhookRequest[] = [];
    for (const event of events) {
      const webhook = await buildFakeWebhook(options.webhookSecret, { events: [event] });
      webhooks.push(webhook);
      if (options.duplicateWebhooks) webhooks.push(webhook);
    }
    options.waitUntil(
      (async () => {
        for (const webhook of webhooks) await options.postWebhook(webhook);
      })(),
    );
  };

  return {
    name: FAKE_PROVIDER_NAME,
    capabilities: { idempotencyKeys: false, statusLookup: false },

    async send(email, tags, context) {
      options.onSend?.({ email, tags, context });
      const local = email.to.split("@")[0] ?? "";
      if (local.startsWith("reject+"))
        return { status: "rejected", retryable: false, providerReason: "fake_rejected" };
      if (local.startsWith("retry+"))
        return { status: "rejected", retryable: true, providerReason: "fake_throttled" };
      if (local.startsWith("unavailable+"))
        return { status: "unavailable", providerReason: "fake_sending_paused" };
      const providerMessageId = fakeProviderMessageId(tags.attemptId);
      if (local.startsWith("silent+")) return { status: "accepted", providerMessageId };
      const now = options.clock.now();
      // Events follow the response, like SES.
      await emit(
        (["send", "delivered"] as const).map((type) =>
          fakeProviderEvent(type, providerMessageId, tags, now),
        ),
      );
      if (local.startsWith("unknown+"))
        return { status: "unknown", providerReason: "fake_connection_reset" };
      return { status: "accepted", providerMessageId };
    },

    async verifyWebhook(request) {
      const signature = request.headers[FAKE_SIGNATURE_HEADER];
      if (signature === undefined) return false;
      return timingSafeEqual(signature, await hmacSha256Hex(options.webhookSecret, request.body));
    },

    normalizeEvents(body): NormalizedProviderEvent[] {
      return payloadSchema.parse(JSON.parse(body)).events.map((e) => ({
        providerEventId: e.id,
        type: e.type,
        providerMessageId: e.providerMessageId,
        occurredAt: e.occurredAt,
        tags: e.tags,
      }));
    },
  };
}

export { createRecordingSystemMailer, type RecordingSystemMailer } from "./system-mailer";
export {
  createFakeProviderProvisioning,
  FAKE_DKIM_TOKENS,
  FAKE_PROVISIONING_NAME,
  FAKE_SIGNING_HOSTED_ZONE,
  type FakeProviderProvisioning,
  type FakeProviderProvisioningOptions,
  type FakeProvisioningCall,
  type FakeDomainChecks,
  type FakeOutcomeStatus,
  type FakeProvisioningFault,
  type SeededDomain,
} from "./provider-provisioning";
