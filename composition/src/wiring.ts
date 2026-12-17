// SPDX-License-Identifier: AGPL-3.0-only
// The request side's wiring (ADR 0008, ADR 0079 decision 1): core's action deps over the ports,
// the HTTP and MCP apps, the operator app, and the delivery deps the queue consumers share.
import {
  createAuthorizationServerStore,
  mcpProtectedResourceMetadataUrl,
} from "@customer-lite/adapter-auth-better-auth";
import { createFakeEmailProvider, FAKE_PROVIDER_NAME } from "@customer-lite/adapter-email-fake";
import {
  createSesEmailProvider,
  SES_PROVIDER_NAME,
  SesConfigurationError,
} from "@customer-lite/adapter-email-ses";
import { randomIdGenerator, webCryptoSigner } from "@customer-lite/adapter-webcrypto";
import {
  authenticateRequest,
  logError,
  noControlPlaneAlerts,
  noOrganizationBilling,
  pushedCreditGrants,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
  type ActionDeps,
  type BillingNotices,
  type BudgetSourceDeps,
  type CheckoutExpiryDeps,
  type ControlPlaneAlerts,
  type CreditPackSales,
  type DeliveryDeps,
  type EmailProvider,
  type GrantVerifier,
  type OrganizationBilling,
  type SecretCipher,
  type SessionVerifier,
  type WorkspaceBudget,
  type WorkspaceBudgetControl,
} from "@customer-lite/core";
import { createHttpApp, createOperatorApp } from "@customer-lite/surface-http";
import { createMcpHandler, type McpAuthenticator } from "@customer-lite/surface-mcp";
import {
  appOrigin,
  directMemberAddFromEnv,
  emailProviderConfigFromEnv,
  engagementMaxCountFromEnv,
  engagementWindowsFromEnv,
  helpLinksFromEnv,
  installationAdminsFromEnv,
  isCloudMode,
  linkTrackingFromEnv,
  mailFromLabelFromEnv,
  maxWorkspacesPerUserFromEnv,
  mcpOAuthFromEnv,
  purgeGraceDaysFromEnv,
  sendApprovalFromEnv,
  sendConfirmationFromEnv,
  sendingDomainLimitsFromEnv,
  servedOrigins,
  signInListFromEnv,
  webhookOwnHosts,
  type HelpLinks,
} from "./config";
import { PROVIDER_EVENTS_PATH_PREFIX } from "./paths";
import { funnelCountsOf } from "./funnel-counts";
import { cloudModeStoresOf, extensionValue, type Ports } from "./ports";
import { provisioningWakeOf } from "./provisioning";
import { admittedBySignIn, apiAccessOf, sessionVerifierOrLog, signInOrLog } from "./sign-in";
import { ConfigurationError, type Settings } from "./settings";

/** The `providerReason` of every send of the fake provider in cloud mode. */
const FAKE_IN_CLOUD_MODE = "fake_in_cloud_mode";

/**
 * The fake provider in cloud mode: it sends nothing and reports every send `unavailable`, so the
 * store requeues and alerts it for 24 hours instead of marking it delivered and billing it, and it
 * refuses every webhook. The managed service runs `ses`; this keeps a deploy that lost
 * `EMAIL_PROVIDER` from losing mail, while the unsubscribe and approval links stay up.
 */
function refusingSends(provider: EmailProvider): EmailProvider {
  return {
    ...provider,
    send: async () => ({ status: "unavailable", providerReason: FAKE_IN_CLOUD_MODE }),
    // It sent nothing, so no event of it is genuine: refused like a wrong signature.
    verifyWebhook: async () => false,
  };
}

/** The environments whose links of Help or Source code were refused and logged; one per isolate on the platform. */
const refusedHelpLinkEnvs = new WeakSet<Settings>();

/** The links of Help in the dashboard, and Source code beside it, with each wrong one left out and logged once per environment. */
export function helpLinksOrLog(env: Settings): HelpLinks {
  const { links, refused } = helpLinksFromEnv(env);
  if (refused.length > 0 && !refusedHelpLinkEnvs.has(env)) {
    refusedHelpLinkEnvs.add(env);
    for (const error of refused) logError(`refusing a dashboard link: ${error.message}`);
  }
  return links;
}

/** The environments whose webhook key was refused and logged; one per isolate on the platform. */
const refusedWebhookKeyEnvs = new WeakSet<Settings>();

/**
 * The webhook secrets' cipher, or null after logging, once per environment, the key that prevents
 * it (never its value): a key that cannot be used turns webhook endpoints off
 * (`webhooks_unavailable`), never the API.
 */
export function webhookCipherOrLog(ports: Ports): SecretCipher | null {
  try {
    return ports.webhookCipher();
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    if (!refusedWebhookKeyEnvs.has(ports.settings)) {
      refusedWebhookKeyEnvs.add(ports.settings);
      logError(`refusing webhook endpoints: ${error.message}`);
    }
    return null;
  }
}

/** The organizations' send budget (ADR 0068), where the root binds one; else null. */
function budgetOf(ports: Ports): (WorkspaceBudget & WorkspaceBudgetControl) | null {
  return extensionValue(ports.extensions.sendBudget)?.budget ?? null;
}

/**
 * The send budget's sources, in cloud mode only (self-hosted installations have no budget, ADR
 * 0013). Where the root binds no budget, writes are recorded and a resync pushes them once one is
 * bound (ADR 0063).
 */
export function budgetSourcesOf(ports: Ports): BudgetSourceDeps | null {
  if (!isCloudMode(ports.settings)) return null;
  return {
    budgetSources: cloudModeStoresOf(ports.extensions).budgetSources,
    budget: budgetOf(ports),
    clock: ports.clock,
  };
}

/**
 * The control-plane alerts of the root (ADR 0068); none, logged by the error's name, when they
 * cannot be built, so an alert setting never stops the minute job or a close.
 */
export function controlPlaneAlertsOf(ports: Ports): ControlPlaneAlerts {
  try {
    return extensionValue(ports.extensions.controlPlaneAlerts);
  } catch (error) {
    logError(
      `raising no control-plane alert: ${error instanceof Error ? error.name : typeof error}`,
    );
    return noControlPlaneAlerts;
  }
}

/**
 * The organization's billing mail (ADR 0068), in cloud mode only, as billing is sold only there:
 * its admins, the system mailer, the dashboard's origin, and the control-plane alerts. Null,
 * mailing none, also when a setting is missing or malformed (logged by the error's name), so it
 * never stops the minute job's pushes or a close.
 */
export function billingNoticesOf(ports: Ports): BillingNotices | null {
  if (!isCloudMode(ports.settings)) return null;
  try {
    return {
      controlStore: ports.stores.control,
      mailer: ports.deferredSystemMailer,
      appOrigin: appOrigin(ports.settings),
      alerts: controlPlaneAlertsOf(ports),
    };
  } catch (error) {
    logError(`sending no billing mail: ${error instanceof Error ? error.name : typeof error}`);
    return null;
  }
}

/** The mail of an organization left with no open workspace, at a close; null without billing mail. */
function organizationNoticesOf(ports: Ports) {
  const notices = billingNoticesOf(ports);
  if (notices === null) return null;
  const stores = cloudModeStoresOf(ports.extensions);
  return {
    notices,
    subscriptions: stores.organizationBilling,
    noWorkspaceMail: stores.noWorkspaceMail,
  };
}

/** The environments whose credit sales failed to resolve and were logged; one per isolate on the platform. */
const refusedCreditSalesEnvs = new WeakSet<Settings>();

/**
 * The root's credit sales (ADR 0063). None after logging, once per environment, why resolving them
 * threw: payments never stop the API.
 */
function creditPackSalesOrLog(ports: Ports): CreditPackSales | null {
  try {
    return extensionValue(ports.extensions.creditSales);
  } catch (error) {
    if (!refusedCreditSalesEnvs.has(ports.settings)) {
      refusedCreditSalesEnvs.add(ports.settings);
      logError("selling no credits: the credit sales option threw", error);
    }
    return null;
  }
}

/**
 * The payment processor and the control plane's record of the credit checkouts it started,
 * which the close of an organization's last open workspace expires (ADR 0064, amendment of
 * 2026-11-28), also those started before packs stopped being sold; none without a processor.
 */
export function checkoutExpiryOf(ports: Ports): CheckoutExpiryDeps | null {
  const sales = creditPackSalesOrLog(ports);
  return sales === null
    ? null
    : {
        processor: sales.processor,
        checkouts: cloudModeStoresOf(ports.extensions).creditCheckouts,
      };
}

/**
 * How the installation sells subscriptions (ADR 0068): only in cloud mode with the send budget
 * bound, with the processor the root passes; else none, the default.
 */
function organizationBillingOrLog(ports: Ports): OrganizationBilling {
  if (!isCloudMode(ports.settings)) return noOrganizationBilling;
  const budget = budgetOf(ports);
  if (budget === null) return noOrganizationBilling;
  let sales;
  try {
    sales = extensionValue(ports.extensions.subscriptionSales);
  } catch (error) {
    logError("selling no subscriptions: the subscription sales option threw", error);
    sales = null;
  }
  if (sales === null) return noOrganizationBilling;
  // Its admins' mail; none only when the dashboard's origin cannot be read, which sells none.
  const notices = billingNoticesOf(ports);
  if (notices === null) return noOrganizationBilling;
  const stores = cloudModeStoresOf(ports.extensions);
  return {
    available: true,
    notices,
    processor: sales.processor,
    store: stores.organizationBilling,
    returnOrigin: appOrigin(ports.settings),
    lendingWindow: sales.lendingWindow,
    budgetSources: stores.budgetSources,
    budget,
  };
}

/** The request side's wiring of one ports record: it reads the settings and the ports, nothing else. */
export function buildWiring(ports: Ports) {
  const { settings: env, clock } = ports;
  // Read with the rest of the wiring, so a missing or malformed provider setting refuses to serve.
  const providerConfig = emailProviderConfigFromEnv(env);
  const controlStore = ports.stores.control;
  const fakeProvider = () => {
    const fake = createFakeEmailProvider({
      // Unset reads as empty, which no HMAC key is: every webhook is refused, as before.
      webhookSecret: env.FAKE_EMAIL_WEBHOOK_SECRET ?? "",
      clock,
      duplicateWebhooks: env.FAKE_EMAIL_DUPLICATE_WEBHOOKS === "true",
      onSend: ports.onFakeEmailSent,
      // The fake provider posts its webhooks to our own provider event endpoint, as SES would.
      postWebhook: async (webhook) => {
        try {
          await app.fetch(
            new Request(
              `https://provider.invalid${PROVIDER_EVENTS_PATH_PREFIX}${FAKE_PROVIDER_NAME}`,
              {
                method: "POST",
                headers: webhook.headers,
                body: webhook.body,
              },
            ),
          );
        } catch (error) {
          logError("the fake provider's webhook could not be posted", error);
        }
      },
      waitUntil: (task) => ports.waitUntil(task),
    });
    return isCloudMode(env) ? refusingSends(fake) : fake;
  };
  const creditSales = creditPackSalesOrLog(ports);
  const checkoutExpiry = checkoutExpiryOf(ports);
  // One sender setup store for the workspace actions and the operator endpoints.
  const senderSetup = ports.stores.senderSetup;
  // The send budget's sources, in cloud mode only. Where the root binds no budget, writes are
  // recorded and a resync pushes them once one is bound (ADR 0063).
  const budgetSources = budgetSourcesOf(ports);
  const deps: ActionDeps = {
    executor: ports.executor,
    controlStore,
    ids: randomIdGenerator,
    clock,
    sendApproval: sendApprovalFromEnv(
      env,
      controlStore,
      admittedBySignIn(ports),
      ports.systemMailerNow,
    ),
    sendConfirmation: sendConfirmationFromEnv(env),
    workspaces: {
      store: ports.stores.workspaces,
      maxPerUser: maxWorkspacesPerUserFromEnv(env),
      installationAdmins: installationAdminsFromEnv(env),
      directMemberAdd: directMemberAddFromEnv(env),
      signInList: signInListFromEnv(env),
      senderSetup,
      providerRegions: providerConfig.regions,
      sendingDomains: {
        limits: sendingDomainLimitsFromEnv(env),
        screening: extensionValue(ports.extensions.abuseScreening),
        store: ports.stores.provisioning,
        // `manual`: the operator endpoints add domains, and the actions only read (ADR 0039).
        // Read by the writes only, as the operator's DELETE reads it.
        provisioning: () => {
          const wake = provisioningWakeOf(ports, providerConfig.regions);
          return wake === null ? null : { wake, mailFromLabel: mailFromLabelFromEnv(env) };
        },
      },
    },
    apiKeys: ports.stores.apiKeys,
    workspaceChanges: ports.stores.workspaceChanges,
    invitations: {
      store: ports.stores.invitations,
      delivery: ports.invitationDelivery(),
    },
    webhooks: {
      cipher: webhookCipherOrLog(ports),
      ownHosts: webhookOwnHosts(env),
      http: ports.webhookHttp(webhookOwnHosts(env)),
      signer: webCryptoSigner,
      queueBound: ports.webhookQueueBound,
    },
    // Read and ended whether or not MCP_OAUTH is on: migration 0010 makes the tables either way.
    authorizationServer: createAuthorizationServerStore(ports.authDb.db),
    creditSales:
      creditSales === null || checkoutExpiry === null
        ? null
        : {
            ...creditSales,
            ...checkoutExpiry,
            returnOrigin: appOrigin(env),
            alerts: controlPlaneAlertsOf(ports),
          },
    // A purchase is granted only once the budget counts it (ADR 0063), so only where a budget is
    // wired: until then credits.checkout sells none and the payment webhook answers 503.
    creditGrants:
      budgetSources?.budget == null
        ? null
        : pushedCreditGrants(budgetSources.budgetSources, budgetSources.budget, clock),
    organizationBilling: organizationBillingOrLog(ports),
    apiAccess: apiAccessOf(ports),
    funnelCounts: funnelCountsOf(ports),
    emailProvider:
      providerConfig.name === SES_PROVIDER_NAME
        ? createSesEmailProvider({
            config: providerConfig.send,
            events: providerConfig.events,
            fetch: ports.sesFetch,
          })
        : fakeProvider(),
  };
  // Sign-in is built only when a request carries a session cookie, so a sign-in
  // setting that is wrong refuses sessions (answered unauthorized), never project keys.
  const sessions: SessionVerifier = {
    verify: async (cookieHeader) =>
      (await sessionVerifierOrLog(ports)?.verify(cookieHeader)) ?? null,
  };
  const app = createHttpApp(deps, { session: { sessions, appOrigin: appOrigin(env) } });
  // MCP authenticates with a project API key, or with an OAuth grant where MCP_OAUTH is on
  // (ADR 0025, ADR 0031, ADR 0051); never with the session cookie (ADR 0040). Sign-in is
  // built only when a grant token arrives, so a wrong sign-in setting refuses grants, not keys.
  const mcpOAuth = mcpOAuthFromEnv(env);
  const grants: GrantVerifier | undefined = mcpOAuth
    ? {
        verify: async (token) => (await signInOrLog(ports)?.grantVerifier?.verify(token)) ?? null,
      }
    : undefined;
  const authenticate: McpAuthenticator = async (request) => {
    const authentication = await authenticateRequest(
      deps.controlStore,
      deps.clock,
      {
        authorization: request.headers.get("authorization") ?? undefined,
        // A grant ignores them, but answers not_found to one naming another tenant (ADR 0041).
        workspace: request.headers.get(WORKSPACE_HEADER) ?? undefined,
        project: request.headers.get(PROJECT_HEADER) ?? undefined,
      },
      { grants },
    );
    if ("refusal" in authentication) return authentication;
    // Without a session verifier no session authenticates: a key or a grant reaches here, and
    // this only narrows the type. The grant cases of the isolation fixture pass through it.
    const { caller } = authentication;
    return caller.credential === "session" ? { refusal: "invalid_token" } : { caller };
  };
  const mcp = createMcpHandler({
    deps,
    authenticate,
    ...(mcpOAuth
      ? { resourceMetadataUrl: mcpProtectedResourceMetadataUrl(servedOrigins(env).mcp) }
      : {}),
  });
  // Read whether or not the operator endpoints exist, so a wrong value refuses to serve (ADR 0064).
  const purgeGraceDays = purgeGraceDaysFromEnv(env);
  // The operator endpoints exist only where an operator token is configured (ADR 0035).
  const operator = env.OPERATOR_TOKEN
    ? createOperatorApp(
        {
          senderSetup,
          executor: deps.executor,
          providerRegions: providerConfig.regions,
          controlStore,
          ids: randomIdGenerator,
          clock,
          mailer: ports.deferredSystemMailer,
          purgeGraceDays,
          contactUrl: helpLinksOrLog(env).contact ?? null,
          checkoutExpiry,
          budgetSources,
          // The objects of the per-workspace budget build share the organizations' namespace.
          retireWorkspaceBudgetObjects:
            extensionValue(ports.extensions.sendBudget)?.retireWorkspaceBudgetObjects ?? null,
          purgeStore: ports.stores.workspacePurge,
          projectStores: ports.projectStores,
          operatorAlerts: extensionValue(ports.extensions.operatorAlerts),
          // A runtime row's removal is the runner's (ADR 0039). Its settings are read only when
          // that DELETE needs the wake, so a wrong one fails that request, never the rest.
          provisioning: {
            store: ports.stores.provisioning,
            wakeOf: () => provisioningWakeOf(ports, providerConfig.regions),
          },
          organizationNotices: organizationNoticesOf(ports),
        },
        env.OPERATOR_TOKEN,
      )
    : null;
  const delivery: DeliveryDeps = {
    ...deps,
    // The same budget the project stores' wake reports leases to.
    budget: budgetOf(ports),
    appOrigin: appOrigin(env),
    // In cloud mode, no send goes out without the provider tenant's guard (ADR 0034).
    providerTenantRequired: isCloudMode(env),
    linkTracking: linkTrackingFromEnv(env),
  };
  const engagementRecording = {
    executor: deps.executor,
    control: controlStore,
    windows: engagementWindowsFromEnv(env),
    maxRecordsPerMessage: engagementMaxCountFromEnv(env),
  };
  return { deps, delivery, engagementRecording, app, mcp, operator };
}

/** The request side's wiring of one ports record. */
export type Wiring = ReturnType<typeof buildWiring>;

/**
 * The wiring of each ports record, built once: a root that keeps one record for as long as its
 * settings hold (Node, for the process) reads them once, and one that makes a record per request
 * (the Worker) reads them on every request, as before. A refused build is not kept.
 */
const wiringByPorts = new WeakMap<Ports, Wiring>();

/** The wiring, or null after logging the setting that prevents it (never the setting's value). */
export function buildWiringOrLog(ports: Ports): Wiring | null {
  const kept = wiringByPorts.get(ports);
  if (kept !== undefined) return kept;
  try {
    const wiring = buildWiring(ports);
    wiringByPorts.set(ports, wiring);
    return wiring;
  } catch (error) {
    if (!(error instanceof ConfigurationError || error instanceof SesConfigurationError)) {
      throw error;
    }
    logError(`refusing to serve: ${error.message}`);
    return null;
  }
}
