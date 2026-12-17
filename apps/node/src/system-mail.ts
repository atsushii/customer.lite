// SPDX-License-Identifier: AGPL-3.0-only
import {
  SmtpSystemMailConfigurationError,
  smtpSystemMailerFromEnv,
} from "@customer-lite/adapter-smtp";
import { appOrigin, ConfigurationError, mailLogoUrlFromEnv } from "@customer-lite/composition";
import {
  emailInvitationDelivery,
  linkInvitationDelivery,
  signingSystemMailer,
  type InvitationDelivery,
  type SystemMailer,
} from "@customer-lite/core";
import type { Environment } from "./environment";

// System mail on Node (ADR 0029, ADR 0079 decision 21): SMTP from `SMTP_URL` and
// `SYSTEM_MAIL_FROM`, signed as on the Worker. Without either, the installation keeps the paths
// that need no system mail: invitation links handed to the inviting admin, and
// `SEND_APPROVAL_DELIVERY=response`.

/** The transport under the signed system mailer: SMTP, or a test's recorder. */
export type SystemMailTransport = (env: Environment) => SystemMailer;

/** SMTP from the settings; a missing or malformed one throws a `ConfigurationError` naming it. */
export const smtpTransport: SystemMailTransport = (env) => {
  try {
    return smtpSystemMailerFromEnv(env);
  } catch (error) {
    if (!(error instanceof SmtpSystemMailConfigurationError)) throw error;
    throw new ConfigurationError(error.variable, error.problem);
  }
};

/** The signed system mailer of an environment, or the refusal of its settings: read once. */
export type ParsedSystemMail =
  | { readonly mailer: SystemMailer; readonly refusal: null }
  | { readonly mailer: null; readonly refusal: ConfigurationError };

/** Reads system mail's settings and builds its transport, once per environment. */
export function parseSystemMail(
  env: Environment,
  transport: SystemMailTransport,
): ParsedSystemMail {
  try {
    return { mailer: signingSystemMailer(transport(env), mailLogoUrlFromEnv(env)), refusal: null };
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    return { mailer: null, refusal: error };
  }
}

/** The signed system mailer: a missing or malformed setting throws, naming it. */
export function systemMailerNow(parsed: ParsedSystemMail): SystemMailer {
  if (parsed.refusal !== null) throw parsed.refusal;
  return parsed.mailer;
}

/**
 * The system mailer whose refusal waits for a mail, so what mails only now and then never stops
 * the rest from serving. Unconfigured, each mail is refused with a reason that names the setting.
 */
export function deferredSystemMailer(parsed: ParsedSystemMail): SystemMailer {
  return {
    async send(mail) {
      if (parsed.refusal !== null) {
        return { status: "rejected", providerReason: `${parsed.refusal.variable}_not_configured` };
      }
      return parsed.mailer.send(mail);
    },
  };
}

/**
 * How invitations reach invitees (ADR 0070): by system mail where the installation configures it;
 * with neither `SMTP_URL` nor `SYSTEM_MAIL_FROM`, the link goes to the inviting admin. One of the
 * two alone mails, and each mail is refused naming the other, so a half-done setup is not taken
 * for no system mail.
 */
export function invitationDelivery(env: Environment, parsed: ParsedSystemMail): InvitationDelivery {
  const origin = appOrigin(env);
  const noSystemMail = (env.SMTP_URL ?? "") === "" && (env.SYSTEM_MAIL_FROM ?? "") === "";
  return noSystemMail
    ? linkInvitationDelivery(origin)
    : emailInvitationDelivery(origin, deferredSystemMailer(parsed));
}
