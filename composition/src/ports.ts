// SPDX-License-Identifier: AGPL-3.0-only
// The ports record (ADR 0079, decision 1): what a root hands the request side. The root builds
// its platform's adapters and bindings, resolves its extensions, and passes them here with the
// settings; the request side reads nothing else of the platform.
//
// A member's shape says how it may be read: a value is built and cannot fail; a function is read
// where it is used, because reading it may throw a `ConfigurationError` naming a setting (a
// thunk), or because it needs an argument (a factory), so a wrong setting fails only what reads
// it. An extension is a `Resolved` value: what resolving it threw is thrown where it is read.

import type { createSignIn, SqlDialect } from "@customer-lite/adapter-auth-better-auth";
import type { FakeSentEmail } from "@customer-lite/adapter-email-fake";
import type {
  AbuseScreening,
  ApiKeyStore,
  BudgetSourceStore,
  Clock,
  ControlPlaneAlerts,
  ControlStore,
  CreditCheckoutStore,
  CreditPackSales,
  FunnelCounts,
  InvitationDelivery,
  InvitationStore,
  NoWorkspaceMailStore,
  OperatorAlerts,
  OrganizationBillingStore,
  OutboundHttp,
  ProjectCommands,
  ProjectExecutor,
  ProjectStorePurger,
  ProvisioningStore,
  SecretCipher,
  SenderSetupStore,
  SubscriptionProcessor,
  SystemMailer,
  TermsAcceptanceStore,
  TermsRequirement,
  WorkspaceBudget,
  WorkspaceBudgetControl,
  WorkspaceChangeStore,
  WorkspacePurgeStore,
  WorkspaceStore,
} from "@customer-lite/core";
import type { DashboardAssets } from "./dashboard";

// The fake provider's record of a send, which a root's test entry is called with.
export type { FakeSentEmail } from "@customer-lite/adapter-email-fake";
import { ConfigurationError, type Settings } from "./settings";

/** The control plane's stores every installation has. */
export interface ControlStores {
  control: ControlStore;
  workspaces: WorkspaceStore;
  apiKeys: ApiKeyStore;
  workspaceChanges: WorkspaceChangeStore;
  invitations: InvitationStore;
  termsAcceptances: TermsAcceptanceStore;
  provisioning: ProvisioningStore;
  senderSetup: SenderSetupStore;
  workspacePurge: WorkspacePurgeStore;
}

/**
 * The control plane's stores only cloud mode uses (ADR 0079, decision 14): the budget's sources,
 * the credit checkouts, the organizations' billing records, and the mail of an organization left
 * with no open workspace.
 */
export interface CloudModeStores {
  budgetSources: BudgetSourceStore;
  creditCheckouts: CreditCheckoutStore;
  organizationBilling: OrganizationBillingStore;
  noWorkspaceMail: NoWorkspaceMailStore;
}

/** How the installation sells subscriptions (ADR 0068): the processor, and a renewal's lending window. */
export interface SubscriptionSales {
  processor: SubscriptionProcessor;
  lendingWindow: number;
}

/** The organizations' send budget (ADR 0068), where the root binds one. */
export interface SendBudget {
  budget: WorkspaceBudget & WorkspaceBudgetControl;
  /** Retires the per-workspace build's budget objects, which share the organizations' namespace. */
  retireWorkspaceBudgetObjects: (
    workspaceIds: readonly string[],
  ) => Promise<{ retired: string[]; failed: string[] }>;
}

/** An extension as the root resolved it: its value, or what resolving it threw. */
export type Resolved<T> = { readonly value: T } | { readonly failure: unknown };

/** `read`'s value, or what it threw, kept to be thrown where the extension is read. */
export function resolveExtension<T>(read: () => T): Resolved<T> {
  try {
    return { value: read() };
  } catch (failure) {
    return { failure };
  }
}

/** The extension's value; what resolving it threw is thrown here, failing only what reads it. */
export function extensionValue<T>(extension: Resolved<T>): T {
  if ("failure" in extension) throw extension.failure;
  return extension.value;
}

/**
 * The cloud extensions (ADR 0079, decision 1), each resolved by the root, or its no-op default
 * where the root has none. Each fails, where resolving it threw, only what reads it:
 * - `termsOfService` (ADR 0071): a `ConfigurationError` refuses sign-in, sessions, and grants;
 * - `creditSales` (ADR 0063) and `subscriptionSales` (ADR 0068) sell none, logged;
 * - `controlPlaneAlerts` (ADR 0068) raise none, logged;
 * - `funnelCounts` (ADR 0080) count none, logged;
 * - `operatorAlerts` (ADR 0038) and `abuseScreening` (ADR 0039) refuse the API that reads them.
 */
export interface Extensions {
  operatorAlerts: Resolved<OperatorAlerts>;
  controlPlaneAlerts: Resolved<ControlPlaneAlerts>;
  funnelCounts: Resolved<FunnelCounts>;
  abuseScreening: Resolved<AbuseScreening>;
  creditSales: Resolved<CreditPackSales | null>;
  /** Used in cloud mode only, and only where the send budget is bound. */
  subscriptionSales: Resolved<SubscriptionSales | null>;
  termsOfService: Resolved<TermsRequirement | null>;
  /** Null outside cloud mode (ADR 0013), and where the root binds none. */
  sendBudget: Resolved<SendBudget | null>;
  /** Null where the root has none; cloud mode needs them. */
  cloudStores: CloudModeStores | null;
}

/**
 * The cloud-mode stores, which cloud mode reads; a root without them refuses what reads them in
 * cloud mode, naming the setting, rather than serve it without its billing records.
 */
export function cloudModeStoresOf(extensions: Pick<Extensions, "cloudStores">): CloudModeStores {
  if (extensions.cloudStores === null) {
    throw new ConfigurationError(
      "CUSTOMER_LITE_CLOUD",
      "is set where the root has no cloud-mode stores",
    );
  }
  return extensions.cloudStores;
}

/** The control plane's database as Better Auth reads it. */
export type SignInDb = Parameters<typeof createSignIn>[0]["db"];

/**
 * The control plane's database as the auth adapter takes it, with its dialect: D1's `sqlite` on
 * the Workers, `postgres` on the container target (ADR 0079, decision 22).
 */
export interface AuthDatabase {
  db: SignInDb;
  dialect: SqlDialect;
}

/** The runners of the provider Regions, one per Region, as the root hosts them. */
export interface ProvisioningRunners {
  /** Runs a tick of `region`'s runner; rejects when the runner could not be woken or its tick threw. */
  wake(region: string): Promise<void>;
}

export interface Ports {
  /**
   * The settings. Its identity is the environment's: one object for as long as the settings hold,
   * never one per request, since what is built or logged once per environment, such as sign-in,
   * is keyed by it.
   */
  settings: Settings;
  clock: Clock;
  stores: ControlStores;
  /** The control plane's database as Better Auth reads it, with its dialect. */
  authDb: AuthDatabase;
  executor: ProjectExecutor<ProjectCommands>;
  projectStores: ProjectStorePurger;
  /** The outbound HTTP webhooks go out through (ADR 0059), refusing the installation's own hosts. */
  webhookHttp(ownHosts: readonly string[]): OutboundHttp;
  /** The webhook secrets' cipher, or null while unconfigured; a key that cannot be used throws a `ConfigurationError`. */
  webhookCipher(): SecretCipher | null;
  /** Whether the webhooks queue is bound: unbound, no webhook endpoint can be used. */
  webhookQueueBound: boolean;
  /** The system mailer, built for each mail: unconfigured, it refuses each mail, naming the setting. */
  deferredSystemMailer: SystemMailer;
  /** The system mailer, built now: unconfigured, it throws a `ConfigurationError` naming the setting. */
  systemMailerNow(): SystemMailer;
  /** How invitations reach invitees (ADR 0070); a refused origin throws a `ConfigurationError`. */
  invitationDelivery(): InvitationDelivery;
  /**
   * The provisioning runners the root hosts (ADR 0039), which a request that wrote a job and the
   * cron backstop wake; a root that hosts none throws a `ConfigurationError` naming the setting.
   */
  provisioningRunners: () => ProvisioningRunners;
  /** The dashboard build's files, which `serveDashboard` serves; null where no dashboard is served. */
  dashboardAssets: DashboardAssets | null;
  /** The `fetch` of the SES adapter; the adapter's own when unset. */
  sesFetch: typeof fetch | undefined;
  /** The `fetch` under Turnstile's Siteverify calls (ADR 0040). */
  turnstileFetch: typeof fetch;
  /** The `fetch` under the OAuth clients' metadata documents (ADR 0051). */
  clientMetadataFetch: typeof fetch;
  /** Called with every email the fake provider is asked to send. */
  onFakeEmailSent: ((sent: FakeSentEmail) => void) | undefined;
  /** The header that names the client's address. */
  clientIpHeader: string;
  /** Runs work after the response of whichever request is running it; sign-in, built once per environment, uses it. */
  runInBackground(task: Promise<unknown>): void;
  /** Runs work after this request's response. */
  waitUntil(task: Promise<unknown>): void;
  extensions: Extensions;
}

/**
 * The ports that live as long as the environment, not the request: what sign-in, built once per
 * environment, may read. None closes over the request.
 */
export type EnvironmentPorts = Pick<
  Ports,
  | "settings"
  | "clock"
  | "stores"
  | "authDb"
  | "deferredSystemMailer"
  | "clientIpHeader"
  | "turnstileFetch"
  | "clientMetadataFetch"
  | "runInBackground"
  | "extensions"
>;
