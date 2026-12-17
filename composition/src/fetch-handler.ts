// SPDX-License-Identifier: AGPL-3.0-only
// The fetch handler (ADR 0079, decision 1): hosts (ADR 0053), the `/api/auth/*` mount (ADR 0040),
// REST, MCP, the operator app (ADR 0035), the dashboard's routing (ADR 0028), and the 503 of a
// wireable but unselected provider's events, over the ports a root hands it.
import { AUTH_BASE_PATH, METADATA_PATHS } from "@customer-lite/adapter-auth-better-auth";
import {
  countFunnelStep,
  internalErrorBody,
  logError,
  type TermsRequirement,
} from "@customer-lite/core";
import {
  APPROVAL_PATH_PREFIX,
  APPROVAL_SECURITY_HEADERS,
  OPERATOR_PATH_PREFIX,
} from "@customer-lite/surface-http";
import {
  EMAIL_PROVIDERS,
  googleClientFromEnv,
  isCloudMode,
  mcpOAuthFromEnv,
  servedOrigins,
  turnstileKeysFromEnv,
} from "./config";
import { hostRoutingOf, type HostRouting } from "./hosts";
import { isApiPath, MCP_PATH, PROVIDER_EVENTS_PATH_PREFIX } from "./paths";
import { serveDashboard, type DashboardPage } from "./dashboard";
import { dashboardRouteOf } from "./dashboard-routes";
import { funnelCountsOf } from "./funnel-counts";
import { extensionValue, type Ports } from "./ports";
import { ConfigurationError, type Settings } from "./settings";
import { signInOrLog } from "./sign-in";
import { buildWiringOrLog, helpLinksOrLog } from "./wiring";

/** Whether `pathname` is the provider event endpoint of a provider the root can wire but has not selected. */
function isUnselectedProviderEvents(pathname: string, selected: string): boolean {
  if (!pathname.startsWith(PROVIDER_EVENTS_PATH_PREFIX)) return false;
  const provider = pathname.slice(PROVIDER_EVENTS_PATH_PREFIX.length);
  return provider !== selected && (EMAIL_PROVIDERS as readonly string[]).includes(provider);
}

/** The environments whose `MCP_OAUTH` was refused and logged; one per isolate on the platform. */
const refusedMcpOAuthEnvs = new WeakSet<Settings>();

/** `MCP_OAUTH`, with a wrong value read as off and logged once per environment. */
function mcpOAuthOn(env: Settings): boolean {
  try {
    return mcpOAuthFromEnv(env);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    if (!refusedMcpOAuthEnvs.has(env)) {
      refusedMcpOAuthEnvs.add(env);
      logError(`refusing MCP OAuth: ${error.message}`);
    }
    return false;
  }
}

/**
 * The Terms a dashboard page names for its sign-in page's box (ADR 0071); null where the
 * installation asks for none, or while their settings are refused: sign-in is refused then, and
 * its routes log the setting.
 */
function dashboardTerms(ports: Ports): TermsRequirement | null {
  try {
    return extensionValue(ports.extensions.termsOfService);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    return null;
  }
}

/**
 * Turnstile's site key for the sign-in page (ADR 0040); null where it is not configured, or while
 * the sign-in settings are refused: sign-in is refused then, and its routes log the setting.
 */
function dashboardTurnstileSiteKey(env: Settings): string | null {
  try {
    return turnstileKeysFromEnv(env)?.siteKey ?? null;
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    return null;
  }
}

/**
 * Whether the sign-in page offers Google (ADR 0040): only where the Google client is configured,
 * and not while `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are refused: sign-in is refused
 * then, and its routes log the setting.
 */
function dashboardGoogleSignIn(env: Settings): boolean {
  try {
    return googleClientFromEnv(env) !== null;
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    return false;
  }
}

/**
 * What a dashboard page names of MCP: its URL, and whether MCP OAuth is on. Null while
 * the origin settings are refused: the dashboard is served whatever the configuration,
 * and the API's requests log that refusal. A wrong `MCP_OAUTH` reads as off here, and is
 * logged once (`mcpOAuthOn`).
 */
function dashboardMcp(env: Settings): DashboardPage["mcp"] {
  try {
    return { url: `${servedOrigins(env).mcp}${MCP_PATH}`, oauth: mcpOAuthOn(env) };
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    return null;
  }
}

/**
 * Whether the request is a browser's top-level navigation to the dashboard's sign-in page, the
 * funnel's first step (ADR 0080), for the path the router answers with that page: a GET a browser
 * marks as navigating to a document (`Sec-Fetch-Mode` and `Sec-Fetch-Dest`), and not a prefetch or
 * prerender (`Sec-Purpose`, or the older `Purpose`). A crawler or link preview that sends no
 * fetch metadata is not counted.
 */
function isSignInPageNavigation(request: Request, pathname: string): boolean {
  const { headers } = request;
  return (
    request.method === "GET" &&
    dashboardRouteOf(pathname) === "/sign-in" &&
    headers.get("sec-fetch-mode") === "navigate" &&
    headers.get("sec-fetch-dest") === "document" &&
    !headers.has("sec-purpose") &&
    !headers.has("purpose")
  );
}

const notFound = () =>
  Response.json({ error: { code: "not_found", message: "not found" } }, { status: 404 });

/** The internal error of a refused setting; the approval page's headers hold on every response under its path. */
function internalError(pathname: string): Response {
  const headers = pathname.startsWith(APPROVAL_PATH_PREFIX) ? APPROVAL_SECURITY_HEADERS : {};
  return Response.json(internalErrorBody, { status: 500, headers });
}

/**
 * How the request's host is served (ADR 0053), or null after logging a refused
 * origin setting. With API_ORIGIN and MCP_ORIGIN unset, every host is the app's
 * without reading APP_ORIGIN, so a missing or wrong APP_ORIGIN still fails only
 * where it is used; `hostRoutingOf` covers origins set equal to it.
 */
function hostRoutingOrLog(env: Settings, url: URL): HostRouting | null {
  if (!env.API_ORIGIN && !env.MCP_ORIGIN) return "app";
  try {
    return hostRoutingOf(servedOrigins(env), url);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    logError(`refusing to serve: ${error.message}`);
    return null;
  }
}

/** The request without its cookies: off the app's host, no session authenticates (ADR 0053). */
function withoutCookie(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  return new Request(request, { headers });
}

/** Serves a request its host serves (ADR 0053), as one origin served every request before the split. */
async function serve(request: Request, ports: Ports): Promise<Response> {
  const env = ports.settings;
  const { pathname } = new URL(request.url);
  // Sign-in needs none of the API's settings but ADMIN_EMAILS, and the API none of sign-in's.
  // The OAuth metadata documents (ADR 0051) are sign-in's too; they answer 404 with MCP_OAUTH off.
  const metadata = (METADATA_PATHS as readonly string[]).includes(pathname);
  // With MCP_OAUTH off they never reach sign-in, so its settings cannot turn the 404 into a 500.
  if (metadata && !mcpOAuthOn(env)) return notFound();
  if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || metadata) {
    const signIn = signInOrLog(ports);
    return signIn === null ? internalError(pathname) : signIn.fetch(request);
  }
  // The dashboard is static: it is served whatever the API's configuration.
  if (ports.dashboardAssets !== null && !isApiPath(pathname)) {
    const page = await serveDashboard(ports.dashboardAssets, request, {
      mcp: dashboardMcp(env),
      help: helpLinksOrLog(env),
      terms: dashboardTerms(ports),
      turnstileSiteKey: dashboardTurnstileSiteKey(env),
      googleSignIn: dashboardGoogleSignIn(env),
      // Billing is enforced only in cloud mode; a self-hosted installation bills no one.
      billing: isCloudMode(env),
    });
    if (page.status === 200 && isSignInPageNavigation(request, pathname)) {
      countFunnelStep(funnelCountsOf(ports), "sign_in_page_served", ports.clock.now());
    }
    return page;
  }
  const built = buildWiringOrLog(ports);
  if (built === null) return internalError(pathname);
  if (pathname === MCP_PATH) return built.mcp(request);
  if (isUnselectedProviderEvents(pathname, built.deps.emailProvider.name)) {
    // 503, not the 404 of an unknown provider: EventBridge dead-letters a 404 at once but
    // retries a 5xx for 24 hours, so SES events sent before the rollout arrive once it is done.
    return Response.json(internalErrorBody, { status: 503 });
  }
  if (built.operator !== null && pathname.startsWith(OPERATOR_PATH_PREFIX)) {
    return built.operator.fetch(request);
  }
  return built.app.fetch(request);
}

/** Answers a request with the ports of the root that received it. */
export async function handleRequest(request: Request, ports: Ports): Promise<Response> {
  const response = await serveByHost(request, ports);
  // Never indexed, on any host (ADR 0053's amendment of 2026-12-10).
  const unindexed = new Response(response.body, response);
  unindexed.headers.set("x-robots-tag", "noindex");
  return unindexed;
}

async function serveByHost(request: Request, ports: Ports): Promise<Response> {
  const url = new URL(request.url);
  const routing = hostRoutingOrLog(ports.settings, url);
  if (routing === null) return internalError(url.pathname);
  if (routing === "app") return serve(request, ports);
  if (routing === "not_found") return notFound();
  // The API's and MCP's hosts take a bearer credential only.
  return serve(withoutCookie(request), ports);
}
