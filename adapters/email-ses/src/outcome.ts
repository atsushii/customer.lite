// SPDX-License-Identifier: AGPL-3.0-only
import type { SendResult } from "@customer-lite/core";
import { AUTH_FAILURES, failureOf, parseJson, readError, type AwsError } from "./sesv2";

// Classifies one SESv2 SendEmail response as exactly one outcome (ADR 0034).
// Only these codes leave the adapter: never the provider's message text,
// headers, or anything that could hold a credential or an address.

const THROTTLED = new Set([
  "TooManyRequestsException",
  "LimitExceededException",
  "ThrottlingException",
]);
const SENDING_PAUSED = new Set(["SendingPausedException", "AccountSuspendedException"]);
/**
 * SES reports both sending limits as throttling and tells them apart only by
 * the message text (SES developer guide, "Errors related to sending quotas",
 * checked 2026-11-12), matched here without regard to case. The daily quota
 * lasts for hours, so it is `unavailable`.
 */
const DAILY_QUOTA_EXCEEDED = "daily message quota exceeded";
/**
 * SES answers a send whose tenant it or the operator paused with
 * `MessageRejected` and the message "Sending disabled for <arn>", the ARN
 * naming the paused resource (recorded with a paused tenant in the staging
 * smoke test, 2026-11-17). A pause is about the sender, not the message, so it
 * is `unavailable`, never a permanent rejection. Matched without regard to case.
 */
const SENDING_DISABLED = /sending disabled for <([^>]*)>/i;
const TENANT_ARN = /^arn:[^:]+:ses:[^:]*:[^:]*:tenant\//i;

const unknown = (providerReason: string): SendResult => ({ status: "unknown", providerReason });

export async function outcomeOfResponse(response: Response): Promise<SendResult> {
  if (response.status >= 500) return unknown("provider_5xx");
  if (response.status >= 400) return outcomeOfError(response.status, await readError(response));
  if (response.status < 200 || response.status >= 300) return unknown("unparseable_response");
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return failureOf(error);
  }
  const messageId = parseJson(text)?.MessageId;
  if (typeof messageId !== "string" || messageId === "") return unknown("unparseable_response");
  return { status: "accepted", providerMessageId: messageId };
}

function outcomeOfError(status: number, error: AwsError): SendResult {
  const { code } = error;
  // Checked in the order of ADR 0034's table: the error code decides before the status does.
  if (status === 429 || (code !== null && THROTTLED.has(code))) {
    if (error.message?.toLowerCase().includes(DAILY_QUOTA_EXCEEDED)) {
      return { status: "unavailable", providerReason: "daily_quota_exceeded" };
    }
    return { status: "rejected", retryable: true, providerReason: "throttled" };
  }
  if (code !== null && SENDING_PAUSED.has(code)) {
    return { status: "unavailable", providerReason: "sending_paused" };
  }
  if (status === 401 || status === 403 || (code !== null && AUTH_FAILURES.has(code))) {
    return { status: "unavailable", providerReason: "provider_auth" };
  }
  // NotFoundException: the configuration set or tenant is missing; any 404 is a wrong setting.
  if (status === 404) return { status: "unavailable", providerReason: "provider_configuration" };
  if (code === "MessageRejected") {
    const disabled = error.message?.match(SENDING_DISABLED);
    if (disabled) {
      const tenant = TENANT_ARN.test(disabled[1]!);
      return {
        status: "unavailable",
        providerReason: tenant ? "provider_tenant_paused" : "sending_paused",
      };
    }
    return { status: "rejected", retryable: false, providerReason: "message_rejected" };
  }
  // SES raises this for an identity whose MAIL FROM rejects on MX failure (`REJECT_MESSAGE`):
  // the refusal is about the domain's DNS, which its owner can fix, not the message (ADR 0039,
  // amendment of 2026-11-28). Not yet recorded from SES: go-live smoke test 4 records it.
  if (code === "MailFromDomainNotVerifiedException") {
    return { status: "unavailable", providerReason: "mail_from_not_verified" };
  }
  return { status: "rejected", retryable: false, providerReason: "bad_request" };
}
