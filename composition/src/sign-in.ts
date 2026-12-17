// SPDX-License-Identifier: AGPL-3.0-only
// Sign-in (ADR 0040), kept once per environment, and what reads it: sessions, MCP OAuth grants,
// and the paid-access rule they share with project keys (ADR 0076).
import {
  createRateLimitStore,
  createSignIn,
  isAdmitted,
  type Allowlist,
  type SignInAdapter,
} from "@customer-lite/adapter-auth-better-auth";
import {
  countFunnelStep,
  ensureInstallationAdminMemberships,
  logError,
  noTermsOfService,
  paidSubscriptionEntitlement,
  removeInstallationAdminMemberships,
  unrestrictedApiAccess,
  type ApiAccessEntitlement,
  type SessionVerifier,
  type TermsOfService,
} from "@customer-lite/core";
import { cacheOnceInitialized } from "./cache-once-initialized";
import {
  installationAdminsFromEnv,
  isCloudMode,
  mcpOAuthFromEnv,
  servedOrigins,
  signInListFromEnv,
  signInSettingsFromEnv,
} from "./config";
import { cloudModeStoresOf, extensionValue, type EnvironmentPorts } from "./ports";
import { ConfigurationError, type Settings } from "./settings";
import { funnelCountsOf } from "./funnel-counts";

/**
 * The Terms a sign-up accepts (ADR 0071), with the control plane's record of acceptances; none
 * where the root asks for none. A `ConfigurationError` resolving them threw is the sign-in's, so
 * sign-in, sessions, and grants are refused, by the setting's name, until it is fixed: never a
 * sign-up without the Terms.
 */
function termsOfServiceOf(ports: EnvironmentPorts): TermsOfService {
  const requirement = extensionValue(ports.extensions.termsOfService);
  return requirement === null
    ? noTermsOfService
    : { required: true, ...requirement, acceptances: ports.stores.termsAcceptances };
}

/** How long sign-in whose initialization failed answers 500 before a request builds it anew. */
const SIGN_IN_RETRY_COOLDOWN_MS = 30_000;

/**
 * Sign-in (ADR 0040), built once per settings object: Better Auth's initialization costs more
 * than a request. Requests share it only once it has initialized, so a canceled first request
 * cannot leave it pending for the isolate; the cost is that requests arriving together at a cold
 * isolate each build their own until one has initialized (after a failure, only the first request
 * past each cooldown builds).
 */
const signIns = cacheOnceInitialized<Settings, SignInAdapter>(SIGN_IN_RETRY_COOLDOWN_MS);

function signInFor(ports: EnvironmentPorts): SignInAdapter {
  return signIns(ports.settings, ports.clock, () => buildSignIn(ports));
}

/** Sign-in, kept for the environment: it reads only the ports that outlive the request building it. */
function buildSignIn(ports: EnvironmentPorts): SignInAdapter {
  const { clock, settings: env } = ports;
  const settings = signInSettingsFromEnv(env);
  const origins = servedOrigins(env);
  const { db, dialect } = ports.authDb;
  const installationAdminDeps = {
    store: ports.stores.workspaces,
    installationAdmins: installationAdminsFromEnv(env),
    clock,
  };
  const signIn = createSignIn({
    ...settings,
    db,
    dialect,
    mailer: ports.deferredSystemMailer,
    clientIpHeader: ports.clientIpHeader,
    rateLimits: createRateLimitStore(db, settings.secret),
    turnstile:
      settings.turnstile === null
        ? null
        : { secretKey: settings.turnstile.secretKey, network: ports.turnstileFetch },
    runInBackground: ports.runInBackground,
    admitsUnlisted: admitsUnlistedOf(ports, settings.allowlist),
    onSignIn: (userId) => ensureInstallationAdminMemberships(installationAdminDeps, userId),
    undoSignIn: (userId) => removeInstallationAdminMemberships(installationAdminDeps, userId),
    terms: termsOfServiceOf(ports),
    // The sign-up funnel's sign-in steps (ADR 0080).
    onSignInStarted: () => countFunnelStep(funnelCountsOf(ports), "sign_in_started", clock.now()),
    onSignUp: () => countFunnelStep(funnelCountsOf(ports), "account_created", clock.now()),
    mcpOAuth: mcpOAuthFromEnv(env)
      ? {
          control: ports.stores.control,
          apiAccess: apiAccessOf(ports),
          network: ports.clientMetadataFetch,
          mcpOrigin: origins.mcp,
          ownOrigins: [...new Set([origins.app, origins.api, origins.mcp])],
        }
      : null,
  });
  return signIn;
}

/**
 * Whether a workspace may be reached with a project API key or an OAuth grant (ADR 0076): in cloud
 * mode only while its organization is in a paid period, read from the control plane at each
 * check, whether or not this environment sells subscriptions, so none is reached where none can
 * be paid; on a self-hosted installation always.
 */
export function apiAccessOf(
  ports: Pick<EnvironmentPorts, "settings" | "extensions">,
): ApiAccessEntitlement {
  return isCloudMode(ports.settings)
    ? paidSubscriptionEntitlement(cloudModeStoresOf(ports.extensions).budgetSources)
    : unrestrictedApiAccess;
}

/**
 * While a list restricts sign-in, whether an address it does not name gets in too: by a pending
 * invitation from a listed admin, or a membership an invitation's accept let in (ADR 0070).
 */
function admitsUnlistedOf(ports: EnvironmentPorts, allowlist: Allowlist) {
  const { clock } = ports;
  const invitations = ports.stores.invitations;
  const listed = allowlist.mode === "list" ? [...allowlist.emails] : [];
  return (email: string) => invitations.admitsUnlisted(email, listed, clock.now());
}

/** Whether sign-in admits an address now; nobody while its settings are invalid. */
export function admittedBySignIn(ports: EnvironmentPorts): (email: string) => Promise<boolean> {
  const list = signInListFromEnv(ports.settings);
  const allowlist: Allowlist = list === null ? { mode: "open" } : { mode: "list", emails: list };
  const admitsUnlisted = admitsUnlistedOf(ports, allowlist);
  return (email) => isAdmitted(allowlist, admitsUnlisted, email);
}

/** Sign-in, or null after logging the setting that prevents it (never the setting's value). */
export function signInOrLog(ports: EnvironmentPorts): SignInAdapter | null {
  try {
    return signInFor(ports);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    logError(`refusing sign-in: ${error.message}`);
    return null;
  }
}

/** The environments whose sign-in setting was refused for sessions; one per isolate on the platform. */
const refusedSessionEnvs = new WeakSet<Settings>();

/**
 * The session verifier of `api` requests, or null when a sign-in setting is
 * wrong. Every request with a cookie asks for it, so the setting is logged once
 * per environment, not per request; the auth routes log it on every request.
 */
export function sessionVerifierOrLog(ports: EnvironmentPorts): SessionVerifier | null {
  try {
    return signInFor(ports).sessionVerifier;
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    if (!refusedSessionEnvs.has(ports.settings)) {
      refusedSessionEnvs.add(ports.settings);
      logError(`refusing sessions: ${error.message}`);
    }
    return null;
  }
}
