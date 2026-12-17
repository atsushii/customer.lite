// SPDX-License-Identifier: AGPL-3.0-only
// What every root reads its settings with (ADR 0079, decision 23): environment variables with the
// Worker's names and meanings, each a string or unset, whatever else the root's environment holds.

/** The settings `composition` parses, by variable name. */
export type SettingName =
  | "ADMIN_EMAILS"
  | "ALLOWED_EMAILS"
  | "API_ORIGIN"
  | "APP_ORIGIN"
  | "BETTER_AUTH_SECRET"
  | "BOOTSTRAP_TOKEN"
  | "CHANGELOG_URL"
  | "CONTACT_URL"
  | "CUSTOMER_LITE_CLOUD"
  | "DNS_RESOLVER"
  | "DOCS_URL"
  | "DOH_URL"
  | "EMAIL_PROVIDER"
  | "ENGAGEMENT_BURST_WINDOW"
  | "ENGAGEMENT_MAX_COUNT_PER_MESSAGE"
  | "ENGAGEMENT_PREFETCH_WINDOW"
  | "FAKE_EMAIL_DUPLICATE_WEBHOOKS"
  | "FAKE_EMAIL_WEBHOOK_SECRET"
  | "GOOGLE_CLIENT_ID"
  | "GOOGLE_CLIENT_SECRET"
  | "MAIL_FROM_LABEL"
  | "MAX_WORKSPACES_PER_USER"
  | "MCP_OAUTH"
  | "MCP_ORIGIN"
  | "OPERATOR_TOKEN"
  | "PROVIDER_PROVISIONING"
  | "PROVISIONING_CALL_LIMITS"
  | "PROVISIONING_INTERVAL_MS"
  | "PROVISIONING_PROBE_DOMAIN"
  | "SENDING_DOMAINS_ADDED_PER_DAY"
  | "SENDING_DOMAINS_PER_WORKSPACE"
  | "SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE"
  | "SEND_APPROVAL_DAILY_LINK_CAP"
  | "SEND_APPROVAL_DELIVERY"
  | "SEND_CONFIRMATION_RATE_LIMIT"
  | "SEND_CONFIRMATION_TTL"
  | "SES_ACCESS_KEY_ID"
  | "SES_ACCOUNT_ID"
  | "SES_CONFIGURATION_SET_MARKETING"
  | "SES_CONFIGURATION_SET_TRANSACTIONAL"
  | "SES_EVENTS_SECRET"
  | "SES_PROVISIONING_ACCESS_KEY_ID"
  | "SES_PROVISIONING_SECRET_ACCESS_KEY"
  | "SES_REGION"
  | "SES_REGIONS"
  | "SES_SECRET_ACCESS_KEY"
  | "SIGN_IN_OPEN"
  | "SOURCE_URL"
  | "STATUS_URL"
  | "TENANT_PREFIX"
  | "TRACKER_BLOCKED_PROJECTS"
  | "TRACKER_DEDUPE_WINDOW"
  | "TRACKING_ORIGIN"
  | "TRACKING_SIGNING_KEYS"
  | "TURNSTILE_SECRET_KEY"
  | "TURNSTILE_SITE_KEY"
  | "WORKSPACE_PURGE_GRACE_DAYS";

/**
 * A root's settings as a plain record of strings: the Worker's `env`, or the process environment
 * on Node. An unset variable is absent or undefined.
 */
export type Settings = Readonly<Partial<Record<SettingName, string>>>;

/** A missing or refused setting. The message names the variable, never its value. */
export class ConfigurationError extends Error {
  override readonly name = "ConfigurationError";
  constructor(
    readonly variable: string,
    problem: string,
  ) {
    super(`${variable} ${problem}`);
  }
}

/** `value` as a positive integer in digits, or `fallback` when unset or empty. */
export function positiveIntegerSetting(
  variable: string,
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value === "") return fallback;
  // Digits only: Number() would also read " 3", "1e1", and "0x3".
  const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ConfigurationError(variable, "must be a positive integer");
  }
  return parsed;
}
