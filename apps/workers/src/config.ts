// SPDX-License-Identifier: AGPL-3.0-only
// The Worker's settings: `composition` parses them (ADR 0079, decision 1), and this root builds
// the Cloudflare adapters they configure (the system mailer, the webhook cipher).
import {
  CloudflareSystemMailConfigurationError,
  cloudflareSystemMailerFromEnv,
} from "@customer-lite/adapter-cloudflare";
import {
  createSecretCipher,
  SecretKeyConfigurationError,
  secretKeyRingFromEnv,
} from "@customer-lite/adapter-webcrypto";
import {
  appOrigin,
  ConfigurationError,
  isCloudMode,
  mailLogoUrlFromEnv,
} from "@customer-lite/composition";
import {
  emailInvitationDelivery,
  linkInvitationDelivery,
  signingSystemMailer,
  type InvitationDelivery,
  type SecretCipher,
  type SystemMailer,
} from "@customer-lite/core";
import type { WorkerEnv } from "./env";

export {
  appOrigin,
  ConfigurationError,
  directMemberAddFromEnv,
  EMAIL_PROVIDERS,
  emailProviderConfigFromEnv,
  engagementMaxCountFromEnv,
  engagementWindowsFromEnv,
  helpLinksFromEnv,
  installationAdminsFromEnv,
  isCloudMode,
  linkTrackingFromEnv,
  MAIL_LOGO_PATH,
  mailFromLabelFromEnv,
  mailLogoUrlFromEnv,
  maxWorkspacesPerUserFromEnv,
  mcpOAuthFromEnv,
  purgeGraceDaysFromEnv,
  sendConfirmationFromEnv,
  sendingDomainLimitsFromEnv,
  servedOrigins,
  signInListFromEnv,
  signInSettingsFromEnv,
  turnstileKeysFromEnv,
  webhookLinkOriginsFromEnv,
  webhookOwnHosts,
  type ServedOrigins,
} from "@customer-lite/composition";

/** The signed system mailer, built now: a missing or malformed setting throws a ConfigurationError naming it. */
export function systemMailerFromEnv(env: WorkerEnv): SystemMailer {
  try {
    return signingSystemMailer(cloudflareSystemMailerFromEnv(env), mailLogoUrlFromEnv(env));
  } catch (error) {
    if (!(error instanceof CloudflareSystemMailConfigurationError)) throw error;
    throw new ConfigurationError(error.variable, error.problem);
  }
}

/**
 * How invitations reach invitees (ADR 0070): by system mail, built for each mail, on the managed
 * service always and on a self-hosted installation that configures it. A self-hosted installation
 * with neither `SYSTEM_MAIL` nor `SYSTEM_MAIL_FROM` set hands the link to the inviting admin
 * instead. One that sets only one of them mails, and each mail is refused with a reason that
 * names the missing setting, so a half-done setup is not mistaken for no system mail.
 */
export function invitationDeliveryFromEnv(env: WorkerEnv): InvitationDelivery {
  const origin = appOrigin(env);
  const noSystemMail = env.SYSTEM_MAIL === undefined && (env.SYSTEM_MAIL_FROM ?? "") === "";
  return noSystemMail && !isCloudMode(env)
    ? linkInvitationDelivery(origin)
    : emailInvitationDelivery(origin, deferredSystemMailerFromEnv(env));
}

/**
 * The system mailer, built for each mail rather than up front, so what mails only now and then
 * (sign-in codes, closure notices) never stops the rest from serving. Unconfigured, every mail is
 * refused with a reason that names the setting.
 */
export function deferredSystemMailerFromEnv(env: WorkerEnv): SystemMailer {
  return {
    async send(mail) {
      let mailer: SystemMailer;
      try {
        mailer = cloudflareSystemMailerFromEnv(env);
      } catch (error) {
        if (!(error instanceof CloudflareSystemMailConfigurationError)) throw error;
        return { status: "rejected", providerReason: `${error.variable}_not_configured` };
      }
      return signingSystemMailer(mailer, mailLogoUrlFromEnv(env)).send(mail);
    },
  };
}

/**
 * The cipher of webhook signing secrets (ADR 0059), from `SECRET_KEK_ID` and the `SECRET_KEK_<kid>`
 * keys; null while `SECRET_KEK_ID` is unset. A key that cannot be used is a ConfigurationError
 * naming its variable, which the Worker logs and then serves without webhooks.
 */
export function webhookCipherFromEnv(env: WorkerEnv): SecretCipher | null {
  let keys;
  try {
    // The keys are named by their kid, so the variables are read by name.
    keys = secretKeyRingFromEnv(env as unknown as Record<string, unknown>);
  } catch (error) {
    if (!(error instanceof SecretKeyConfigurationError)) throw error;
    throw new ConfigurationError(error.variable, error.problem);
  }
  return keys === null ? null : createSecretCipher(keys);
}
