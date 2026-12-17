// SPDX-License-Identifier: AGPL-3.0-only
import type { Allowlist } from "@customer-lite/adapter-auth-better-auth";
import { FAKE_PROVIDER_NAME } from "@customer-lite/adapter-email-fake";
import {
  SES_PROVIDER_NAME,
  sesEventsConfigFromEnv,
  sesRegionsFromEnv,
  sesSendConfigFromEnv,
  type SesEventsConfig,
  type SesSendConfig,
} from "@customer-lite/adapter-email-ses";
import {
  CREDENTIAL_PREFIXES,
  adminEmailApprovers,
  callerRecipients,
  emailApprovalDelivery,
  linkOrigins,
  linkTracking,
  listedApprovers,
  normalizeApproverEmail,
  MAX_PURGE_GRACE_DAYS,
  pairSendApproval,
  parsePurgeGraceDays,
  readOrigin,
  responseApprovalDelivery,
  trackingKeysFromConfig,
  TrackingSettingError,
  workspaceAdminApprovers,
  type Approver,
  type ControlStore,
  type LinkOrigins,
  type LinkTracking,
  type SendApprovalDeps,
  type SendConfirmationDeps,
  type ProviderRegions,
  type SystemMailer,
  DEFAULT_ENGAGEMENT_MAX_COUNT_PER_MESSAGE,
  DEFAULT_ENGAGEMENT_WINDOW_SECONDS,
  type EngagementWindows,
  DEFAULT_SENDING_DOMAIN_LIMITS,
  type SendingDomainLimits,
} from "@customer-lite/core";
import { ConfigurationError, positiveIntegerSetting, type Settings } from "./settings";

/** The approval links after which a project mints none until the next UTC day, unless `SEND_APPROVAL_DAILY_LINK_CAP` says otherwise. */
export const DEFAULT_DAILY_APPROVAL_LINK_CAP = 50;

/** Workspaces one user may create unless `MAX_WORKSPACES_PER_USER` says otherwise (ADR 0041). */
export const DEFAULT_MAX_WORKSPACES_PER_USER = 3;

/**
 * `WORKSPACE_PURGE_GRACE_DAYS` (ADR 0064): the days from a workspace's closure to the earliest
 * purge, 7 when unset; a value that is not a whole number up to 14 refuses to serve.
 */
export function purgeGraceDaysFromEnv(env: Settings): number {
  const days = parsePurgeGraceDays(env.WORKSPACE_PURGE_GRACE_DAYS);
  if (days === null) {
    throw new ConfigurationError(
      "WORKSPACE_PURGE_GRACE_DAYS",
      `must be a whole number of days from 0 to ${MAX_PURGE_GRACE_DAYS}`,
    );
  }
  return days;
}

/** `MAX_WORKSPACES_PER_USER`: how many workspaces one user may create. */
export function maxWorkspacesPerUserFromEnv(env: Settings): number {
  const value = env.MAX_WORKSPACES_PER_USER ?? "";
  if (value === "") return DEFAULT_MAX_WORKSPACES_PER_USER;
  // Digits only: Number() would also read " 3", "1e1", and "0x3".
  const max = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new ConfigurationError("MAX_WORKSPACES_PER_USER", "must be a positive integer");
  }
  return max;
}

/**
 * The limits on a workspace's sending domains (ADR 0039): `SENDING_DOMAINS_PER_WORKSPACE`,
 * `SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE`, and `SENDING_DOMAINS_ADDED_PER_DAY`, each a positive
 * integer, and core's default where unset. An unverified limit set above the claim-holding one is
 * refused.
 */
export function sendingDomainLimitsFromEnv(env: Settings): SendingDomainLimits {
  const maxClaimHolding = positiveIntegerFromEnv(
    env,
    "SENDING_DOMAINS_PER_WORKSPACE",
    DEFAULT_SENDING_DOMAIN_LIMITS.maxClaimHolding,
  );
  const limits = {
    maxClaimHolding,
    // Unset, it is core's default, or the claim-holding limit where that is set lower.
    maxUnverified: positiveIntegerFromEnv(
      env,
      "SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE",
      Math.min(DEFAULT_SENDING_DOMAIN_LIMITS.maxUnverified, maxClaimHolding),
    ),
    maxAddsPerDay: positiveIntegerFromEnv(
      env,
      "SENDING_DOMAINS_ADDED_PER_DAY",
      DEFAULT_SENDING_DOMAIN_LIMITS.maxAddsPerDay,
    ),
  };
  // Unverified domains are claim-holding ones too, so a higher limit on them would have no effect.
  if (limits.maxUnverified > limits.maxClaimHolding) {
    throw new ConfigurationError(
      "SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE",
      "must not exceed SENDING_DOMAINS_PER_WORKSPACE",
    );
  }
  return limits;
}

/** `MAIL_FROM_LABEL` when unset (ADR 0039's amendment of 2026-11-28). */
export const DEFAULT_MAIL_FROM_LABEL = "bounce";
/** One DNS label in lower case: letters, digits, and inner hyphens, at most 63 characters. */
const MAIL_FROM_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * `MAIL_FROM_LABEL`: the label each new sending domain's MAIL FROM name is `<label>.<domain>` with
 * (ADR 0039), recorded on the domain at add, so a change moves no existing domain. One lower-case
 * DNS label; `bounce` when unset or empty.
 */
export function mailFromLabelFromEnv(env: Settings): string {
  const value = env.MAIL_FROM_LABEL ?? "";
  if (value === "") return DEFAULT_MAIL_FROM_LABEL;
  if (!MAIL_FROM_LABEL.test(value)) {
    throw new ConfigurationError(
      "MAIL_FROM_LABEL",
      "must be one DNS label: lower-case letters, digits, and inner hyphens, at most 63 characters",
    );
  }
  return value;
}

/** A setting that holds a positive integer in digits, or `fallback` when unset or empty. */
function positiveIntegerFromEnv(
  env: Settings,
  variable:
    | "SEND_CONFIRMATION_TTL"
    | "SEND_CONFIRMATION_RATE_LIMIT"
    | "ENGAGEMENT_PREFETCH_WINDOW"
    | "ENGAGEMENT_BURST_WINDOW"
    | "ENGAGEMENT_MAX_COUNT_PER_MESSAGE"
    | "SENDING_DOMAINS_PER_WORKSPACE"
    | "SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE"
    | "SENDING_DOMAINS_ADDED_PER_DAY",
  fallback: number,
): number {
  return positiveIntegerSetting(variable, env[variable], fallback);
}

/** Seconds a send confirmation token is valid unless `SEND_CONFIRMATION_TTL` says otherwise (ADR 0050). */
export const DEFAULT_SEND_CONFIRMATION_TTL_SECONDS = 15 * 60;

/** Tokens a project may be issued per hour unless `SEND_CONFIRMATION_RATE_LIMIT` says otherwise (ADR 0050). */
export const DEFAULT_SEND_CONFIRMATION_RATE_LIMIT = 60;

/** The tokens of preview-then-confirm (ADR 0050): their lifetime and the per-project issuance limit. */
export function sendConfirmationFromEnv(env: Settings): SendConfirmationDeps {
  const ttlSeconds = positiveIntegerFromEnv(
    env,
    "SEND_CONFIRMATION_TTL",
    DEFAULT_SEND_CONFIRMATION_TTL_SECONDS,
  );
  return {
    ttlMs: ttlSeconds * 1000,
    issuedPerHour: positiveIntegerFromEnv(
      env,
      "SEND_CONFIRMATION_RATE_LIMIT",
      DEFAULT_SEND_CONFIRMATION_RATE_LIMIT,
    ),
  };
}

/** The store's timing rules for recorded clicks (ADR 0046), from seconds. */
export function engagementWindowsFromEnv(env: Settings): EngagementWindows {
  const seconds = DEFAULT_ENGAGEMENT_WINDOW_SECONDS;
  return {
    prefetchMs: positiveIntegerFromEnv(env, "ENGAGEMENT_PREFETCH_WINDOW", seconds.prefetch) * 1000,
    burstMs: positiveIntegerFromEnv(env, "ENGAGEMENT_BURST_WINDOW", seconds.burst) * 1000,
  };
}

/** The most recorded clicks a message keeps (ADR 0047). */
export function engagementMaxCountFromEnv(env: Settings): number {
  return positiveIntegerFromEnv(
    env,
    "ENGAGEMENT_MAX_COUNT_PER_MESSAGE",
    DEFAULT_ENGAGEMENT_MAX_COUNT_PER_MESSAGE,
  );
}

/** Any non-empty `CUSTOMER_LITE_CLOUD` selects the managed service's behaviour. */
export function isCloudMode(env: Pick<Settings, "CUSTOMER_LITE_CLOUD">): boolean {
  return (env.CUSTOMER_LITE_CLOUD ?? "") !== "";
}

/**
 * An origin setting's value: an http(s) origin without a path, read by the same
 * rules as the tracking origin and the links it rewrites (core's `readOrigin`).
 */
function checkedOrigin(
  value: string,
  variable: "APP_ORIGIN" | "API_ORIGIN" | "MCP_ORIGIN" | "TRACKING_ORIGIN",
): string {
  if (!URL.canParse(value)) throw new ConfigurationError(variable, "is not a URL");
  try {
    readOrigin(variable, value);
  } catch {
    throw new ConfigurationError(variable, "must be an http(s) origin without a path");
  }
  return value;
}

/** `APP_ORIGIN`: where approval links and the unsubscribe links of marketing mail point. */
export function appOrigin(env: Settings): string {
  const value = env.APP_ORIGIN ?? "";
  if (value === "") throw new ConfigurationError("APP_ORIGIN", "is not set");
  return checkedOrigin(value, "APP_ORIGIN");
}

/** The origins the installation serves (ADR 0053): the app's, the public REST API's, and MCP's. */
export interface ServedOrigins {
  app: string;
  api: string;
  mcp: string;
}

/**
 * `APP_ORIGIN`, `API_ORIGIN`, and `MCP_ORIGIN` (ADR 0053); each of the last two
 * is `APP_ORIGIN` when unset or empty.
 */
export function servedOrigins(env: Settings): ServedOrigins {
  const app = appOrigin(env);
  const optional = (variable: "API_ORIGIN" | "MCP_ORIGIN") => {
    const value = env[variable] ?? "";
    return value === "" ? app : checkedOrigin(value, variable);
  };
  return { app, api: optional("API_ORIGIN"), mcp: optional("MCP_ORIGIN") };
}

/** What a link of Help or Source code that is a web page takes. */
const WEB = {
  schemes: ["https:", "http:"],
  rule: "must be an http(s) URL without a user name or password",
};

/** The settings of Help's links and Source code's: which link each names, and the URLs it takes. */
const HELP_LINK_SETTINGS = [
  ["DOCS_URL", "docs", WEB],
  ["CHANGELOG_URL", "changelog", WEB],
  ["STATUS_URL", "status", WEB],
  [
    "CONTACT_URL",
    "contact",
    {
      schemes: [...WEB.schemes, "mailto:"],
      rule: "must be an http(s) URL without a user name or password, or a mailto: one",
    },
  ],
  ["SOURCE_URL", "source", WEB],
] as const;

/** The links of Help, and Source code beside it, the installation configures. */
export type HelpLinks = Partial<Record<(typeof HELP_LINK_SETTINGS)[number][1], string>>;

/**
 * The links of Help in the dashboard (`DOCS_URL`, `CHANGELOG_URL`, `STATUS_URL`, `CONTACT_URL`),
 * and Source code beside it (`SOURCE_URL`). Each is an http(s) URL without a user name or
 * password, or for `CONTACT_URL` also a `mailto:` one, named as parsed. An unset or empty one is
 * left out, and so is one that is not such a URL, which is `refused` and logged: a wrong link never
 * stops the dashboard.
 */
export function helpLinksFromEnv(env: Settings): {
  links: HelpLinks;
  refused: ConfigurationError[];
} {
  const links: HelpLinks = {};
  const refused: ConfigurationError[] = [];
  for (const [variable, link, { schemes, rule }] of HELP_LINK_SETTINGS) {
    const value = env[variable] ?? "";
    if (value === "") continue;
    // Every page names it, the sign-in page too, so a URL carrying a login is refused.
    const url = URL.canParse(value) ? new URL(value) : null;
    if (
      url !== null &&
      schemes.includes(url.protocol) &&
      url.username === "" &&
      url.password === ""
    )
      links[link] = url.href;
    else refused.push(new ConfigurationError(variable, rule));
  }
  return { links, refused };
}

/** Whether `EMAIL_PROVIDER` selects a provider that sends real mail, whose links must all be `https:`. */
function sendsRealMail(env: Settings): boolean {
  const name = env.EMAIL_PROVIDER ?? "";
  return name !== "" && name !== FAKE_PROVIDER_NAME;
}

/**
 * How delivery rewrites links to the tracker (ADR 0055): `TRACKING_ORIGIN` and
 * `TRACKING_SIGNING_KEYS`, or null, tracking off, while either is unset or
 * empty. Core refuses a tracking origin on a host the installation serves (the app,
 * API, or MCP host); a host served by another deployment, such as a public site,
 * is the deployment's to keep apart; it must also be `https:` with any email provider but
 * fake, as the unsubscribe link must be.
 */
export function linkTrackingFromEnv(env: Settings): LinkTracking | null {
  const origin = env.TRACKING_ORIGIN ?? "";
  const keys = env.TRACKING_SIGNING_KEYS ?? "";
  if (origin === "" || keys === "") return null;
  const trackingOrigin = checkedOrigin(origin, "TRACKING_ORIGIN");
  if (sendsRealMail(env) && !trackingOrigin.startsWith("https:")) {
    throw new ConfigurationError(
      "TRACKING_ORIGIN",
      "must be an https: origin with any email provider but fake",
    );
  }
  const served = servedOrigins(env);
  try {
    return linkTracking({
      keys: trackingKeysFromConfig(keys),
      trackingOrigin,
      appOrigin: served.app,
      otherServedOrigins: [served.api, served.mcp],
    });
  } catch (error) {
    if (!(error instanceof TrackingSettingError)) throw error;
    throw new ConfigurationError(error.variable, error.problem);
  }
}

/**
 * The link rules a `message.clicked` event's `link.url` is found by (ADR 0059): `APP_ORIGIN`'s
 * host and `TRACKING_ORIGIN`, read without the signing keys, which the webhook consumer never
 * uses, so a key ring delivery refuses never holds back a webhook batch. The numbering of links
 * is the same with or without a tracking origin; only a link to the tracker itself differs.
 */
export function webhookLinkOriginsFromEnv(env: Settings): LinkOrigins {
  const origin = env.TRACKING_ORIGIN ?? "";
  return linkOrigins({
    appOrigin: appOrigin(env),
    trackingOrigin: origin === "" ? null : checkedOrigin(origin, "TRACKING_ORIGIN"),
  });
}

/**
 * How send approval links are chosen and reach approvers (ADR 0033). `email`,
 * the default, mails them to the workspace's admins whose address sign-in
 * admits (`admitted`), or to the addresses of `ADMIN_EMAILS`, through the
 * system mailer, which the root builds (`systemMailer`) only then, so a self-host using `response`
 * needs no system mail. `response` returns the link
 * to the caller; the cloud mode refuses it, because there the caller of
 * `workflows.activate` must not receive the link, and `ADMIN_EMAILS` with it is
 * refused as a setting that would have no effect.
 */
export function sendApprovalFromEnv(
  env: Settings,
  controlStore: ControlStore,
  admitted: (email: string) => Promise<boolean>,
  systemMailer: () => SystemMailer,
): SendApprovalDeps {
  const mode = env.SEND_APPROVAL_DELIVERY ?? "";
  if (mode !== "" && mode !== "email" && mode !== "response") {
    throw new ConfigurationError("SEND_APPROVAL_DELIVERY", "must be email or response");
  }
  if (mode === "response" && isCloudMode(env)) {
    throw new ConfigurationError(
      "SEND_APPROVAL_DELIVERY",
      "cannot be response in cloud mode (CUSTOMER_LITE_CLOUD is set)",
    );
  }
  const cap = env.SEND_APPROVAL_DAILY_LINK_CAP;
  const dailyLinkCap =
    cap === undefined || cap === "" ? DEFAULT_DAILY_APPROVAL_LINK_CAP : Number(cap);
  if (!Number.isSafeInteger(dailyLinkCap) || dailyLinkCap < 1) {
    throw new ConfigurationError("SEND_APPROVAL_DAILY_LINK_CAP", "must be a positive integer");
  }
  const origin = appOrigin(env);
  const admins = adminEmailsFromEnv(env);
  if (mode === "response") {
    if (admins !== null) {
      throw new ConfigurationError(
        "ADMIN_EMAILS",
        "cannot be set with SEND_APPROVAL_DELIVERY=response, which gives the link to the caller",
      );
    }
    return {
      recipients: callerRecipients,
      delivery: responseApprovalDelivery(origin),
      dailyLinkCap,
    };
  }
  return pairSendApproval({
    recipients:
      admins === null ? workspaceAdminApprovers(controlStore, admitted) : listedApprovers(admins),
    delivery: emailApprovalDelivery(origin, systemMailer()),
    dailyLinkCap,
  });
}

/**
 * The approvers of `ADMIN_EMAILS`, or null when it is unset. A self-hosted
 * installation may list them there (ADR 0033): they then approve for every
 * workspace, in place of the workspace's own admins. The
 * cloud mode refuses it, because one list for every workspace would let one
 * customer's approver decide another's approvals.
 */
export function adminEmailsFromEnv(env: Settings): Approver[] | null {
  const value = env.ADMIN_EMAILS ?? "";
  if (value.trim() === "") return null;
  if (isCloudMode(env)) {
    throw new ConfigurationError(
      "ADMIN_EMAILS",
      "cannot be set in cloud mode (CUSTOMER_LITE_CLOUD is set)",
    );
  }
  const approvers = adminEmailApprovers(value);
  if (approvers === null) {
    throw new ConfigurationError(
      "ADMIN_EMAILS",
      "must be a comma-separated list of email addresses",
    );
  }
  if (approvers.length === 0) throw new ConfigurationError("ADMIN_EMAILS", "lists no addresses");
  return approvers;
}

/**
 * The addresses of `ADMIN_EMAILS` in normal form, whose users are `admin` of
 * every workspace of a self-hosted installation (ADR 0041); empty when it is
 * unset. The cloud mode refuses the variable.
 */
export function installationAdminsFromEnv(env: Settings): string[] {
  return adminEmailsFromEnv(env)?.map((admin) => admin.email) ?? [];
}

/** The email providers `EMAIL_PROVIDER` may name; the first is the default. */
export const EMAIL_PROVIDERS = [FAKE_PROVIDER_NAME, SES_PROVIDER_NAME] as const;

/**
 * The selected email provider's settings, parsed once per request. `regions`
 * is what the operator endpoints write against (ADR 0037): with `ses`, the
 * very `send.regions` the adapter sends through, so the two cannot differ.
 */
export type EmailProviderConfig =
  | { name: typeof FAKE_PROVIDER_NAME; regions: ProviderRegions | null }
  | {
      name: typeof SES_PROVIDER_NAME;
      regions: ProviderRegions;
      send: SesSendConfig;
      events: SesEventsConfig;
    };

/**
 * `EMAIL_PROVIDER` and its settings (ADR 0034). `fake`, the default, needs
 * none. Any other provider needs an `https:` `APP_ORIGIN`, because RFC 8058
 * needs an HTTPS one-click unsubscribe link (ADR 0036).
 */
export function emailProviderConfigFromEnv(env: Settings): EmailProviderConfig {
  const name = env.EMAIL_PROVIDER ?? "";
  if (!sendsRealMail(env)) {
    return { name: FAKE_PROVIDER_NAME, regions: providerRegionsFromEnv(env) };
  }
  if (name !== SES_PROVIDER_NAME) {
    throw new ConfigurationError("EMAIL_PROVIDER", `must be ${EMAIL_PROVIDERS.join(" or ")}`);
  }
  if (new URL(appOrigin(env)).protocol !== "https:") {
    throw new ConfigurationError(
      "APP_ORIGIN",
      "must be an https: origin with any email provider but fake (RFC 8058)",
    );
  }
  const variables = {
    SES_REGION: env.SES_REGION,
    SES_REGIONS: env.SES_REGIONS,
    SES_ACCESS_KEY_ID: env.SES_ACCESS_KEY_ID,
    SES_SECRET_ACCESS_KEY: env.SES_SECRET_ACCESS_KEY,
    SES_CONFIGURATION_SET_TRANSACTIONAL: env.SES_CONFIGURATION_SET_TRANSACTIONAL,
    SES_CONFIGURATION_SET_MARKETING: env.SES_CONFIGURATION_SET_MARKETING,
    SES_EVENTS_SECRET: env.SES_EVENTS_SECRET,
    SES_ACCOUNT_ID: env.SES_ACCOUNT_ID,
  };
  const send = sesSendConfigFromEnv(variables);
  return { name, regions: send.regions, send, events: sesEventsConfigFromEnv(variables) };
}

/**
 * With the fake provider, the provider Regions a workspace may be assigned
 * (ADR 0037): from `SES_REGION` and `SES_REGIONS`, or none when both are unset.
 */
function providerRegionsFromEnv(env: Settings): ProviderRegions | null {
  if ((env.SES_REGION ?? "") === "" && (env.SES_REGIONS ?? "") === "") return null;
  return sesRegionsFromEnv({ SES_REGION: env.SES_REGION, SES_REGIONS: env.SES_REGIONS });
}

/** What sign-in needs from the environment (ADR 0040), checked when an auth route is served. */
export interface SignInSettings {
  secret: string;
  appOrigin: string;
  google: { clientId: string; clientSecret: string } | null;
  /** `ALLOWED_EMAILS` ∪ `ADMIN_EMAILS` in normal form, or open with `SIGN_IN_OPEN`. */
  allowlist: Allowlist;
  bootstrapToken: string | null;
  /** Turnstile's widget keys (ADR 0040); null, code requests need no token. */
  turnstile: TurnstileKeys | null;
}

/** Cloudflare Turnstile's widget keys: the site key the sign-in page renders with, and the secret Siteverify checks with. */
export interface TurnstileKeys {
  siteKey: string;
  secretKey: string;
}

/** What a Turnstile key may hold: no space, quote, or anything else a pasted value would bring along. */
const TURNSTILE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const BOOTSTRAP_TOKEN_PATTERN = new RegExp(
  `^${CREDENTIAL_PREFIXES.bootstrap}[A-Za-z0-9_-]{32,128}$`,
);

/** Comma-separated addresses in normal form, or null when the variable is unset; never empty. */
function emailListFromEnv(variable: string, value: string | undefined): Set<string> | null {
  if ((value ?? "").trim() === "") return null;
  const emails = new Set<string>();
  for (const entry of value!.split(",")) {
    if (entry.trim() === "") continue;
    const email = normalizeApproverEmail(entry);
    if (email === null) {
      throw new ConfigurationError(variable, "must be a comma-separated list of email addresses");
    }
    emails.add(email);
  }
  // Only separators (",", ", ,"): a mistake, not a list that admits nobody.
  if (emails.size === 0) throw new ConfigurationError(variable, "lists no addresses");
  return emails;
}

/**
 * Sign-in's settings (ADR 0040). Both targets fail closed. The managed service
 * lets in only `ALLOWED_EMAILS`, or anyone with `SIGN_IN_OPEN=true` and Turnstile's
 * keys, and has no sign-in with neither. A self-hosted
 * installation lets in only `ALLOWED_EMAILS` ∪ `ADMIN_EMAILS` and has no
 * sign-in with neither. `BOOTSTRAP_TOKEN` and `ADMIN_EMAILS` are self-hosted
 * only; `SIGN_IN_OPEN` is cloud only.
 */
export function signInSettingsFromEnv(env: Settings): SignInSettings {
  const secret = env.BETTER_AUTH_SECRET ?? "";
  if (secret.length < 32) {
    throw new ConfigurationError("BETTER_AUTH_SECRET", "must be set to at least 32 characters");
  }
  const google = googleClientFromEnv(env);
  const bootstrapToken = (env.BOOTSTRAP_TOKEN ?? "") === "" ? null : env.BOOTSTRAP_TOKEN!;
  if (bootstrapToken !== null) {
    if (isCloudMode(env)) {
      throw new ConfigurationError(
        "BOOTSTRAP_TOKEN",
        "cannot be set in cloud mode (CUSTOMER_LITE_CLOUD is set)",
      );
    }
    if (!BOOTSTRAP_TOKEN_PATTERN.test(bootstrapToken)) {
      throw new ConfigurationError(
        "BOOTSTRAP_TOKEN",
        `must be ${CREDENTIAL_PREFIXES.bootstrap} and 32 to 128 letters, digits, _ or -`,
      );
    }
  }
  const allowed = emailListFromEnv("ALLOWED_EMAILS", env.ALLOWED_EMAILS);
  const admins = adminEmailsFromEnv(env)?.map((a) => a.email) ?? null;
  const open = signInOpenFromEnv(env);
  const turnstile = turnstileKeysFromEnv(env);
  if (isCloudMode(env)) {
    if (open && allowed !== null) {
      throw new ConfigurationError("SIGN_IN_OPEN", "cannot be set with ALLOWED_EMAILS");
    }
    if (!open && allowed === null) {
      throw new ConfigurationError(
        "ALLOWED_EMAILS",
        "or SIGN_IN_OPEN=true must be set in cloud mode: sign-in is closed until then",
      );
    }
  } else {
    if (open) {
      throw new ConfigurationError(
        "SIGN_IN_OPEN",
        "can be set only in cloud mode (a self-hosted installation lists who may sign in)",
      );
    }
    if (allowed === null && admins === null) {
      throw new ConfigurationError(
        "ALLOWED_EMAILS",
        "or ADMIN_EMAILS must list who may sign in to a self-hosted installation",
      );
    }
  }
  // Only the managed service gets here open: open sign-up needs Turnstile.
  if (open && turnstile === null) {
    throw new ConfigurationError(
      "TURNSTILE_SITE_KEY",
      "and TURNSTILE_SECRET_KEY must be set with SIGN_IN_OPEN: open sign-up needs Turnstile",
    );
  }
  return {
    secret,
    appOrigin: appOrigin(env),
    google,
    // The checks above leave open only cloud mode with SIGN_IN_OPEN and no list.
    allowlist: open
      ? { mode: "open" }
      : { mode: "list", emails: new Set([...(allowed ?? []), ...(admins ?? [])]) },
    bootstrapToken,
    turnstile,
  };
}

/** Google's OAuth client for sign-in, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: both or neither. */
export function googleClientFromEnv(env: Settings): SignInSettings["google"] {
  const clientId = env.GOOGLE_CLIENT_ID ?? "";
  const clientSecret = env.GOOGLE_CLIENT_SECRET ?? "";
  if ((clientId === "") !== (clientSecret === "")) {
    throw new ConfigurationError(
      clientId === "" ? "GOOGLE_CLIENT_ID" : "GOOGLE_CLIENT_SECRET",
      "must be set with the other Google client setting, or neither",
    );
  }
  return clientId === "" ? null : { clientId, clientSecret };
}

/** `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, both or neither. */
export function turnstileKeysFromEnv(env: Settings): TurnstileKeys | null {
  const siteKey = env.TURNSTILE_SITE_KEY ?? "";
  const secretKey = env.TURNSTILE_SECRET_KEY ?? "";
  if (siteKey === "" && secretKey === "") return null;
  if (siteKey === "" || secretKey === "") {
    throw new ConfigurationError(
      siteKey === "" ? "TURNSTILE_SITE_KEY" : "TURNSTILE_SECRET_KEY",
      "must be set with the other Turnstile key, or neither",
    );
  }
  for (const [variable, value] of [
    ["TURNSTILE_SITE_KEY", siteKey],
    ["TURNSTILE_SECRET_KEY", secretKey],
  ] as const) {
    if (!TURNSTILE_KEY_PATTERN.test(value)) {
      throw new ConfigurationError(variable, "must be a Turnstile key: letters, digits, _ or -");
    }
  }
  return { siteKey, secretKey };
}

/**
 * Whether `members.add` may add users directly (ADR 0041): only while sign-in
 * lets in a list of addresses. Closed when anyone may sign in, and when the
 * sign-in settings are invalid, which also refuses every session.
 */
export function directMemberAddFromEnv(env: Settings): boolean {
  try {
    return signInSettingsFromEnv(env).allowlist.mode === "list";
  } catch (error) {
    if (error instanceof ConfigurationError) return false;
    throw error;
  }
}

/**
 * The addresses a list lets sign in, or null when anyone may (ADR 0040), for the rule that only
 * a listed user creates a workspace or invites while a list restricts sign-in (ADR 0070). Invalid
 * sign-in settings, which also refuse every session, read as a list that names no one.
 */
export function signInListFromEnv(env: Settings): ReadonlySet<string> | null {
  try {
    const { allowlist } = signInSettingsFromEnv(env);
    return allowlist.mode === "open" ? null : allowlist.emails;
  } catch (error) {
    if (error instanceof ConfigurationError) return new Set();
    throw error;
  }
}

/** `MCP_OAUTH` (ADR 0051): off unless "true". */
export function mcpOAuthFromEnv(env: Settings): boolean {
  const value = env.MCP_OAUTH ?? "";
  if (value === "" || value === "false") return false;
  if (value !== "true")
    throw new ConfigurationError("MCP_OAUTH", 'must be "true", "false", or unset');
  return true;
}

/** `SIGN_IN_OPEN`: only "true" opens sign-in; anything but unset is a mistake worth refusing. */
function signInOpenFromEnv(env: Settings): boolean {
  const value = env.SIGN_IN_OPEN ?? "";
  if (value === "") return false;
  if (value !== "true") throw new ConfigurationError("SIGN_IN_OPEN", 'must be "true" or unset');
  return true;
}

/**
 * Where system mail's sign-off loads the logo from: the dashboard's `public/mail-logo.png`, which
 * the root serves on `APP_ORIGIN` (ADR 0029's amendment of 2026-12-02).
 */
export const MAIL_LOGO_PATH = "/mail-logo.png";

/** The logo's URL on `APP_ORIGIN`; null while that is unset or invalid, so mail is signed with the name alone. */
export function mailLogoUrlFromEnv(env: Settings): string | null {
  try {
    return new URL(MAIL_LOGO_PATH, appOrigin(env)).href;
  } catch (error) {
    if (error instanceof ConfigurationError) return null;
    throw error;
  }
}

/**
 * The installation's own hosts, which no webhook endpoint may point to (ADR 0059): those of
 * `APP_ORIGIN`, `API_ORIGIN`, `MCP_ORIGIN`, and `TRACKING_ORIGIN`. A `TRACKING_ORIGIN` that is not
 * a URL is checked only where tracking uses it, so it is skipped here rather than refused.
 */
export function webhookOwnHosts(env: Settings): string[] {
  const served = servedOrigins(env);
  const hosts = [served.app, served.api, served.mcp].map((origin) => new URL(origin).hostname);
  const tracking = env.TRACKING_ORIGIN ?? "";
  if (tracking !== "" && URL.canParse(tracking)) hosts.push(new URL(tracking).hostname);
  return [...new Set(hosts)];
}
