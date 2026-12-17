// SPDX-License-Identifier: AGPL-3.0-only
import { createCimdClientDiscovery } from "@better-auth/cimd";
import type { BetterAuthPlugin } from "@better-auth/core";
import { isAPIError } from "@better-auth/core/utils/is-api-error";
import { mcp } from "@better-auth/mcp";
import { extendOAuthProvider, type ClientDiscovery } from "@better-auth/oauth-provider";
import { randomIdGenerator } from "@customer-lite/adapter-webcrypto";
import { API_SCOPES, CREDENTIAL_PREFIXES, logError } from "@customer-lite/core";
import { APIError } from "better-auth/api";
import type { Kysely } from "kysely";
import { separateResolutions } from "./cimd-resolutions";
import { createClientMetadataFetch } from "./client-metadata-fetch";
import { consentGrant } from "./consent-grant";
import { hostKeyOf, ipKeyOf } from "./limit-keys";
import type { McpOAuthSettings, SignInOptions } from "./options";
import { retryAfterLimits, type RateLimitRule, type RateLimitStore } from "./rate-limits";

// The authorization server of MCP OAuth (ADR 0051): Better Auth's mcp() and
// cimd(), configured as the ADR decides. Only the mount (oauth-routes.ts)
// reaches its endpoints.

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The lifetimes of ADR 0051, in seconds. */
export const MCP_OAUTH_LIFETIMES = {
  accessToken: HOUR,
  code: MINUTE,
  /** Unused, a refresh token expires; each rotation starts it again. */
  refreshToken: 30 * DAY,
  /** A grant ends this long after consent, whatever its use. */
  grant: 90 * DAY,
  /** A retried refresh within it gets the same response again. */
  refreshTokenReuse: 10,
} as const;

/** How long cimd() keeps a client's document before it revalidates it; the cron prunes rows older, except a known client's and those a token names. */
export const CIMD_REVALIDATION_SECONDS = 60 * MINUTE;

/**
 * Fetches of the metadata document of a client not yet stored, in
 * `auth_rate_limits` (ADR 0051), on top of cimd()'s per-isolate budgets: per
 * client IP, and per host of the client_id, an hour. A stored client's
 * document is fetched again without them, so a flood of new client_ids on a
 * host cannot lock out the clients already stored there, nor a known one
 * (`KNOWN_CIMD_CLIENT_IDS`), which pays the per-IP limit only.
 */
export const CIMD_FETCH_LIMITS: Record<"ip" | "host", RateLimitRule> = {
  ip: { window: 60 * MINUTE, max: 20 },
  host: { window: 60 * MINUTE, max: 60 },
};

/**
 * The CIMD clients the authorization server knows by their client_id (ADR
 * 0051, L1, #99). One not yet stored pays only the per-IP fetch limit, not
 * its host's, so random paths on its host cannot lock it out; a global limit
 * of its own would let anyone spend it. The cron never prunes its row, so once
 * it has connected it pays nothing. An entry is a public, well-known client's
 * metadata URL, matched exactly.
 */
export const KNOWN_CIMD_CLIENT_IDS: ReadonlySet<string> = new Set([
  "https://claude.ai/oauth/claude-code-client-metadata",
]);

/**
 * Authorization requests in `auth_rate_limits` (ADR 0051): per client IP, ten
 * minutes. None per client host: anyone could spend a shared client's.
 */
export const AUTHORIZE_LIMITS: Record<"ip", RateLimitRule> = {
  ip: { window: 10 * MINUTE, max: 30 },
};

/**
 * Whether the metadata document at `clientIdUrl` may be fetched now (ADR
 * 0051): always for a client already stored; for a new one, within the limits
 * per client IP and then per host, so a refused IP spends no host's limit,
 * and for a known one (`KNOWN_CIMD_CLIENT_IDS`) per client IP only. It refuses,
 * and logs it, a request without a usable client IP, and refuses when the
 * store fails.
 */
export function createFetchAdmission(options: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  rateLimits: RateLimitStore;
  clientIpHeader: string;
}): (clientIdUrl: string, headers: Headers | undefined) => Promise<boolean> {
  return async (clientIdUrl, headers) => {
    try {
      const stored = await options.db
        .selectFrom("oauth_clients")
        .select("id")
        .where("client_id", "=", clientIdUrl)
        .executeTakeFirst();
      if (stored !== undefined) return true;
      const ip = ipKeyOf(headers?.get(options.clientIpHeader));
      if (ip === null) {
        logError("refusing a client metadata fetch without a client IP");
        return false;
      }
      const limits: Array<readonly [string, RateLimitRule]> = [
        [`cimd-fetch:ip:${ip}`, CIMD_FETCH_LIMITS.ip],
      ];
      if (!KNOWN_CIMD_CLIENT_IDS.has(clientIdUrl)) {
        const host = hostKeyOf(clientIdUrl);
        if (host === null) return false;
        limits.push([`cimd-fetch:host:${host}`, CIMD_FETCH_LIMITS.host]);
      }
      return (await retryAfterLimits(options.rateLimits, limits)) === null;
    } catch (error) {
      logError(
        `client metadata fetch limits threw ${error instanceof Error ? error.name : typeof error}`,
      );
      return false;
    }
  };
}

/** Our admission's refusal, inside cimd()'s resolution. */
class FetchNotAdmitted extends Error {
  override name = "FetchNotAdmitted";
}

/** Our refusal of a client that is not stored, as the client sees it. */
const fetchRefused = () =>
  new APIError("BAD_REQUEST", {
    error: "invalid_client",
    error_description: "client metadata fetch refused",
  });

/**
 * cimd()'s client discovery (ADR 0051), with the fetch admission above, and a
 * stored client served as stored when a fetch of its document is refused, by
 * our admission or by cimd()'s own per-isolate budget: a cold isolate must not
 * turn a connected client's refresh into `invalid_client`. A client not yet
 * stored is admitted before cimd() runs, so a refused request never spends
 * cimd()'s per-isolate budget. No resolution joins another request's
 * (`separateResolutions`).
 */
export function cimdDiscovery(options: SignInOptions, mcpOAuth: McpOAuthSettings): ClientDiscovery {
  const admit = createFetchAdmission(options);
  // The resolutions admitted already, so the hook does not charge them twice.
  const admitted = new WeakSet<object>();
  const headersOf = (ctx: { request?: Request; headers?: Headers }) =>
    ctx.request?.headers ?? ctx.headers;
  const fetchClientMetadataResource = createClientMetadataFetch({
    // The app's host always, whatever the composition root lists.
    ownHosts: [options.appOrigin, ...mcpOAuth.ownOrigins].map((origin) => new URL(origin).hostname),
    network: mcpOAuth.network,
  });
  const newDiscovery = () =>
    createCimdClientDiscovery({
      fetchClientMetadataResource,
      // Called only before a metadata document's fetch: a client's JWKS is not limited here.
      async isMetadataDocumentUrlAllowed(clientIdUrl, ctx) {
        if (admitted.has(ctx) || (await admit(clientIdUrl, headersOf(ctx)))) return true;
        throw new FetchNotAdmitted();
      },
      metadataRevalidationInterval: CIMD_REVALIDATION_SECONDS,
      metadataProfile: "mcp-2026-07-28",
    });
  // Its fields but `resolve` hold no state: one instance serves them all.
  const discovery = newDiscovery();
  const resolve = separateResolutions(
    () => newDiscovery().resolve,
    () => Date.now(),
  );
  return {
    ...discovery,
    async resolve(ctx, clientId, existingClient) {
      if (!existingClient && discovery.matches(clientId)) {
        if (!(await admit(clientId, headersOf(ctx)))) throw fetchRefused();
        admitted.add(ctx);
      }
      try {
        return await resolve(ctx, clientId, existingClient);
      } catch (error) {
        const refused =
          error instanceof FetchNotAdmitted ||
          (isAPIError(error) && error.status === "TOO_MANY_REQUESTS");
        // The hook refuses only a stored client's refetch: one not stored is admitted above.
        if (refused && existingClient) return existingClient;
        throw error;
      }
    },
  };
}

/** cimd() as a plugin, contributing `cimdDiscovery` instead of its own. */
function cimdPlugin(discovery: ClientDiscovery): BetterAuthPlugin {
  const extension = { clientDiscovery: discovery };
  return {
    id: "cimd",
    init(ctx) {
      extendOAuthProvider(ctx, extension);
    },
  };
}

/** The scopes the authorization server offers: the API scopes, and `offline_access` for refresh tokens. */
const OAUTH_SCOPES = [...API_SCOPES, "offline_access"] as const;

/** The protected resource, `/mcp`, of MCP's origin (RFC 8707, RFC 9728). */
export const mcpResourceOf = (mcpOrigin: string) => `${mcpOrigin}/mcp`;

/** The path of the protected resource's metadata on MCP's origin (RFC 9728). */
export const MCP_PROTECTED_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

/** Where the protected resource's metadata is (RFC 9728), as the `/mcp` challenge names it. */
export const mcpProtectedResourceMetadataUrl = (mcpOrigin: string) =>
  `${mcpOrigin}${MCP_PROTECTED_RESOURCE_METADATA_PATH}`;

/** The dashboard page that signs the user in if needed, then asks for consent. */
const CONSENT_PAGE = "/oauth/consent";

/** 256 random bits, base64url: an access or refresh token without its prefix. */
const random256 = () => randomIdGenerator.secret();

/** `camelCase` → `snake_case`, an acronym as one word: `requirePKCE` → `require_pkce`. */
const snake = (name: string) => name.replace(/[A-Z]+/g, (c) => `_${c.toLowerCase()}`);

/** Our table names and snake_case columns for the plugin's models, like the rest of the control plane. */
function schemaOf(models: Record<string, { table: string; fields: readonly string[] }>) {
  return Object.fromEntries(
    Object.entries(models).map(([model, { table, fields }]) => [
      model,
      { modelName: table, fields: Object.fromEntries(fields.map((f) => [f, snake(f)])) },
    ]),
  );
}

/** The plugin's fields whose names are not already snake_case, per model (better-auth 1.7.25). */
const OAUTH_TABLES = {
  oauthClient: {
    table: "oauth_clients",
    fields: [
      "clientId",
      "clientSecret",
      "clientDiscoveryId",
      "skipConsent",
      "enableEndSession",
      "subjectType",
      "clientCredentialsScopes",
      "userId",
      "createdAt",
      "updatedAt",
      "softwareId",
      "softwareVersion",
      "softwareStatement",
      "redirectUris",
      "postLogoutRedirectUris",
      "backchannelLogoutUri",
      "backchannelLogoutSessionRequired",
      "tokenEndpointAuthMethod",
      "applicationType",
      "jwksUri",
      "grantTypes",
      "responseTypes",
      "requirePKCE",
      "dpopBoundAccessTokens",
      "referenceId",
    ],
  },
  oauthResource: {
    table: "oauth_resources",
    fields: [
      "accessTokenTtl",
      "refreshTokenTtl",
      "signingAlgorithm",
      "signingKeyId",
      "allowedScopes",
      "customClaims",
      "dpopBoundAccessTokensRequired",
      "createdAt",
      "updatedAt",
      "policyVersion",
    ],
  },
  oauthClientResource: {
    table: "oauth_client_resources",
    fields: ["clientId", "resourceId", "createdAt"],
  },
  oauthRefreshToken: {
    table: "oauth_refresh_tokens",
    fields: [
      "clientId",
      "sessionId",
      "userId",
      "referenceId",
      "authorizationCodeId",
      "requestedUserInfoClaims",
      "expiresAt",
      "createdAt",
      "rotatedAt",
      "rotationReplayResponse",
      "rotationReplayExpiresAt",
      "authTime",
    ],
  },
  oauthAccessToken: {
    table: "oauth_access_tokens",
    fields: [
      "clientId",
      "sessionId",
      "userId",
      "referenceId",
      "authorizationCodeId",
      "requestedUserInfoClaims",
      "refreshId",
      "expiresAt",
      "createdAt",
    ],
  },
  oauthConsent: {
    table: "oauth_consents",
    fields: [
      "clientId",
      "userId",
      "referenceId",
      "requestedUserInfoClaims",
      "createdAt",
      "updatedAt",
    ],
  },
  oauthClientAssertion: { table: "oauth_client_assertions", fields: ["expiresAt"] },
} as const;

/** Whether a redirect URI's scheme is one we accept: `https` with a host, or `http` on loopback. */
export function redirectSchemeAllowed(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash !== "") return false;
  if (url.protocol === "https:") return url.hostname !== "";
  return isLoopbackHttp(url);
}

/** The loopback hosts a native client listens on (RFC 8252 §7.3). */
const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/** Whether `url` is plain HTTP to a loopback host: a native client's redirect. */
export function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
}

/** mcp() and cimd() as ADR 0051 configures them, for `createBetterAuth`. */
export function mcpOAuthPlugins(options: SignInOptions, mcpOAuth: McpOAuthSettings) {
  return [
    mcp({
      resource: mcpResourceOf(mcpOAuth.mcpOrigin),
      // Signed out, the consent page signs the user in first and comes back.
      loginPage: CONSENT_PAGE,
      consentPage: CONSENT_PAGE,
      // No openid: no ID tokens and no OpenID discovery document.
      scopes: [...OAUTH_SCOPES],
      disableJwtPlugin: true,
      grantTypes: ["authorization_code", "refresh_token"],
      accessTokenExpiresIn: MCP_OAUTH_LIFETIMES.accessToken,
      codeExpiresIn: MCP_OAUTH_LIFETIMES.code,
      refreshTokenExpiresIn: MCP_OAUTH_LIFETIMES.refreshToken,
      refreshTokenReuseInterval: MCP_OAUTH_LIFETIMES.refreshTokenReuse,
      prefix: {
        opaqueAccessToken: CREDENTIAL_PREFIXES.grantAccessToken,
        refreshToken: CREDENTIAL_PREFIXES.grantRefreshToken,
      },
      generateOpaqueAccessToken: random256,
      generateRefreshToken: random256,
      storeTokens: "hashed",
      // The plugin's decision replaced, not narrowed: it accepts private-use schemes.
      validateRedirectUri: (uri, _registered, defaultResult) =>
        defaultResult && redirectSchemeAllowed(uri),
      postLogin: {
        page: CONSENT_PAGE,
        shouldRedirect: () => false,
        // Outside our consent POST a fresh value, so no stored consent ever matches
        // and the authorize endpoint never issues a code by itself.
        consentReferenceId: () =>
          consentGrant.getStore()?.grantId ?? `unconsented:${crypto.randomUUID()}`,
      },
      schema: schemaOf(OAUTH_TABLES),
    }),
    cimdPlugin(cimdDiscovery(options, mcpOAuth)),
  ];
}
