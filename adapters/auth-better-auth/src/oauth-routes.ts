// SPDX-License-Identifier: AGPL-3.0-only
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import {
  API_SCOPES,
  checkApiAccess,
  consentToGrant,
  isGrantRowLive,
  CREDENTIAL_PREFIXES,
  liveGrantOfToken,
  logError,
  recordGrantUse,
  revokeGrant,
  type ControlStore,
  type ApiAccessEntitlement,
  type GrantVerifier,
} from "@customer-lite/core";
import { sql, type Kysely } from "kysely";
import { createAuthorizationServerStore } from "./authorization-server-store";
import type { BetterAuthInstance } from "./better-auth";
import { consentGrant } from "./consent-grant";
import { ipKeyOf } from "./limit-keys";
import {
  AUTHORIZE_LIMITS,
  CIMD_REVALIDATION_SECONDS,
  isLoopbackHttp,
  KNOWN_CIMD_CLIENT_IDS,
  MCP_OAUTH_LIFETIMES,
  MCP_PROTECTED_RESOURCE_METADATA_PATH,
  mcpResourceOf,
} from "./mcp-oauth";
import { retryAfterLimits, type RateLimitRule, type RateLimitStore } from "./rate-limits";
import { AUTH_BASE_PATH } from "./routes";
import { logServerErrorAnswer } from "./server-error-log";

// The mount's OAuth routes (ADR 0051): the metadata documents, authorize,
// token, revocation, and our consent POST. Every other endpoint of the plugin
// answers 404, because the mount forwards only its route table.

/** The metadata documents, at the locations RFC 8414 and RFC 9728 derive; nothing else under `/.well-known/`. */
export const METADATA_PATHS = [
  `/.well-known/oauth-authorization-server${AUTH_BASE_PATH}`,
  MCP_PROTECTED_RESOURCE_METADATA_PATH,
] as const;
export type MetadataPath = (typeof METADATA_PATHS)[number];

const AUTHORIZE_PATH = "/oauth2/authorize";
const TOKEN_PATH = "/oauth2/token";
const REVOKE_PATH = "/oauth2/revoke";
const CONSENT_PATH = "/oauth2/consent";

/** The parameters the plugin adds when it signs an authorization request (better-auth 1.7.25). */
const SIGNATURE_PARAMS = ["sig", "exp", "ba_iat", "ba_pl", "ba_param"];

/** Consents per user, and per client IP, before `consentToGrant` writes anything (ADR 0051). */
const CONSENT_LIMITS: Record<"user" | "ip", RateLimitRule> = {
  user: { window: 60 * 60, max: 10 },
  ip: { window: 60 * 60, max: 30 },
};

/** The OAuth routes under the mount, and how the mount reads their requests. */
export const OAUTH_ROUTES = [
  // A browser's navigation, with the session cookie.
  { method: "GET", path: AUTHORIZE_PATH, body: "none" },
  // Called by clients with form bodies and no cookie.
  { method: "POST", path: TOKEN_PATH, body: "form" },
  { method: "POST", path: REVOKE_PATH, body: "form" },
  // The consent page's JSON POST, under the CSRF rule of ADR 0040.
  { method: "POST", path: CONSENT_PATH, body: "json" },
] as const;
export type OAuthRoute = (typeof OAUTH_ROUTES)[number];

const CORS = { "access-control-allow-origin": "*" } as const;

/** An OAuth error response (RFC 6749 §5.2). */
const oauthError = (error: string, status = 400) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store", ...CORS } });

/** The unkeyed SHA-256, base64url, of a token without its prefix: how the plugin stores it. */
async function storedHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  let s = "";
  for (const b of new Uint8Array(digest)) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const withoutPrefix = (token: string, prefix: string) =>
  token.startsWith(prefix) ? token.slice(prefix.length) : null;

const isoNow = () => new Date().toISOString();

function withHeaders(response: Response, headers: Record<string, string>): Response {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) out.headers.set(name, value);
  return out;
}

/** The page the authorize endpoint answers on our origin when it cannot redirect yet. */
function authorizeErrorPage(
  message: string,
  status = 400,
  extra: Record<string, string> = {},
): Response {
  const body = `<!doctype html><meta charset="utf-8"><title>Cannot connect</title><h1>Cannot connect</h1><p>${message}</p>`;
  return new Response(body, {
    status,
    headers: {
      ...extra,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

export interface OAuthMountOptions {
  auth: BetterAuthInstance;
  rateLimits: RateLimitStore;
  /** The request header that carries the client IP, as sign-in reads it. */
  clientIpHeader: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  appOrigin: string;
  /** `MCP_ORIGIN` (ADR 0053): the resource every grant is for is `{mcpOrigin}/mcp`. */
  mcpOrigin: string;
  secret: string;
  control: ControlStore;
  /**
   * Whether a grant's workspace may be reached through the API (ADR 0076), checked here at
   * consent, at the code's exchange, and at each refresh; core's dispatch checks each use.
   * Revocation never checks it.
   */
  apiAccess: ApiAccessEntitlement;
  /** The signed-in user of a cookie, as sign-in reads it (the list and ADR 0070 included), or null. */
  currentUser(cookieHeader: string | null): Promise<{ id: string; email: string } | null>;
  /** Whether an address may still use the installation: the list, or an invitation that lets it in (ADR 0070). */
  admitted(email: string): Promise<boolean>;
}

export interface OAuthMount {
  /** Serves the metadata document at `path`, the request's path. */
  serveMetadata(request: Request, path: MetadataPath): Promise<Response>;
  /** Serves an OAuth route, once the mount has applied its rules for the route's body. */
  serve(request: Request, route: OAuthRoute): Promise<Response>;
  grantVerifier: GrantVerifier;
  /** The daily cron's part (ADR 0051). */
  deleteExpiredRows(): Promise<void>;
}

export function createOAuthMount(options: OAuthMountOptions): OAuthMount {
  const { auth, db, appOrigin } = options;
  const resource = mcpResourceOf(options.mcpOrigin);
  const authorizationServer = createAuthorizationServerStore(db);

  /** The plugin's answer to a request for `path`, with a 5xx it answers itself logged. */
  async function pluginAnswer(path: string, request: Request): Promise<Response> {
    const response = await auth.handler(request);
    await logServerErrorAnswer(path, response);
    return response;
  }

  /**
   * The key of the client IP's limits, from the header sign-in has already
   * required (`ipKeyOf`: IPv6 by its /64). Null only if that check was bypassed:
   * the caller then refuses rather than share one key among such requests.
   */
  const clientIpKeyOf = (request: Request) => ipKeyOf(request.headers.get(options.clientIpHeader));

  /** Adds `cl_oac_` to a code on its way to a client's redirect URI. */
  function prefixCode(location: string): string {
    let target: URL;
    try {
      target = new URL(location, appOrigin);
    } catch {
      return location;
    }
    if (target.origin === appOrigin) return location;
    const code = target.searchParams.get("code");
    if (!code) return location;
    target.searchParams.set("code", CREDENTIAL_PREFIXES.authorizationCode + code);
    return target.toString();
  }

  /** The plugin's answer with any code it carries prefixed: in `Location`, or a JSON `url`. */
  async function prefixCodeIn(response: Response): Promise<Response> {
    const location = response.headers.get("location");
    if (location) return withHeaders(response, { location: prefixCode(location) });
    if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
      return response;
    }
    const text = await response.text();
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return new Response(text, { status: response.status, headers });
    }
    if (
      typeof body === "object" &&
      body !== null &&
      typeof (body as { url?: unknown }).url === "string"
    ) {
      const prefixed = { ...body, url: prefixCode((body as { url: string }).url) };
      return new Response(JSON.stringify(prefixed), { status: response.status, headers });
    }
    return new Response(text, { status: response.status, headers });
  }

  /** The `url` of the plugin's JSON answer, where the caller is to send the browser; else null. */
  async function jsonUrlOf(response: Response): Promise<string | null> {
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("application/json")) return null;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { url?: unknown } | null;
    return typeof body?.url === "string" ? body.url : null;
  }

  /** The request again, with this form body and no cookie: clients authenticate by the form alone. */
  function formRequest(request: Request, form: URLSearchParams): Request {
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.delete("cookie");
    return new Request(request.url, { method: "POST", headers, body: form.toString() });
  }

  /**
   * Whether the authorize endpoint may send the browser to `target`, by `Location`
   * or JSON `url`: our own origin or a loopback redirect. The endpoint never issues
   * a code by itself, so anything else is an error redirect, and anyone can publish
   * a client document listing their own site: sending its errors there, before any
   * consent, would make our origin an open redirect (RFC 9700 §4.11.2).
   */
  function mayRedirect(target: string): boolean {
    let url: URL;
    try {
      url = new URL(target, appOrigin);
    } catch {
      return false;
    }
    return url.origin === appOrigin || isLoopbackHttp(url);
  }

  async function authorize(request: Request): Promise<Response> {
    const query = new URL(request.url).searchParams;
    // Before the plugin has validated the redirect URI, any redirect would be an open redirect.
    const resources = query.getAll("resource");
    if (resources.length !== 1) {
      return authorizeErrorPage(`The application must name exactly one resource, ${resource}.`);
    }
    // Per client IP, before the plugin fetches anything (ADR 0051).
    const ip = clientIpKeyOf(request);
    if (ip === null) return noClientIp();
    const retryAfter = await retryAfterLimits(options.rateLimits, [
      [`oauth-authorize:ip:${ip}`, AUTHORIZE_LIMITS.ip],
    ]);
    if (retryAfter !== null) {
      return authorizeErrorPage(
        "Too many connections in a short time. Wait a while, then try again.",
        429,
        {
          "retry-after": String(retryAfter),
        },
      );
    }
    const response = await pluginAnswer(AUTHORIZE_PATH, request);
    // A browser's navigation gets a `Location`; a fetch, or a request that accepts JSON, a JSON
    // `url`. Each one the answer carries must pass.
    const targets = [response.headers.get("location"), await jsonUrlOf(response)];
    if (targets.some((target) => target !== null && !mayRedirect(target))) {
      await response.body?.cancel();
      return authorizeErrorPage("The application's request was refused. Start again from the app.");
    }
    return prefixCodeIn(response);
  }

  /** Whether the grant's user may still use the installation (the list, or ADR 0070). */
  async function userStillAdmitted(userId: string): Promise<boolean> {
    const user = await options.control.findUser(userId);
    return user !== null && (await options.admitted(user.email));
  }

  /**
   * Before a refresh (ADR 0051): clears the expired replay copies of the token's
   * chain, and answers whether its grant still stands. A refresh of an ended
   * grant gets `invalid_grant`, so the client asks the user to connect again
   * instead of refreshing into tokens /mcp refuses. So does one of a grant whose workspace may not
   * be reached through the API (ADR 0076), `not_entitled`, though the grant stands, so a refresh
   * once the organization pays works again; and when that cannot be read, `unavailable`, which
   * answers a 503 the client may retry, as no grant is known to have ended.
   */
  async function beforeRefresh(
    refreshToken: string,
  ): Promise<"live" | "ended" | "not_entitled" | "unavailable" | "unknown"> {
    const bare = withoutPrefix(refreshToken, CREDENTIAL_PREFIXES.grantRefreshToken);
    if (bare === null) return "unknown";
    const row = await db
      .selectFrom("oauth_refresh_tokens")
      .select(["reference_id", "revoked", "rotated_at"])
      .where("token", "=", await storedHash(bare))
      .executeTakeFirst();
    if (row === undefined || row.reference_id === null) return "unknown";
    // Revoked through the revocation endpoint (a rotation marks its token revoked too, with
    // rotated_at): refused here, so the plugin never takes its use for a replay and ends
    // every token of the user and client.
    if (row.revoked !== null && row.rotated_at === null) return "ended";
    await sql`UPDATE oauth_refresh_tokens SET rotation_replay_response = NULL
      WHERE reference_id = ${row.reference_id} AND rotation_replay_response IS NOT NULL
        AND rotation_replay_expires_at < ${isoNow()}`.execute(db);
    const grant = await options.control.findGrant(row.reference_id as string);
    const now = Date.now();
    if (grant === null || !isGrantRowLive(grant, now)) return "ended";
    if (!(await userStillAdmitted(grant.userId))) return "ended";
    const checked = await checkApiAccess(options.apiAccess, grant.workspaceId, now);
    switch (checked.outcome) {
      case "entitled":
        return "live";
      case "subscription_required":
        return "not_entitled";
      default:
        return "unavailable";
    }
  }

  /**
   * The plugin's answer to a code's exchange, once the grant of the access token it issued is
   * entitled (ADR 0076). One that is not, or whose entitlement cannot be read, ends with its tokens,
   * and the client gets `invalid_grant`: the consent that made it was checked, but the code may
   * outlive a payment. The code is spent either way, and a grant is only ever used through its
   * one code (as at consent), so ending it leaves nothing behind; the client starts again.
   */
  async function entitledExchange(response: Response): Promise<Response> {
    if (response.status !== 200) return response;
    const issued = (await response
      .clone()
      .json()
      .catch(() => null)) as { access_token?: unknown } | null;
    const found =
      typeof issued?.access_token === "string" ? await findToken(issued.access_token) : null;
    const grant = found?.grantId == null ? null : await options.control.findGrant(found.grantId);
    // Refused all the same; logged, as every exchange would fail so if the plugin's answer changed.
    if (grant === null) logError("an exchanged code's access token names no grant");
    const checked =
      grant === null
        ? null
        : await checkApiAccess(options.apiAccess, grant.workspaceId, Date.now());
    if (checked?.outcome === "entitled") return response;
    await response.body?.cancel();
    if (grant !== null) await endGrantAndTokens(grant.id);
    return oauthError("invalid_grant");
  }

  /** Whether a request names exactly our resource, once (RFC 8707 allows several; we serve one). */
  const namesOnlyOurResource = (params: URLSearchParams) => {
    const named = params.getAll("resource");
    return named.length === 1 && named[0] === resource;
  };

  async function token(request: Request, form: URLSearchParams): Promise<Response> {
    switch (form.get("grant_type")) {
      case "authorization_code": {
        // The plugin would issue a token with no audience, or several; /mcp accepts only its own.
        if (!namesOnlyOurResource(form)) return oauthError("invalid_target");
        const code = withoutPrefix(form.get("code") ?? "", CREDENTIAL_PREFIXES.authorizationCode);
        if (code === null) return oauthError("invalid_grant");
        form.set("code", code);
        break;
      }
      case "refresh_token":
        if (form.has("resource") && !namesOnlyOurResource(form))
          return oauthError("invalid_target");
        switch (await beforeRefresh(form.get("refresh_token") ?? "")) {
          case "ended":
          case "not_entitled":
            return oauthError("invalid_grant");
          case "unavailable":
            return oauthError("temporarily_unavailable", 503);
        }
        break;
    }
    const answer = await pluginAnswer(TOKEN_PATH, formRequest(request, form));
    const answered =
      form.get("grant_type") === "authorization_code" ? await entitledExchange(answer) : answer;
    return withHeaders(answered, CORS);
  }

  /** A token's row, by its hash, in the table its prefix names; null if unknown. */
  async function findToken(value: string) {
    const access = withoutPrefix(value, CREDENTIAL_PREFIXES.grantAccessToken);
    const refresh = withoutPrefix(value, CREDENTIAL_PREFIXES.grantRefreshToken);
    const bare = access ?? refresh;
    if (bare === null) return null;
    const table = access !== null ? "oauth_access_tokens" : "oauth_refresh_tokens";
    const row = await db
      .selectFrom(table)
      .select(["id", "client_id", "revoked", "reference_id"])
      .where("token", "=", await storedHash(bare))
      .executeTakeFirst();
    return row
      ? {
          table,
          id: row.id as string,
          clientId: row.client_id as string,
          revoked: row.revoked !== null,
          grantId: row.reference_id as string | null,
        }
      : null;
  }

  /** Ends a grant and deletes every token row that names it; rows a failure leaves, the cron deletes. */
  async function endGrantAndTokens(grantId: string): Promise<void> {
    const revoked = await revokeGrant(options.control, authorizationServer, grantId, Date.now());
    if (!revoked.tokensDeleted) logError("deleting a revoked grant's tokens failed", revoked.error);
  }

  /**
   * RFC 7009, answered by the mount itself: the plugin takes a second revocation
   * of a refresh token for a replay and ends every token of the user and client,
   * so two concurrent revocations would end the user's other grants too.
   *
   * A refresh token's revocation ends its whole grant, whether the token is the
   * newest of its chain, rotated already, or revoked: a grant has exactly one
   * chain, so the client is done with it (RFC 7009 §2.1: every token of the same
   * grant). Ending the grant, which every token's use checks, cannot lose a race
   * with a rotation, and it ends the access tokens issued earlier in the chain too.
   */
  async function revoke(form: URLSearchParams): Promise<Response> {
    const found = await findToken(form.get("token") ?? "");
    const ok = () =>
      new Response(null, { status: 200, headers: { "cache-control": "no-store", ...CORS } });
    if (found === null) return ok();
    if (found.table === "oauth_refresh_tokens") {
      if (form.get("client_id") !== found.clientId) return oauthError("invalid_client", 401);
      if (found.grantId !== null) await endGrantAndTokens(found.grantId);
      return ok();
    }
    // An access token alone: an already revoked one is answered 200.
    if (found.revoked) return ok();
    if (form.get("client_id") !== found.clientId) return oauthError("invalid_client", 401);
    await sql`UPDATE oauth_access_tokens SET revoked = ${isoNow()}
      WHERE id = ${found.id} AND revoked IS NULL`.execute(db);
    return ok();
  }

  /** The consent page's answer to a signature that ended: the client's own request, to sign again. */
  function requestExpired(oauthQuery: string): Response {
    const query = new URLSearchParams(oauthQuery);
    for (const name of SIGNATURE_PARAMS) query.delete(name);
    const restart = `${appOrigin}${AUTH_BASE_PATH}${AUTHORIZE_PATH}?${query}`;
    return Response.json(
      { error: "request_expired", restart },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  /** A limited route reached without a usable client IP: refused, and logged, never keyed on "". */
  function noClientIp(): Response {
    logError("refusing an OAuth request without a client IP");
    return new Response(null, { status: 500, headers: { "cache-control": "no-store" } });
  }

  /** Consents per user and per client IP (ADR 0051); the refusal, or null within both. */
  async function consentLimited(request: Request, userId: string): Promise<Response | null> {
    const ip = clientIpKeyOf(request);
    if (ip === null) return noClientIp();
    const retryAfter = await retryAfterLimits(options.rateLimits, [
      [`oauth-consent:user:${userId}`, CONSENT_LIMITS.user],
      [`oauth-consent:ip:${ip}`, CONSENT_LIMITS.ip],
    ]);
    if (retryAfter === null) return null;
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { "retry-after": String(retryAfter), "cache-control": "no-store" },
      },
    );
  }

  /**
   * The consent's refusal for an organization that needs a paid subscription (ADR 0076): it names
   * the organization only to one of its admins, who can subscribe for it on its billing page; any
   * other member asks an admin.
   */
  async function subscriptionRequired(userId: string, organizationId: string | null) {
    const admin =
      organizationId !== null &&
      (await options.control.isOrganizationAdmin(organizationId, userId));
    return Response.json(
      { error: "subscription_required", ...(admin ? { organization_id: organizationId } : {}) },
      { status: 402, headers: { "cache-control": "no-store" } },
    );
  }

  /** Whether the plugin's consent answer sends the browser back with a code. */
  async function carriesCode(response: Response): Promise<boolean> {
    if (!response.ok) return false;
    const url = await jsonUrlOf(response);
    if (url === null) return false;
    try {
      return new URL(url).searchParams.has("code");
    } catch {
      return false;
    }
  }

  async function consent(request: Request): Promise<Response> {
    const body = (await request
      .clone()
      .json()
      .catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.oauth_query !== "string" || typeof body.accept !== "boolean") {
      return oauthError("invalid_request");
    }
    const forward = (payload: Record<string, unknown>) => {
      const headers = new Headers(request.headers);
      headers.delete("content-length");
      return pluginAnswer(
        CONSENT_PATH,
        new Request(request.url, { method: "POST", headers, body: JSON.stringify(payload) }),
      );
    };
    // A signature that ended (60 seconds, a sign-in can take longer) is signed again from
    // the client's own request, a denial's too, so the client still hears the answer.
    if (!(await verifyOAuthQueryParams(body.oauth_query, options.secret))) {
      return requestExpired(body.oauth_query);
    }
    const user = await options.currentUser(request.headers.get("cookie"));
    if (user === null) return oauthError("login_required", 401);
    if (!body.accept) {
      return prefixCodeIn(await forward({ accept: false, oauth_query: body.oauth_query }));
    }
    const query = new URLSearchParams(body.oauth_query);
    const clientId = query.get("client_id");
    if (clientId === null || !namesOnlyOurResource(query)) {
      return oauthError("invalid_request");
    }
    const limited = await consentLimited(request, user.id);
    if (limited !== null) return limited;
    const apiScopes = Array.isArray(body.scopes)
      ? body.scopes.filter((s): s is string => typeof s === "string")
      : [];
    // A consent only narrows what the client asked for: /mcp enforces the grant's scopes, so a
    // scope the client never requested is refused, never stored. The token's scopes are the
    // chosen ones, and offline_access when requested.
    const requested = (query.get("scope") ?? "").split(" ").filter(Boolean);
    const wellFormed =
      apiScopes.length > 0 && apiScopes.every((s) => (API_SCOPES as readonly string[]).includes(s));
    if (wellFormed && !apiScopes.every((s) => requested.includes(s))) {
      return oauthError("scope_not_requested");
    }
    const tokenScopes = requested.filter((s) => apiScopes.includes(s) || s === "offline_access");
    const consented = await consentToGrant(
      {
        control: options.control,
        ids: randomIdGenerator,
        clock: { now: () => Date.now() },
        lifetimeMs: MCP_OAUTH_LIFETIMES.grant * 1000,
        apiAccess: options.apiAccess,
      },
      {
        userId: user.id,
        clientId,
        projectId: typeof body.project_id === "string" ? body.project_id : "",
        apiScopes,
      },
    );
    if (!consented.ok) {
      switch (consented.reason) {
        case "subscription_required":
          return subscriptionRequired(user.id, consented.organizationId);
        case "api_access_unavailable":
          return oauthError(consented.reason, 503);
        case "invalid_scopes":
        case "invalid_client":
          return oauthError(consented.reason, 400);
        default:
          return oauthError(consented.reason, 403);
      }
    }
    // Without a code that names it, nothing could ever use the grant: it ends at once.
    const endGrant = () => options.control.endGrant(consented.grant.id, Date.now());
    let response: Response;
    try {
      response = await consentGrant.run({ grantId: consented.grant.id }, () =>
        forward({
          accept: true,
          oauth_query: body.oauth_query,
          scope: tokenScopes.join(" "),
        }),
      );
    } catch (error) {
      // The forward's error is the one to report, whatever ending the grant does.
      await endGrant().catch(() => logError("ending an uncoded grant failed"));
      throw error;
    }
    if (!(await carriesCode(response))) await endGrant();
    return prefixCodeIn(response);
  }

  return {
    async serveMetadata(request, path) {
      return withHeaders(await pluginAnswer(path, request), CORS);
    },

    async serve(request, route) {
      switch (route.path) {
        case AUTHORIZE_PATH:
          return authorize(request);
        case CONSENT_PATH:
          return consent(request);
        case TOKEN_PATH:
        case REVOKE_PATH: {
          const contentType = request.headers.get("content-type") ?? "";
          if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(contentType)) {
            return oauthError("invalid_request");
          }
          const form = new URLSearchParams(new TextDecoder().decode(await request.arrayBuffer()));
          return route.path === TOKEN_PATH ? token(request, form) : revoke(form);
        }
      }
    },

    grantVerifier: {
      async verify(accessToken) {
        const bare = withoutPrefix(accessToken, CREDENTIAL_PREFIXES.grantAccessToken);
        if (bare === null) return null;
        const row = await db
          .selectFrom("oauth_access_tokens")
          .select(["reference_id", "user_id", "client_id", "resources", "expires_at", "revoked"])
          .where("token", "=", await storedHash(bare))
          .executeTakeFirst();
        const now = Date.now();
        const grant = await liveGrantOfToken(
          options.control,
          row === undefined
            ? null
            : {
                grantId: row.reference_id,
                userId: row.user_id,
                clientId: row.client_id,
                audiences: parseResources(row.resources),
                expiresAt: new Date(row.expires_at).getTime(),
                revoked: row.revoked !== null,
              },
          resource,
          now,
        );
        if (grant === null) return null;
        // A user the list (or ADR 0070) no longer lets in is refused at once, as for sessions.
        if (!(await userStillAdmitted(grant.userId))) return null;
        // The coarse last use (ADR 0051): a hint for the user, so a failed write admits the call.
        await recordGrantUse(options.control, grant, now).catch((error: unknown) =>
          logError("recording a grant's use failed", error),
        );
        return grant;
      },
    },

    async deleteExpiredRows() {
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      // One statement each first, so a failure in the grant pass below leaves them done.
      for (const table of ["oauth_access_tokens", "oauth_refresh_tokens"]) {
        await sql`DELETE FROM ${sql.table(table)} WHERE expires_at < ${now}`.execute(db);
      }
      await sql`UPDATE oauth_refresh_tokens SET rotation_replay_response = NULL
        WHERE rotation_replay_response IS NOT NULL AND rotation_replay_expires_at < ${now}`.execute(
        db,
      );
      await sql`DELETE FROM oauth_client_assertions WHERE expires_at < ${now}`.execute(db);
      // The token rows of ended grants, by core's rule: the grants the rows name, asked of
      // the ControlStore; a reference that names no grant is ended too. D1 caps the
      // statements of one invocation and binds at most 100 parameters to one, so the rows
      // go in chunks of 100 references per table.
      const { rows } = await sql<{ reference_id: string }>`
        SELECT reference_id FROM oauth_access_tokens WHERE reference_id IS NOT NULL
        UNION SELECT reference_id FROM oauth_refresh_tokens WHERE reference_id IS NOT NULL`.execute(
        db,
      );
      const named = rows.map((r) => r.reference_id);
      const live = new Set(
        (await options.control.findGrants(named))
          .filter((grant) => isGrantRowLive(grant, nowMs))
          .map((grant) => grant.id),
      );
      const ended = named.filter((grantId) => !live.has(grantId));
      for (let i = 0; i < ended.length; i += 100) {
        const chunk = ended.slice(i, i + 100);
        for (const table of ["oauth_access_tokens", "oauth_refresh_tokens"]) {
          await sql`DELETE FROM ${sql.table(table)} WHERE reference_id IN (${sql.join(chunk)})`.execute(
            db,
          );
        }
      }
      // CIMD client rows past their cache time, unless a token still names them: their rows
      // cascade from the client's, and cimd() writes the row again at the next authorization.
      // A known client's row is never pruned, so it stays stored (#99); its consent rows then
      // stay until S3's deletion of ended grants' consents.
      const cachedSince = new Date(nowMs - CIMD_REVALIDATION_SECONDS * 1000).toISOString();
      const known = [...KNOWN_CIMD_CLIENT_IDS];
      await sql`DELETE FROM oauth_clients WHERE client_discovery_id = 'cimd'
        AND updated_at < ${cachedSince}
        ${known.length > 0 ? sql`AND client_id NOT IN (${sql.join(known)})` : sql``}
        AND client_id NOT IN (SELECT client_id FROM oauth_access_tokens)
        AND client_id NOT IN (SELECT client_id FROM oauth_refresh_tokens)`.execute(db);
    },
  };
}

/**
 * The resources a token row records, as the plugin stores them: JSON text on SQLite, a `jsonb`
 * array that the driver has parsed already on Postgres, or null.
 */
function parseResources(value: unknown): string[] {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === "string") : [];
}
