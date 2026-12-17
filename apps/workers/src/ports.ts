// SPDX-License-Identifier: AGPL-3.0-only
import {
  createD1ApiKeyStore,
  createD1BudgetSourceStore,
  createD1ControlStore,
  createD1CreditCheckoutStore,
  createD1InvitationStore,
  createD1Kysely,
  createD1NoWorkspaceMailStore,
  createD1OrganizationBillingStore,
  createD1ProvisioningStore,
  createD1SenderSetupStore,
  createD1TermsAcceptanceStore,
  createD1WorkspaceChangeStore,
  createD1WorkspacePurgeStore,
  createD1WorkspaceStore,
  createDurableObjectProjectExecutor,
  createDurableObjectProjectStorePurger,
  createFetchOutboundHttp,
  retireWorkspaceBudgetObjects,
  runAfterResponse,
} from "@customer-lite/adapter-cloudflare";
import {
  resolveExtension,
  type FakeSentEmail,
  type Ports,
  type Resolved,
  type SendBudget,
  type SubscriptionSales,
} from "@customer-lite/composition";
import {
  noAbuseScreening,
  noControlPlaneAlerts,
  noFunnelCounts,
  noOperatorAlerts,
  type AbuseScreening,
  type Clock,
  type ControlPlaneAlerts,
  type FunnelCounts,
  type CreditPackSales,
  type OperatorAlerts,
  type ProjectCommands,
  type TermsRequirement,
} from "@customer-lite/core";
import {
  deferredSystemMailerFromEnv,
  invitationDeliveryFromEnv,
  systemMailerFromEnv,
  webhookCipherFromEnv,
} from "./config";
import type { WorkerEnv } from "./env";
import { provisioningRunnersOf } from "./provisioning";
import { budgetNamespaceOf, sendBudgetOf } from "./send-budget";

// The Worker's ports record (ADR 0079, decision 1): the Cloudflare adapters and bindings the
// request side needs, and the wrapping root's options resolved into the cloud extensions, which
// `composition`'s request side reads in place of a binding or an option.

/** `E` is the environment the platform passes: the Worker's bindings, and a wrapping root's own. */
export interface WorkerOptions<E extends WorkerEnv = WorkerEnv> {
  clock: Clock;
  /** Called with every email the fake provider is asked to send; the test entry records them. */
  onFakeEmailSent?: (sent: FakeSentEmail) => void;
  /** The `fetch` of the SES adapter; the platform's when unset, a stub in tests. */
  sesFetch?: typeof fetch;
  /**
   * The operational alerting extension point (ADR 0038): where the project
   * stores' alert occurrences go. Unset, they go to `noOperatorAlerts`; the
   * cloud root passes its implementation.
   */
  operatorAlerts?: (env: E) => OperatorAlerts;
  /**
   * The control plane's operator alerts (ADR 0038, ADR 0068): a failed or backlogged minute job,
   * a refused allowance push, and a billing mail that reached no organization admin. Unset, they
   * go to `noControlPlaneAlerts`; the cloud root passes its implementation.
   */
  controlPlaneAlerts?: (env: E) => ControlPlaneAlerts;
  /**
   * The sign-up funnel counts (ADR 0080): the sign-in page served, sign-in started, an account, a
   * workspace, a Checkout, and a subscription's first payment. Unset, they go to `noFunnelCounts`;
   * the cloud root passes its implementation. A throw counts none, logged, and never stops anything.
   */
  funnelCounts?: (env: E) => FunnelCounts;
  /**
   * The abuse screening extension point (ADR 0039): what `sendingDomains.add` asks about each
   * domain. Unset, it is `noAbuseScreening`, which allows every domain.
   */
  abuseScreening?: (env: E) => AbuseScreening;
  /**
   * The `fetch` under the transport of OAuth clients' metadata documents
   * (ADR 0051), which applies the SSRF rules itself; the platform's when
   * unset, a stub in tests.
   */
  clientMetadataFetch?: typeof fetch;
  /**
   * The `fetch` under Turnstile's Siteverify calls (ADR 0040); the platform's when unset, a stub
   * in tests.
   */
  turnstileFetch?: typeof fetch;
  /**
   * The `fetch` webhook requests go out through (ADR 0059), under the URL rule and timeout of
   * `OutboundHttp`; the platform's when unset, a stub in tests.
   */
  webhookFetch?: typeof fetch;
  /**
   * The payments extension point (ADR 0063): how the installation sells credit packs. Unset, or
   * answering null, it has no payment processor and sells none; the cloud root passes its
   * processor, with no pack where it sells none. A throw sells none too, logged, and never stops
   * the API.
   */
  creditSales?: (env: E) => CreditPackSales | null;
  /**
   * The organization billing extension point (ADR 0068): the processor that sells subscriptions
   * to organizations, and the lending window of a renewal awaiting payment configured with it
   * (`lendingWindowOf` of its retry period). Unset, or answering null, the installation sells none
   * and every billing action answers `payments_unavailable`; it is used in cloud mode only, where
   * the control plane keeps organizations' billing records, and only where the root binds the
   * send budget, to which what a subscription entitles is pushed. A throw sells none too, logged.
   */
  subscriptionSales?: (env: E) => SubscriptionSales | null;
  /**
   * The namespace of the organizations' send budgets (ADR 0068), one object per organization.
   * Unset, or answering null, the installation records its budget sources without a budget to
   * push them to. Used in cloud mode only; the cloud root passes it where it is bound.
   */
  budgetNamespace?: (env: E) => DurableObjectNamespace | null | undefined;
  /**
   * The terms of service extension point (ADR 0071): the Terms a user accepts at sign-up, which the
   * sign-in page links to beside its box. Unset, or answering null, it asks for none; the cloud
   * root passes its configuration. A `ConfigurationError` it throws refuses sign-in, and with it
   * every session and grant, logged by the setting's name, as a wrong sign-in setting does: an
   * installation that asks for its Terms never signs up a user without them because of a mistake
   * in them. Keys, webhooks,
   * unsubscribes, and deliveries are not held back by it.
   */
  termsOfService?: (env: E) => TermsRequirement | null;
}

const platformFetch: typeof fetch = (input, init) => fetch(input, init);

/**
 * The ports of each request of an environment, from the Worker's options. The settings are the
 * environment object itself, so their identity is the environment's (`Ports.settings`). The
 * credit sales are resolved once per environment object: a processor can cost more to build than
 * a request.
 */
export function workerPortsFor<E extends WorkerEnv>(
  options: WorkerOptions<E>,
): (env: E, ctx: Pick<ExecutionContext, "waitUntil">) => Ports {
  const creditSalesByEnv = new WeakMap<E, Resolved<CreditPackSales | null>>();
  const creditSalesOf = (env: E) => {
    let sales = creditSalesByEnv.get(env);
    if (sales === undefined) {
      sales = resolveExtension(() => options.creditSales?.(env) ?? null);
      creditSalesByEnv.set(env, sales);
    }
    return sales;
  };
  return (env, ctx) => {
    const db = env.CONTROL_DB;
    const assets = env.ASSETS;
    return {
      settings: env,
      clock: options.clock,
      stores: {
        control: createD1ControlStore(db),
        workspaces: createD1WorkspaceStore(db),
        apiKeys: createD1ApiKeyStore(db),
        workspaceChanges: createD1WorkspaceChangeStore(db),
        invitations: createD1InvitationStore(db),
        termsAcceptances: createD1TermsAcceptanceStore(db),
        provisioning: createD1ProvisioningStore(db),
        senderSetup: createD1SenderSetupStore(db),
        workspacePurge: createD1WorkspacePurgeStore(db),
      },
      authDb: { db: createD1Kysely(db), dialect: "sqlite" },
      executor: createDurableObjectProjectExecutor<ProjectCommands>(env.PROJECTS),
      projectStores: createDurableObjectProjectStorePurger(env.PROJECTS),
      webhookHttp: (ownHosts) => createFetchOutboundHttp({ ownHosts, fetch: options.webhookFetch }),
      webhookCipher: () => webhookCipherFromEnv(env),
      webhookQueueBound: env.WEBHOOKS !== undefined,
      deferredSystemMailer: deferredSystemMailerFromEnv(env),
      systemMailerNow: () => systemMailerFromEnv(env),
      invitationDelivery: () => invitationDeliveryFromEnv(env),
      provisioningRunners: () => provisioningRunnersOf(env),
      dashboardAssets: assets === undefined ? null : (request) => assets.fetch(request),
      sesFetch: options.sesFetch,
      turnstileFetch: options.turnstileFetch ?? platformFetch,
      clientMetadataFetch: options.clientMetadataFetch ?? platformFetch,
      onFakeEmailSent: options.onFakeEmailSent,
      // On Workers the client's address is always `cf-connecting-ip`.
      clientIpHeader: "cf-connecting-ip",
      runInBackground: runAfterResponse,
      waitUntil: (task) => ctx.waitUntil(task),
      // Each resolved here, and what resolving one threw is thrown only where it is read.
      extensions: {
        operatorAlerts: resolveExtension(() => options.operatorAlerts?.(env) ?? noOperatorAlerts),
        controlPlaneAlerts: resolveExtension(
          () => options.controlPlaneAlerts?.(env) ?? noControlPlaneAlerts,
        ),
        funnelCounts: resolveExtension(() => options.funnelCounts?.(env) ?? noFunnelCounts),
        abuseScreening: resolveExtension(() => options.abuseScreening?.(env) ?? noAbuseScreening),
        creditSales: creditSalesOf(env),
        subscriptionSales: resolveExtension(() => options.subscriptionSales?.(env) ?? null),
        termsOfService: resolveExtension(() => options.termsOfService?.(env) ?? null),
        sendBudget: resolveExtension((): SendBudget | null => {
          const namespace = budgetNamespaceOf(env, options.budgetNamespace);
          const budget = sendBudgetOf(env, namespace);
          return namespace === null || budget === null
            ? null
            : {
                budget,
                retireWorkspaceBudgetObjects: (workspaceIds) =>
                  retireWorkspaceBudgetObjects(namespace, workspaceIds),
              };
        }),
        cloudStores: {
          budgetSources: createD1BudgetSourceStore(db),
          creditCheckouts: createD1CreditCheckoutStore(db),
          organizationBilling: createD1OrganizationBillingStore(db),
          noWorkspaceMail: createD1NoWorkspaceMailStore(db),
        },
      },
    };
  };
}
