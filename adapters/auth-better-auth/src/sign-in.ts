// SPDX-License-Identifier: AGPL-3.0-only
import { isValidIP } from "@better-auth/core/utils/ip";
import { isAPIError } from "@better-auth/core/utils/is-api-error";
import type { APIError } from "better-auth/api";
import {
  internalErrorBody,
  logError,
  temporarilyUnavailableBody,
  type GrantVerifier,
  type SessionVerifier,
} from "@customer-lite/core";
import { sql } from "kysely";
import { isAdmitted } from "./allowlist";
import {
  createBetterAuth,
  SIGN_IN_ERROR_PATH,
  signInMethodOf,
  type BetterAuthInstance,
} from "./better-auth";
import { checkBootstrapToken } from "./bootstrap";
import { deleteExpiredSessionsAndVerifications } from "./internals";
import { runHook } from "./notification-hooks";
import { storeBusyBehind } from "./store-busy";
import type { SignInOptions } from "./options";
import {
  createOAuthMount,
  METADATA_PATHS,
  OAUTH_ROUTES,
  type OAuthMount,
  type OAuthRoute,
} from "./oauth-routes";
import { AUTH_BASE_PATH, authRouteOf, GOOGLE_SIGN_IN_PATH, SEND_CODE_PATH } from "./routes";
import { constantOrNull, logLimiterAnswer, logServerErrorAnswer } from "./server-error-log";

/**
 * Sign-in for one installation (ADR 0040): the `/api/auth/*` mount, the
 * session port, and the cleanup; with MCP OAuth on, also the authorization
 * server's routes and metadata documents, and the grant port (ADR 0051).
 */
export interface SignInAdapter {
  /**
   * Settles once the plugins have initialized; rejects if they could not, and
   * then every answer is 500, so the composition root builds the adapter anew.
   * The plugins write to the database meanwhile, so on Workers it may never
   * settle if the creating request is canceled: a composition root shares the
   * adapter with other requests only once this has settled.
   */
  initialized: Promise<void>;
  /** Serves a request under `/api/auth/`, or, with MCP OAuth on, a metadata document under `/.well-known/`. */
  fetch(request: Request): Promise<Response>;
  sessionVerifier: SessionVerifier;
  /** The verifier of grants' access tokens; null with MCP OAuth off. */
  grantVerifier: GrantVerifier | null;
  /**
   * Deletes expired rows of `sessions`, `verifications`, and `auth_rate_limits`,
   * and with MCP OAuth on, of the OAuth tables (the daily cron).
   */
  deleteExpiredRows(): Promise<void>;
}

const notFound = () =>
  Response.json({ error: { code: "not_found", message: "not found" } }, { status: 404 });

const internalError = () => Response.json(internalErrorBody, { status: 500 });

/** A header's value when it is whole seconds, at least one (Better Auth rounds the end of a window to 0), else null. */
function wholeSeconds(value: string | null): number | null {
  return value !== null && /^\d+$/.test(value) ? Math.max(1, Number(value)) : null;
}

/** A 429 from Better Auth's limiter, which says `X-Retry-After`, says it under the standard header too. */
function withRetryAfter(response: Response): Response {
  if (response.status !== 429 || response.headers.has("retry-after")) return response;
  const retryAfter = wholeSeconds(response.headers.get("x-retry-after"));
  if (retryAfter === null) return response;
  const headers = new Headers(response.headers);
  headers.set("retry-after", String(retryAfter));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** One header of a refusal's headers; null when they are not headers at all. */
function headerOf(headers: unknown, name: string): string | null {
  try {
    return new Headers(headers as HeadersInit).get(name);
  } catch {
    return null;
  }
}

/** The status of a Better Auth refusal when it is a 4xx; `isAPIError` also passes any error named "APIError". */
function refusalStatus(error: APIError): number | null {
  const status = error.statusCode;
  return Number.isInteger(status) && status >= 400 && status < 500 ? status : null;
}

/** A Better Auth refusal as a log line may name it: its status and, when it is a constant, its code; never its message (ADR 0032). */
function refusalSummary(error: APIError): string {
  const status = Number.isInteger(error.statusCode) ? error.statusCode : "with no status";
  const code = constantOrNull(error.body?.code);
  return `APIError ${status}${code ? ` ${code}` : ""}`;
}

/** A 429 refusal's `Retry-After` in whole seconds, at least one; null when it has none. */
function retryAfterOf(error: APIError): number | null {
  return wholeSeconds(headerOf(error.headers, "retry-after"));
}

/**
 * The answer to a Better Auth refusal thrown out of the handler or an `auth.api` call, in
 * the shape the handler answers one with (`{ code, message }`): its own 4xx status, its
 * code when that is a library constant, and a message made of its status name only. A 429
 * keeps the refusal's `Retry-After`.
 */
function refusalResponse(error: APIError, status: number): Response {
  const statusName = constantOrNull(error.status);
  // A refusal built from a numeric status has no name.
  const code = constantOrNull(error.body?.code) ?? statusName ?? "REFUSED";
  const message = statusName?.toLowerCase().replaceAll("_", " ") ?? "refused";
  const retryAfter = status === 429 ? retryAfterOf(error) : null;
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (retryAfter !== null) headers["retry-after"] = String(retryAfter);
  return Response.json({ code, message }, { status, headers });
}

/** One address, as the platform or the installation's proxy sets it; never a list. Better Auth's own check. */
function isUsableIp(value: string | null): boolean {
  return value !== null && isValidIP(value.trim());
}

/** Removes every `token` key at any depth: no response carries a credential the client did not create. */
function withoutTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTokens);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "token")
      .map(([key, inner]) => [key, withoutTokens(inner)]),
  );
}

async function stripTokens(response: Response): Promise<Response> {
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const body = text === "" ? text : JSON.stringify(withoutTokens(JSON.parse(text)));
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

/** A refused Google callback goes back to the dashboard's sign-in page, keeping the cookies it cleared. */
function signInErrorRedirect(appOrigin: string, response: Response): Response {
  const headers = new Headers({
    location: `${appOrigin}${SIGN_IN_ERROR_PATH}?error=sign_in_refused`,
  });
  for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/**
 * Whether a forwarded POST's JSON body names `oauth_query`. The OAuth plugin runs authorize after
 * any sign-in that carries one, and Google's callback then redirects wherever authorize answers,
 * past the mount's redirect rule (ADR 0051). No sign-in of ours sends one: the consent page signs
 * in first, then posts the query to the consent route.
 */
async function namesOAuthQuery(request: Request): Promise<boolean> {
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return typeof body === "object" && body !== null && "oauth_query" in body;
}

export function createSignIn(given: SignInOptions): SignInAdapter {
  checkBootstrapToken(given.bootstrapToken);
  // Compared with the Origin header, which is an origin: no path, no trailing slash.
  const options = { ...given, appOrigin: new URL(given.appOrigin).origin };
  const auth: BetterAuthInstance = createBetterAuth(options);
  // The plugins write to the database when they initialize. Each entry point below awaits
  // this once, first, whatever it answers, so it completes inside the request that created
  // the instance: on Workers, a later request awaiting I/O begun by an earlier, finished one
  // hangs (ADR 0051's spike). A first request answered 404 must not leave it pending.
  const initialized: Promise<void> = auth.$context.then(() => undefined);
  // Observed here too, so a rejection no entry point has awaited yet is not unhandled.
  initialized.catch(() => {});

  /**
   * The cookie's session and its signed-in user, without extending the session. While a list
   * restricts sign-in, a user it no longer lets in (nor ADR 0070) loses every
   * session in the read (better-auth.ts) and reads as signed out.
   */
  async function currentSession(cookieHeader: string | null | undefined) {
    if (!cookieHeader) return null;
    return auth.api.getSession({
      headers: new Headers({ cookie: cookieHeader }),
      query: { disableRefresh: true },
    });
  }

  /** The listed route's answer, without any token. */
  async function serve(request: Request, path: string): Promise<Response> {
    const response = await auth.handler(request);
    await logServerErrorAnswer(path, response);
    logLimiterAnswer(path, response);
    // A sign-in started, as sign-in answered it: a refused or limited request is none.
    if ((path === SEND_CODE_PATH || path === GOOGLE_SIGN_IN_PATH) && response.ok) {
      runHook("onSignInStarted", options.onSignInStarted);
    }
    if (path === "/bootstrap" && response.status === 404) return notFound();
    if (path === "/callback/google" && (response.status < 300 || response.status >= 400)) {
      return signInErrorRedirect(options.appOrigin, response);
    }
    return stripTokens(withRetryAfter(response));
  }

  const forward = (request: Request, path: string) => guarded(path, () => serve(request, path));

  const oauth: OAuthMount | null =
    options.mcpOAuth === null
      ? null
      : createOAuthMount({
          auth,
          rateLimits: options.rateLimits,
          clientIpHeader: options.clientIpHeader,
          db: options.db,
          appOrigin: options.appOrigin,
          mcpOrigin: options.mcpOAuth.mcpOrigin,
          secret: options.secret,
          control: options.mcpOAuth.control,
          apiAccess: options.mcpOAuth.apiAccess,
          currentUser: async (cookieHeader) => (await currentSession(cookieHeader))?.user ?? null,
          admitted: (email) => isAdmitted(options.allowlist, options.admitsUnlisted, email),
        });

  /** The OAuth route a request asks for, with MCP OAuth on; else null. */
  function oauthRouteOf(method: string, pathname: string): OAuthRoute | null {
    if (oauth === null || !pathname.startsWith(`${AUTH_BASE_PATH}/`)) return null;
    const path = pathname.slice(AUTH_BASE_PATH.length);
    return OAUTH_ROUTES.find((r) => r.method === method && r.path === path) ?? null;
  }

  /**
   * Runs a route's work. A busy store (`StoreBusyError`, or a Better Auth refusal caused by one)
   * answers 503 with `Retry-After`, as REST and MCP do; a Better Auth refusal it throws keeps its
   * 4xx status; anything else answers 500. The log names the error, and for a refusal its status and code.
   * Only Better Auth's `onRequest` (its limiter) and the mount's own `auth.api` calls throw
   * refusals here: the handler answers its endpoints' refusals itself, as `{ code, message }`.
   */
  async function guarded(path: string, work: () => Promise<Response>): Promise<Response> {
    try {
      return await work();
    } catch (error) {
      const busy = storeBusyBehind(error);
      if (busy !== null) {
        // As REST and MCP answer it: the route and the error's name, never the database's error.
        logError(`auth route ${path} answered temporarily_unavailable: ${busy.name}`);
        return Response.json(temporarilyUnavailableBody, {
          status: 503,
          headers: { "retry-after": String(busy.retryAfterSeconds) },
        });
      }
      // Never the message: it may quote the request (ADR 0032). The code only when it is a constant.
      if (isAPIError(error)) {
        logError(`auth route ${path} threw ${refusalSummary(error)}`);
        const refused = refusalStatus(error);
        return refused === null ? internalError() : refusalResponse(error, refused);
      }
      const name = error instanceof Error ? error.name : typeof error;
      logError(`auth route ${path} threw ${name}`);
      return internalError();
    }
  }

  async function answer(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const metadataPath = METADATA_PATHS.find((path) => path === pathname);
    if (metadataPath !== undefined) {
      if (oauth === null || request.method !== "GET") return notFound();
      return guarded(pathname, () => oauth.serveMetadata(request, metadataPath));
    }
    const oauthRoute = oauthRouteOf(request.method, pathname);
    const route = oauthRoute ?? authRouteOf(request.method, pathname);
    if (route === null) return notFound();
    if (!isUsableIp(request.headers.get(options.clientIpHeader))) {
      // Without it every client would share one rate-limit bucket; one could block all sign-ins.
      logError(
        `refusing an auth request without a client IP in the ${options.clientIpHeader} header ` +
          "(CLIENT_IP_HEADER and TRUSTED_PROXIES on a container installation)",
      );
      return internalError();
    }
    // The token and revocation endpoints are called by clients, not browsers' cookies: the
    // mount checks their form bodies itself. Every other POST is under the CSRF rule.
    const needsCsrf = request.method !== "GET" && oauthRoute?.body !== "form";
    if (needsCsrf) {
      // CSRF (ADR 0040): same origin and a JSON body, whatever Better Auth checks itself.
      if (request.headers.get("origin") !== options.appOrigin) {
        return Response.json(
          { error: { code: "forbidden", message: "cross-origin request" } },
          { status: 403 },
        );
      }
      const contentType = request.headers.get("content-type") ?? "";
      if (!/^application\/json\s*(;|$)/i.test(contentType)) {
        return Response.json(
          { error: { code: "unsupported_media_type", message: "the body must be JSON" } },
          { status: 415 },
        );
      }
    }
    if (oauthRoute === null && request.method === "POST" && (await namesOAuthQuery(request))) {
      return Response.json(
        { error: { code: "invalid_request", message: "oauth_query is not accepted here" } },
        { status: 400 },
      );
    }
    return oauthRoute === null
      ? forward(request, route.path)
      : guarded(oauthRoute.path, () => oauth!.serve(request, oauthRoute));
  }

  /** The entry points' first step: initialization, or a 500 that names only the error. */
  async function initializedOrError(): Promise<Response | null> {
    try {
      await initialized;
      return null;
    } catch (error) {
      const name = error instanceof Error ? error.name : typeof error;
      logError(`auth initialization threw ${name}`);
      return internalError();
    }
  }

  return {
    initialized,

    async fetch(request) {
      return (await initializedOrError()) ?? answer(request);
    },

    grantVerifier:
      oauth === null
        ? null
        : {
            async verify(accessToken) {
              await initialized;
              return oauth.grantVerifier.verify(accessToken);
            },
          },

    sessionVerifier: {
      /**
       * A Better Auth refusal of the read: a 401 reads as signed out and a 429 as rate
       * limited, each logged by its status and code. Any other rejects with an error that
       * names only those, for the surface to log with its 500, never the library's message.
       * Better Auth 1.7 throws neither from this read (its limiter guards only its router,
       * and the 401 needs a refresh, which `currentSession` disables): they guard an upgrade.
       */
      async verify(cookieHeader) {
        await initialized;
        try {
          const found = await currentSession(cookieHeader);
          return found === null
            ? null
            : { userId: found.user.id, signInMethod: signInMethodOf(found.session) };
        } catch (error) {
          // A busy store, whichever way it comes, rejects as itself: the surfaces answer it with 503.
          const busy = storeBusyBehind(error);
          if (busy !== null) throw busy;
          if (!isAPIError(error)) throw error;
          const summary = `session read threw ${refusalSummary(error)}`;
          const refused = refusalStatus(error);
          if (refused !== 401 && refused !== 429) throw new Error(summary);
          logError(summary);
          return refused === 401
            ? null
            : { rateLimited: { retryAfterSeconds: retryAfterOf(error) } };
        }
      },
    },

    async deleteExpiredRows() {
      await initialized;
      await deleteExpiredSessionsAndVerifications(await auth.$context, new Date());
      await oauth?.deleteExpiredRows();
      await sql`DELETE FROM auth_rate_limits WHERE expires_at < ${Date.now()}`.execute(options.db);
    },
  };
}
