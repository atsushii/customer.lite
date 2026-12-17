// SPDX-License-Identifier: AGPL-3.0-only
import type { CloudflareSystemMailEnv } from "@customer-lite/adapter-cloudflare";
import type { DeliveryJob, WebhookBatchJob } from "@customer-lite/core";

/** `SYSTEM_MAIL` and `SYSTEM_MAIL_FROM` are read only with `email` approval delivery. */
export interface WorkerEnv extends CloudflareSystemMailEnv {
  PROJECTS: DurableObjectNamespace;
  DELIVERIES: Queue<DeliveryJob>;
  /**
   * The `webhooks` queue the project stores hand message event batches to (ADR 0059), which this
   * Worker also consumes. Unbound, no event is sent, and creating, rotating, and testing an
   * endpoint answer `webhooks_unavailable`.
   */
  WEBHOOKS?: Queue<WebhookBatchJob>;
  CONTROL_DB: D1Database;
  /**
   * The dashboard's static assets (apps/dashboard/dist). Unbound, the Worker
   * serves only the API, and every other path answers the API's `not_found`.
   */
  ASSETS?: Fetcher;
  /** The email provider every send goes through: `fake` (the default) or `ses` (ADR 0034). */
  EMAIL_PROVIDER?: string;
  /** Secret shared with the fake email provider for signing its webhooks. */
  FAKE_EMAIL_WEBHOOK_SECRET: string;
  /** "true" makes the fake provider deliver every webhook twice. */
  FAKE_EMAIL_DUPLICATE_WEBHOOKS?: string;
  /** The `cl_op_` token of the operator endpoints (ADR 0035); unset, they do not exist. */
  OPERATOR_TOKEN?: string;
  /** Days from a workspace's closure to the earliest purge (ADR 0064), 0 to 14; 7 when unset. */
  WORKSPACE_PURGE_GRACE_DAYS?: string;
  /** Set (to any non-empty value) on the managed service. */
  CUSTOMER_LITE_CLOUD?: string;
  /** The public origin of the app, for example `https://app.example.com`; approval and unsubscribe links point there. */
  APP_ORIGIN?: string;
  /**
   * The public origin of the REST API, inbound webhooks, provider events, and the
   * operator endpoints, for example `https://api.example.com` (ADR 0053). Unset, `APP_ORIGIN`.
   */
  API_ORIGIN?: string;
  /** The public origin of `/mcp`, the OAuth protected resource (ADR 0053). Unset, `APP_ORIGIN`. */
  MCP_ORIGIN?: string;
  /**
   * Where `docs/` is published, each page at its path (`docs/a/b.md` at `a/b/`), for example
   * `https://example.com/docs/`; Help in the dashboard links to it, its API reference and MCP
   * setup. Unset, Help has no docs links.
   */
  DOCS_URL?: string;
  /** The changelog Help in the dashboard links to. Unset, it has none. */
  CHANGELOG_URL?: string;
  /** The status page Help in the dashboard links to. Unset, it has none, and says nothing of status. */
  STATUS_URL?: string;
  /** How to reach a person, a web page or a `mailto:` address, for Help in the dashboard. Unset, it has none. */
  CONTACT_URL?: string;
  /**
   * Where the source code of the version this installation runs can be had, which the dashboard
   * keeps in sight as Source code: the offer of the AGPL's section 13 (ADR 0027), which binds an
   * installation that runs modified code to name its own source. Unset, the dashboard offers none.
   */
  SOURCE_URL?: string;
  /**
   * The public origin of the tracker, for example `https://track.example.com` (ADR 0055): a host
   * of its own, never the app's, the API's, or MCP's. Unset, or without `TRACKING_SIGNING_KEYS`,
   * no link is rewritten and no message is tracked.
   */
  TRACKING_ORIGIN?: string;
  /**
   * A secret: the JSON list `[{ "kid", "secret" }]` the tracker verifies with, the signing key
   * first (ADR 0055). The API signs with its first key, so the tracker must list that key before the API signs with it.
   */
  TRACKING_SIGNING_KEYS?: string;
  /** How send approval links reach approvers (ADR 0033): `email` (the default) or `response`. */
  SEND_APPROVAL_DELIVERY?: string;
  /**
   * Self-hosted only: comma-separated addresses that approve sends for every
   * workspace, in place of its admins, and whose users
   * are the installation admins, `admin` of every workspace (ADR 0041).
   */
  ADMIN_EMAILS?: string;
  /** Signs the session cookies and keys the sign-in HMACs (ADR 0040); a secret of at least 32 characters. */
  BETTER_AUTH_SECRET?: string;
  /** Google's OAuth client for sign-in; both or neither. Unset, Google sign-in is not offered. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * Comma-separated addresses that may sign in. Self-hosted, this or `ADMIN_EMAILS`
   * is required; on the managed service, this or `SIGN_IN_OPEN` is (ADR 0040).
   */
  ALLOWED_EMAILS?: string;
  /**
   * Cloud only: "true" opens sign-in to any address, which needs Turnstile's keys below. Unset,
   * the managed service's sign-in is closed.
   */
  SIGN_IN_OPEN?: string;
  /**
   * Cloudflare Turnstile's widget keys, both or neither (ADR 0040): with them, every sign-in code
   * request needs a token of the sign-in page's widget. Required with `SIGN_IN_OPEN`; a
   * self-hosted installation may set them too.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /**
   * "true" turns on MCP OAuth (ADR 0051): the metadata documents, the OAuth
   * routes, and grants on `/mcp`. Unset or "false", they answer 404 and `/mcp`
   * accepts project keys only. When the managed service's production may
   * turn it on: ADR 0051, production amendment of 2026-11-30.
   */
  MCP_OAUTH?: string;
  /** Self-hosted only: the `cl_boot_` token of the first-boot route; remove it once the first user exists. */
  BOOTSTRAP_TOKEN?: string;
  /**
   * The kid of the key that encrypts stored secrets, webhook signing secrets among them (ADR 0021,
   * ADR 0059). Each key is the secret `SECRET_KEK_<kid>`, the standard base64 of 32 bytes; every
   * key still set decrypts what it encrypted. Unset, webhook endpoints cannot be created
   * (`webhooks_unavailable`).
   */
  SECRET_KEK_ID?: string;
  /** The approval links after which a project mints none until the next UTC day. */
  SEND_APPROVAL_DAILY_LINK_CAP?: string;
  /** Seconds after acceptance in which a click is taken for a prefetch (ADR 0046); 60 when unset. */
  ENGAGEMENT_PREFETCH_WINDOW?: string;
  /** Seconds after a recorded click in which a click on another link is a burst (ADR 0046); 2 when unset. */
  ENGAGEMENT_BURST_WINDOW?: string;
  /** The most recorded clicks a message keeps (ADR 0047); default 100. */
  ENGAGEMENT_MAX_COUNT_PER_MESSAGE?: string;
  /** Seconds a send confirmation token is valid (ADR 0050); 900 when unset. */
  SEND_CONFIRMATION_TTL?: string;
  /** Send confirmation tokens one project may be issued per hour (ADR 0050); 60 when unset. */
  SEND_CONFIRMATION_RATE_LIMIT?: string;
  /** How many workspaces one user may create (ADR 0041); 3 when unset. */
  MAX_WORKSPACES_PER_USER?: string;
  /** Sending domains a workspace may hold a claim on (ADR 0039); 10 when unset. */
  SENDING_DOMAINS_PER_WORKSPACE?: string;
  /** Of those, how many may be not yet verified (ADR 0039); 3, or `SENDING_DOMAINS_PER_WORKSPACE` if lower, when unset. */
  SENDING_DOMAINS_UNVERIFIED_PER_WORKSPACE?: string;
  /** Sending domains a workspace may add per UTC day (ADR 0039); 10 when unset. */
  SENDING_DOMAINS_ADDED_PER_DAY?: string;
  /**
   * Who provisions sending domains (ADR 0039): `manual` (the default: the operator endpoints),
   * `fake` (in memory, for development; `manual` in cloud mode), or `ses`, with
   * `EMAIL_PROVIDER=ses` and the provisioning credential below.
   */
  PROVIDER_PROVISIONING?: string;
  /** The label of each new sending domain's MAIL FROM name, `<label>.<domain>` (ADR 0039); `bounce` when unset. */
  MAIL_FROM_LABEL?: string;
  /** With `PROVIDER_PROVISIONING=ses`: the provisioning IAM user's key, never the sending one. */
  SES_PROVISIONING_ACCESS_KEY_ID?: string;
  SES_PROVISIONING_SECRET_ACCESS_KEY?: string;
  /**
   * The `ProvisioningRunner` Durable Object, one per provider Region (ADR 0039); required unless
   * `PROVIDER_PROVISIONING` is `manual`.
   */
  PROVISIONING_RUNNERS?: DurableObjectNamespace;
  /** The least milliseconds between two provider calls of a Region's runner (ADR 0039); 1000 when unset. */
  PROVISIONING_INTERVAL_MS?: string;
  /**
   * The JSON list `[{ "operations": [...], "windowMs": n, "max": n }]` of caps on the runner's
   * calls within a window (ADR 0039's amendment of 2026-11-29); none when unset.
   */
  PROVISIONING_CALL_LIMITS?: string;
  /**
   * A domain identity the installation owns in `SES_REGION`, named by this setting and never taken
   * from a workspace's data (it may be the operator workspace's recorded domain), which the
   * provisioning credential reads; the probe after a refused identity read reads it (ADR 0039,
   * amendment "An installation-owned probe identity"). Unset, the workspace's tenant read stands in.
   */
  PROVISIONING_PROBE_DOMAIN?: string;
  /**
   * The prefix of every provider tenant, `<TENANT_PREFIX>-<workspace id>`, and the value of the
   * environment tag on what the runner creates (ADR 0039): 1 to 20 letters, digits, and `-`.
   * Required in cloud mode. Unset, the tenant is the workspace ID and the tag is `customer-lite`.
   */
  TENANT_PREFIX?: string;
  /** How DNS records are checked (ADR 0039): `doh` (the default) or `fake`, only with the provisioning fake. */
  DNS_RESOLVER?: string;
  /** The DNS-over-HTTPS JSON endpoint of `DNS_RESOLVER=doh`; Cloudflare's public resolver when unset. */
  DOH_URL?: string;
  /** The default SES Region (ADR 0037); unset with `SES_REGIONS`, the installation configures no Regions. */
  SES_REGION?: string;
  /** The comma-separated SES Regions a workspace may be assigned; `SES_REGION` alone when unset. */
  SES_REGIONS?: string;
  /** With `EMAIL_PROVIDER=ses`: credentials that allow only `ses:SendEmail`. */
  SES_ACCESS_KEY_ID?: string;
  SES_SECRET_ACCESS_KEY?: string;
  /** With `EMAIL_PROVIDER=ses`: each stream's configuration set; `{region}` stands for the send's Region. */
  SES_CONFIGURATION_SET_TRANSACTIONAL?: string;
  SES_CONFIGURATION_SET_MARKETING?: string;
  /** With `EMAIL_PROVIDER=ses`: the value the EventBridge connection sends in `x-ses-events-secret`. */
  SES_EVENTS_SECRET?: string;
  /** With `EMAIL_PROVIDER=ses`, optional: the AWS account whose SES events are accepted. */
  SES_ACCOUNT_ID?: string;
}
