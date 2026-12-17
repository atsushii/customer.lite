// SPDX-License-Identifier: AGPL-3.0-only
export {
  parseSmtpUrl,
  SmtpSystemMailConfigurationError,
  type SmtpServerSettings,
} from "./smtp-settings";
export {
  createSmtpSystemMailer,
  smtpSystemMailerFromEnv,
  type SmtpSystemMailEnv,
  type SmtpSystemMailerOptions,
} from "./system-mailer";
