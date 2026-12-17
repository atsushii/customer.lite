// SPDX-License-Identifier: AGPL-3.0-only
import { hmacSha256Hex, timingSafeEqual } from "@customer-lite/adapter-webcrypto";
import type {
  NormalizedProviderEvent,
  ProviderEventType,
  RawWebhookRequest,
} from "@customer-lite/core";
import { z } from "zod";
import { assertAwsAccountId, SesConfigurationError } from "./config";

// SES events from EventBridge (ADR 0034): an EventBridge API destination posts
// one event per request, authorized by a connection that sends SES_EVENTS_SECRET
// in a header. Only the IDs, tags, and types are read; addresses and provider
// text in the event never leave this module (ADR 0032).

/** The header the EventBridge connection carries the secret in, lower case as the HTTP surface passes it. */
export const SES_EVENTS_SECRET_HEADER = "x-ses-events-secret";

/** What the SES adapter needs to receive events. */
export interface SesEventsConfig {
  /** The value the EventBridge connection sends in SES_EVENTS_SECRET_HEADER. */
  secret: string;
  /** When set, only events of this AWS account are accepted. */
  accountId: string | null;
}

/** Reads `SES_EVENTS_SECRET` and the optional `SES_ACCOUNT_ID` from environment variables or platform secrets. */
export function sesEventsConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): SesEventsConfig {
  const secret = env.SES_EVENTS_SECRET ?? "";
  if (secret === "") throw new SesConfigurationError("SES_EVENTS_SECRET", "is not set");
  const accountId = env.SES_ACCOUNT_ID ?? "";
  if (accountId !== "") assertAwsAccountId(accountId);
  return { secret, accountId: accountId === "" ? null : accountId };
}

/** Refuses an empty secret, which an empty header would match. */
export function assertSesEventsConfig(config: SesEventsConfig): void {
  if (config.secret === "") throw new SesConfigurationError("SES_EVENTS_SECRET", "is not set");
}

/**
 * Checks the secret header first, in constant time and before the body is
 * parsed; then that the event comes from SES and, if an account is configured,
 * from that account.
 */
export async function verifySesEvent(
  config: SesEventsConfig,
  request: RawWebhookRequest,
): Promise<boolean> {
  const presented = request.headers[SES_EVENTS_SECRET_HEADER];
  if (presented === undefined) return false;
  // HMACs under the secret have one length, so the comparison reveals nothing about it.
  const [expected, actual] = await Promise.all([
    hmacSha256Hex(config.secret, config.secret),
    hmacSha256Hex(config.secret, presented),
  ]);
  if (!timingSafeEqual(actual, expected)) return false;
  // The secret matched. A body that is not an event object is left to `normalizeEvents`, which
  // refuses it with a 400 (dead-lettered for replay) rather than a 401 retried for a day.
  let event: unknown;
  try {
    event = JSON.parse(request.body);
  } catch {
    return true;
  }
  if (typeof event !== "object" || event === null || Array.isArray(event)) return true;
  const { source, account } = event as { source?: unknown; account?: unknown };
  return source === "aws.ses" && (config.accountId === null || account === config.accountId);
}

const envelopeSchema = z.object({
  id: z.string().min(1),
  "detail-type": z.string(),
  time: z.string(),
  detail: z.unknown(),
});

const mailSchema = z.object({
  messageId: z.string().min(1),
  tags: z.record(z.string(), z.array(z.string())).default({}),
});
type SesMail = z.infer<typeof mailSchema>;
type SuppressionList = NonNullable<NormalizedProviderEvent["suppressionList"]>;

/** What one SES message event reports: its mail, normalized type, and suppression list if any. */
interface SesMessageEvent {
  mail: SesMail;
  type: ProviderEventType;
  suppressionList?: SuppressionList;
}

/** A message event whose type depends on its detail-type alone. */
const plain =
  (type: ProviderEventType) =>
  (detail: unknown): SesMessageEvent => ({
    mail: z.object({ mail: mailSchema }).parse(detail).mail,
    type,
  });

/**
 * The suppression list a Permanent bounce of this subtype came from (ADR 0034):
 * the tenant's, the account's, or SES's global list (`Suppressed`).
 */
const BOUNCE_SUPPRESSION_LISTS = new Map<string, SuppressionList>([
  ["OnTenantSuppressionList", "tenant"],
  ["OnAccountSuppressionList", "account"],
  ["Suppressed", "global"],
]);

const bounceDetailSchema = z.object({
  mail: mailSchema,
  bounce: z.object({ bounceType: z.string(), bounceSubType: z.string() }),
});
const complaintDetailSchema = z.object({
  mail: mailSchema,
  complaint: z.object({ complaintSubType: z.string().nullish() }),
});

/**
 * Each SES message event's EventBridge detail-type, and how its detail
 * normalizes. A Map, so a detail-type named like an Object property
 * (`constructor`) finds nothing.
 */
const MESSAGE_EVENTS = new Map<string, (detail: unknown) => SesMessageEvent>(
  Object.entries({
    "Email Sent": plain("send"),
    "Email Delivered": plain("delivered"),
    "Email Delivery Delayed": plain("delayed"),
    "Email Rejected": plain("reject"),
    "Email Rendering Failed": plain("rendering_failure"),
    "Email Bounced": (detail) => {
      const { mail, bounce } = bounceDetailSchema.parse(detail);
      // Transient and Undetermined bounces, and any type SES adds, never suppress.
      if (bounce.bounceType !== "Permanent") return { mail, type: "soft_bounce" };
      const suppressionList = BOUNCE_SUPPRESSION_LISTS.get(bounce.bounceSubType);
      return { mail, type: "hard_bounce", ...(suppressionList && { suppressionList }) };
    },
    "Email Complaint Received": (detail) => {
      const { mail, complaint } = complaintDetailSchema.parse(detail);
      // SES reports a send it dropped for the account's suppression list as a complaint with this
      // subtype. Nobody complained: it is the account-list drop that a bounce with the subtype is.
      if (complaint.complaintSubType === "OnAccountSuppressionList") {
        return { mail, type: "hard_bounce", suppressionList: "account" };
      }
      return { mail, type: "complaint" };
    },
  } satisfies Record<string, (detail: unknown) => SesMessageEvent>),
);

/**
 * Normalizes one EventBridge event. Events of a type this service does not use
 * (SES tenant status events, until the auto-pause applies them by tenant and
 * the event's `region`, ADR 0037) and events without this service's send-time
 * tags normalize to nothing, so the endpoint answers them 2xx: EventBridge
 * dead-letters a 4xx other than 401 without retrying. A body that is not an
 * event, and a message event that cannot be read, throw. A message event's
 * `region` is not read: its message is matched by its tags and provider message
 * ID, whatever the Region.
 */
export function normalizeSesEvent(body: string): NormalizedProviderEvent[] {
  const envelope = envelopeSchema.parse(JSON.parse(body));
  const normalize = MESSAGE_EVENTS.get(envelope["detail-type"]);
  if (normalize === undefined) return [];
  const occurredAt = Date.parse(envelope.time);
  if (Number.isNaN(occurredAt)) throw new Error("unreadable SES event time");
  const { mail, type, suppressionList } = normalize(envelope.detail);

  const tag = (name: string) => {
    const values = mail.tags[name];
    return values?.length === 1 ? values[0] : undefined;
  };
  const projectId = tag("project_id");
  const messageId = tag("message_id");
  const attemptId = tag("attempt_id");
  if (projectId === undefined || messageId === undefined || attemptId === undefined) return [];

  return [
    {
      providerEventId: envelope.id,
      type,
      providerMessageId: mail.messageId,
      occurredAt,
      tags: { projectId, messageId, attemptId },
      ...(suppressionList === undefined ? {} : { suppressionList }),
    },
  ];
}
