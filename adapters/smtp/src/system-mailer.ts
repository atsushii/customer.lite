// SPDX-License-Identifier: AGPL-3.0-only
import { logError, type SystemMailer, type SystemMailResult } from "@customer-lite/core";
import { Readable } from "node:stream";
import MailComposer from "nodemailer/lib/mail-composer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import {
  loopbackAddress,
  parseSmtpUrl,
  SmtpSystemMailConfigurationError,
  type SmtpServerSettings,
} from "./smtp-settings";

// The SystemMailer adapter for SMTP on the container target (ADR 0029, ADR 0079
// decision 21): one connection and one mail transaction per mail. TLS is always
// required, and the server's certificate is verified unless the server is on a
// loopback host. nodemailer's logging stays off; only an outcome and a code
// leave the adapter, never an error's message, which may quote the server's
// reply, the recipient, or the mail.

/** How long connecting, the greeting, or any silence of the server may last before the attempt ends. */
const SMTP_TIMEOUT_MS = 10_000;
/** How long a whole attempt may last, however the server keeps the connection alive. */
const SMTP_DEADLINE_MS = 30_000;

// One local part and a dotted domain: no display name, list, or whitespace.
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/;

export interface SmtpSystemMailerOptions {
  server: SmtpServerSettings;
  /** The address system mail is sent from. */
  from: string;
  /**
   * Certificate authorities to trust in place of Node's bundle, in PEM. Tests use it;
   * an installation with a private authority sets `NODE_EXTRA_CA_CERTS` instead.
   */
  ca?: string;
  timeoutMs?: number;
  deadlineMs?: number;
}

/** What nodemailer's errors carry that the outcome depends on. */
interface SmtpError {
  code?: unknown;
  responseCode?: unknown;
}

/** How far an attempt got: connecting and signing in, the envelope, or the mail's content. */
type Stage = "connection" | "envelope" | "content";

/**
 * The outcome of a failure. A 4xx or 5xx reply at any step means the server did
 * not take the mail. Without a reply, the server cannot have taken the mail
 * before its content was sent; once it was, a timeout or a lost connection may
 * have followed the server's taking it, so the outcome is unknown.
 */
function outcomeOfError(error: unknown, stage: Stage): SystemMailResult {
  const { code, responseCode } = (error ?? {}) as SmtpError;
  if (code === "EAUTH") return { status: "rejected", providerReason: "auth_failed" };
  if (code === "ETLS") return { status: "rejected", providerReason: "tls_failed" };
  if (typeof responseCode === "number" && responseCode >= 400 && responseCode < 600)
    return { status: "rejected", providerReason: `smtp_${responseCode}` };
  // nodemailer refuses an envelope or a message it cannot send before writing it.
  if (code === "EENVELOPE" || code === "EMESSAGE")
    return { status: "rejected", providerReason: "message_refused" };
  const providerReason =
    code === "ETIMEDOUT"
      ? "timeout"
      : code === "EPROTOCOL"
        ? "protocol_error"
        : stage === "connection"
          ? "connection_failed"
          : "connection_lost";
  return { status: stage === "content" ? "unknown" : "rejected", providerReason };
}

export function createSmtpSystemMailer(options: SmtpSystemMailerOptions): SystemMailer {
  const { server, from } = options;
  if (!ADDRESS.test(from))
    throw new SmtpSystemMailConfigurationError("SYSTEM_MAIL_FROM", "is not a single email address");
  const timeoutMs = options.timeoutMs ?? SMTP_TIMEOUT_MS;
  const deadlineMs = options.deadlineMs ?? SMTP_DEADLINE_MS;
  const loopback = loopbackAddress(server.host);

  async function attempt(mail: Parameters<SystemMailer["send"]>[0]): Promise<SystemMailResult> {
    // The recipient goes into the envelope and a header as given, so it must be one address.
    if (!ADDRESS.test(mail.to)) return { status: "rejected", providerReason: "invalid_recipient" };
    const message = new MailComposer({
      from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      ...(mail.html === undefined ? {} : { html: mail.html }),
    }).compile();
    const messageId = message.messageId();
    const body = await message.build();

    const connection = new SMTPConnection({
      host: loopback ?? server.host,
      port: server.port,
      secure: server.secure,
      requireTLS: true,
      tls: {
        rejectUnauthorized: loopback === undefined,
        minVersion: "TLSv1.2",
        ...(options.ca === undefined ? {} : { ca: options.ca }),
      },
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
      dnsTimeout: timeoutMs,
      logger: false,
      debug: false,
    });

    return new Promise<SystemMailResult>((resolve) => {
      let stage: Stage = "connection";
      let settled = false;
      const deadline = setTimeout(() => fail({ code: "ETIMEDOUT" }), deadlineMs);
      const settle = (result: SystemMailResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        if (result.status === "accepted") connection.quit();
        else connection.close();
        resolve(result);
      };
      const fail = (error: unknown) => settle(outcomeOfError(error, stage));
      // Every error, also one after the outcome is settled, ends here: an unhandled one would throw.
      connection.on("error", fail);

      // nodemailer reads the content only once the server has answered DATA with 354.
      const content = new Readable({
        read() {
          stage = "content";
          this.push(body);
          this.push(null);
        },
      });
      const transact = () => {
        stage = "envelope";
        connection.send({ from, to: [mail.to] }, content, (error) => {
          if (error) fail(error);
          else settle({ status: "accepted", providerMessageId: messageId });
        });
      };
      connection.connect((error) => {
        if (error) return fail(error);
        if (server.auth === undefined) return transact();
        connection.login(server.auth, (loginError) => (loginError ? fail(loginError) : transact()));
      });
    });
  }

  return {
    async send(mail) {
      let result: SystemMailResult;
      try {
        result = await attempt(mail);
      } catch {
        // Only building the message can throw, before anything is sent.
        result = { status: "rejected", providerReason: "message_refused" };
      }
      // Until operator alerts exist, a failure is visible in the log, by its code only.
      if (result.status !== "accepted")
        logError(`system mail not sent: ${result.status} ${result.providerReason}`);
      return result;
    },
  };
}

/** The variables the adapter reads, resolved by the composition root. */
export interface SmtpSystemMailEnv {
  SMTP_URL?: string;
  SYSTEM_MAIL_FROM?: string;
}

/** Builds the mailer from its settings; a missing or malformed one throws, naming it. */
export function smtpSystemMailerFromEnv(env: SmtpSystemMailEnv): SystemMailer {
  const url = env.SMTP_URL;
  if (url === undefined || url === "")
    throw new SmtpSystemMailConfigurationError("SMTP_URL", "is not set");
  const server = parseSmtpUrl(url);
  const from = env.SYSTEM_MAIL_FROM;
  if (from === undefined || from === "")
    throw new SmtpSystemMailConfigurationError("SYSTEM_MAIL_FROM", "is not set");
  return createSmtpSystemMailer({ server, from });
}
