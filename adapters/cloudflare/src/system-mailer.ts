// SPDX-License-Identifier: AGPL-3.0-only
import { logError, type SystemMailer, type SystemMailResult } from "@customer-lite/core";

// The SystemMailer adapter for Cloudflare Email Service (ADR 0029): one call of
// the Worker's `send_email` binding per mail. The binding throws its errors as
// Errors with a `code`; only that code leaves the adapter, never the error's
// message, which may quote the recipient or the mail.

/** How long one send may take before it is reported `unknown`. */
const SYSTEM_MAIL_SEND_TIMEOUT_MS = 10_000;

/** A missing or malformed setting. The message names the variable, never its value. */
export class CloudflareSystemMailConfigurationError extends Error {
  override readonly name = "CloudflareSystemMailConfigurationError";
  constructor(
    readonly variable: string,
    readonly problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}

// One local part and a dotted domain: no display name, list, or whitespace.
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/;

function assertSender(from: string): void {
  if (!ADDRESS.test(from)) {
    throw new CloudflareSystemMailConfigurationError(
      "SYSTEM_MAIL_FROM",
      "is not a single email address",
    );
  }
}

/**
 * The binding's codes that mean the mail did not reach the recipient (Email
 * Service Workers API, "Error handling", checked 2026-11-13).
 */
const REFUSALS = new Set([
  "E_VALIDATION_ERROR",
  "E_FIELD_MISSING",
  "E_TOO_MANY_RECIPIENTS",
  "E_TOO_MANY_ATTACHMENTS",
  "E_SENDER_NOT_VERIFIED",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_SUPPRESSED",
  "E_ACCOUNT_SUSPENDED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_CONTENT_TOO_LARGE",
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_HEADER_NOT_ALLOWED",
  "E_HEADER_USE_API_FIELD",
  "E_HEADER_VALUE_INVALID",
  "E_HEADER_VALUE_TOO_LONG",
  "E_HEADER_NAME_INVALID",
  "E_HEADERS_TOO_LARGE",
  "E_HEADERS_TOO_MANY",
]);

/**
 * Documented codes after which the mail may have reached the recipient:
 * `E_INTERNAL_SERVER_ERROR` (the service may have taken it) and
 * `E_DELIVERY_FAILED` (an SMTP failure, which does not rule that out).
 */
const UNCERTAIN = new Set(["E_INTERNAL_SERVER_ERROR", "E_DELIVERY_FAILED"]);

/** `E_RATE_LIMIT_EXCEEDED` becomes `rate_limit_exceeded`. */
const reasonOf = (code: string) => code.slice(2).toLowerCase();

const unknown = (providerReason: string): SystemMailResult => ({
  status: "unknown",
  providerReason,
});

function outcomeOfError(error: unknown): SystemMailResult {
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  if (typeof code !== "string") return unknown("unrecognized_error");
  if (REFUSALS.has(code)) return { status: "rejected", providerReason: reasonOf(code) };
  if (UNCERTAIN.has(code)) return unknown(reasonOf(code));
  // A code added after this table cannot be known not to have sent.
  return unknown("unrecognized_error");
}

function outcomeOfAnswer(answer: EmailSendResult): SystemMailResult {
  const messageId: unknown = answer?.messageId;
  if (typeof messageId !== "string" || messageId === "") return unknown("unrecognized_response");
  return { status: "accepted", providerMessageId: messageId };
}

export interface CloudflareSystemMailerOptions {
  binding: SendEmail;
  /** The address system mail is sent from; its domain must be onboarded to Email Service. */
  from: string;
  timeoutMs?: number;
}

export function createCloudflareSystemMailer(options: CloudflareSystemMailerOptions): SystemMailer {
  const { binding, from } = options;
  assertSender(from);
  const timeoutMs = options.timeoutMs ?? SYSTEM_MAIL_SEND_TIMEOUT_MS;

  return {
    async send(mail) {
      let timeOut: (result: SystemMailResult) => void = () => {};
      const timedOut = new Promise<SystemMailResult>((resolve) => (timeOut = resolve));
      const timer = setTimeout(() => timeOut(unknown("timeout")), timeoutMs);
      // One call, never repeated: after it is made the service may have taken the mail.
      const sending = Promise.resolve()
        .then(() =>
          binding.send({
            from,
            to: mail.to,
            subject: mail.subject,
            text: mail.text,
            ...(mail.html === undefined ? {} : { html: mail.html }),
          }),
        )
        .then(outcomeOfAnswer, outcomeOfError);
      let result: SystemMailResult;
      try {
        result = await Promise.race([sending, timedOut]);
      } finally {
        clearTimeout(timer);
      }
      // Until operator alerts exist, a failure is visible in the log, by its code only.
      if (result.status !== "accepted")
        logError(`system mail not sent: ${result.status} ${result.providerReason}`);
      return result;
    },
  };
}

/** The Worker bindings and variables the adapter reads. */
export interface CloudflareSystemMailEnv {
  /** The `send_email` binding. */
  SYSTEM_MAIL?: SendEmail;
  SYSTEM_MAIL_FROM?: string;
}

/** Builds the mailer from the Worker's environment; a missing or malformed setting throws. */
export function cloudflareSystemMailerFromEnv(env: CloudflareSystemMailEnv): SystemMailer {
  const binding = env.SYSTEM_MAIL;
  if (binding === undefined) {
    throw new CloudflareSystemMailConfigurationError(
      "SYSTEM_MAIL",
      "is not bound to a send_email binding",
    );
  }
  const from = env.SYSTEM_MAIL_FROM;
  if (from === undefined || from === "") {
    throw new CloudflareSystemMailConfigurationError("SYSTEM_MAIL_FROM", "is not set");
  }
  return createCloudflareSystemMailer({ binding, from });
}
