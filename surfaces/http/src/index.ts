// SPDX-License-Identifier: AGPL-3.0-only
import {
  ActionError,
  actions as registry,
  authenticateRequest,
  errorStatus,
  logError,
  internalErrorBody,
  invokeApiAction,
  SessionRateLimitedError,
  StoreBusyError,
  toErrorBody,
  UNSUBSCRIBE_LINK_PATH,
  PROJECT_HEADER,
  WORKSPACE_HEADER,
  ORGANIZATION_HEADER,
  type Action,
  type ActionDeps,
  type ApiAction,
  type ApiCaller,
  type AuthenticationRefusal,
  type EndpointAction,
  type SessionVerifier,
} from "@customer-lite/core";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { mountApprovalPage } from "./approval-page";
import { buildOpenApiDocument, OPENAPI_PATH } from "./openapi";
import { storeBusyResponse } from "./store-busy";
import { unsubscribePage } from "./unsubscribe-page";

export { APPROVAL_PATH_PREFIX, APPROVAL_SECURITY_HEADERS } from "./approval-page";
export { renderApiReference, renderLlmsTxt } from "./docs";
export { buildOpenApiDocument, OPENAPI_PATH, openApiPath } from "./openapi";
export {
  createOperatorApp,
  OPERATOR_PATH_PREFIX,
  type OperatorDeps,
  type RetireWorkspaceBudgetObjects,
} from "./operator";
export {
  createTracker,
  trackerUnavailable,
  TRACKER_KEYS_PATH,
  type EngagementRecording,
  type Defer,
  type TrackerConfig,
} from "./tracker";

// The HTTP surface, generated from the action registry (ADR 0019). Routes,
// input validation, and error codes come from the action declarations.

function errorResponse(c: Context, error: ActionError) {
  return c.json(toErrorBody(error), errorStatus[error.code]);
}

/**
 * The challenge of a refused request (ADR 0051): `Bearer`, with
 * `error="invalid_token"` when a bearer token was presented and is not valid.
 * REST is not an OAuth protected resource, so it names no resource metadata.
 */
function challengeOf(refusal: AuthenticationRefusal): string {
  return refusal === "invalid_token"
    ? 'Bearer realm="customer-lite", error="invalid_token"'
    : 'Bearer realm="customer-lite"';
}

async function readJsonBody(c: Context): Promise<Record<string, unknown> | ActionError> {
  if (c.req.method === "GET") return {};
  const text = await c.req.text();
  if (text.trim() === "") return {};
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return new ActionError("validation_error", "the request body must be a JSON object");
    }
    return body as Record<string, unknown>;
  } catch {
    return new ActionError("validation_error", "the request body is not valid JSON");
  }
}

/**
 * Session authentication of `api` actions (ADR 0040, ADR 0041): the verifier of
 * the session cookie, and the origin a cookie-authenticated write must come from.
 */
export interface HttpSessionOptions {
  sessions: SessionVerifier;
  appOrigin: string;
}

const UNAUTHORIZED = "missing or invalid API key or session";

/**
 * The caller of a request, as `core/auth` selects its principal, or the
 * refusal to answer with; a 401 also sets its challenge header. A session's
 * write must also pass the CSRF rule of ADR 0040: an `Origin` equal to the app
 * origin, and a JSON body. A session read refused for now is `rate_limited`.
 */
async function authenticate(
  c: Context,
  deps: ActionDeps,
  session: HttpSessionOptions | undefined,
): Promise<ApiCaller | ActionError> {
  const authentication = await authenticateRequest(
    deps.controlStore,
    deps.clock,
    {
      authorization: c.req.header("authorization"),
      cookie: c.req.header("cookie"),
      workspace: c.req.header(WORKSPACE_HEADER),
      project: c.req.header(PROJECT_HEADER),
      organization: c.req.header(ORGANIZATION_HEADER),
    },
    // REST is not an OAuth protected resource: no grant verifier, so a grant token is invalid_token.
    { sessions: session?.sessions },
  ).catch((error: unknown) => {
    if (!(error instanceof SessionRateLimitedError)) throw error;
    return error;
  });
  if (authentication instanceof SessionRateLimitedError) {
    const wait = authentication.retryAfterSeconds;
    if (wait !== null && Number.isSafeInteger(wait) && wait > 0) {
      c.header("retry-after", String(wait));
    }
    return new ActionError(
      "rate_limited",
      "too many requests to read the session; try again later",
    );
  }
  if ("refusal" in authentication) {
    c.header("www-authenticate", challengeOf(authentication.refusal));
    return new ActionError("unauthorized", UNAUTHORIZED);
  }
  const { caller } = authentication;
  if (session !== undefined && caller.credential === "session" && c.req.method !== "GET") {
    if (c.req.header("origin") !== session.appOrigin) {
      return new ActionError(
        "forbidden",
        "CSRF: a signed-in write must come from the app's origin",
      );
    }
    if (!/^application\/json\s*(;|$)/i.test(c.req.header("content-type") ?? "")) {
      return new ActionError(
        "unsupported_media_type",
        "CSRF: a signed-in write must have a JSON body",
      );
    }
  }
  return caller;
}

function mountApiAction(
  app: Hono,
  action: ApiAction,
  deps: ActionDeps,
  session: HttpSessionOptions | undefined,
) {
  app.on(action.method, action.path, async (c) => {
    // API responses carry tenant data, and apiKeys.create a key's plaintext: never cached.
    c.header("cache-control", "no-store");
    const caller = await authenticate(c, deps, session);
    if (caller instanceof ActionError) return errorResponse(c, caller);

    const body = await readJsonBody(c);
    if (body instanceof ActionError) return errorResponse(c, body);
    const query = action.method === "GET" ? c.req.query() : {};
    try {
      const output = await invokeApiAction(action, caller, deps, {
        ...body,
        ...query,
        ...c.req.param(),
      });
      return c.json(output as object);
    } catch (error) {
      if (error instanceof ActionError) return errorResponse(c, error);
      throw error;
    }
  });
}

function mountEndpointAction(app: Hono, action: EndpointAction, deps: ActionDeps) {
  app.on(action.method, action.path, async (c) => {
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => (headers[key] = value));
    const result = await action.handler(
      { deps, params: c.req.param() },
      { headers, body: await c.req.text() },
    );
    return c.json(result.body as object, result.status as ContentfulStatusCode);
  });
}

// Composition roots create an app per request, but an action list (the registry
// in production) does not change, so its document is built on the first request
// for it and kept for the life of the isolate.
const openApiDocuments = new WeakMap<readonly Action[], ReturnType<typeof buildOpenApiDocument>>();

function openApiDocumentOf(actions: readonly Action[]) {
  let document = openApiDocuments.get(actions);
  if (document === undefined) {
    document = buildOpenApiDocument(actions);
    openApiDocuments.set(actions, document);
  }
  return document;
}

export interface HttpAppOptions {
  /** The actions to serve. Defaults to the registry. */
  actions?: readonly Action[];
  /** Session authentication; without it, `api` actions accept only project keys. */
  session?: HttpSessionOptions;
}

/**
 * The REST API and the HTTP-only endpoints. Without `session`, `api` actions
 * accept only project keys, and session-only actions answer `unauthorized`.
 */
export function createHttpApp(
  deps: ActionDeps,
  { actions = registry, session }: HttpAppOptions = {},
): Hono {
  const app = new Hono();
  // First, so its headers middleware wraps the view and decision endpoints too.
  mountApprovalPage(app);
  app.get(OPENAPI_PATH, (c) => c.json(openApiDocumentOf(actions)));
  app.get(UNSUBSCRIBE_LINK_PATH, unsubscribePage);
  for (const action of actions) {
    if (action.kind === "api") mountApiAction(app, action, deps, session);
    else mountEndpointAction(app, action, deps);
  }
  app.notFound((c) => errorResponse(c, new ActionError("not_found", "no such route")));
  app.onError((error, c) => {
    if (error instanceof StoreBusyError) return storeBusyResponse(c, error);
    // Never echo internal errors, which could carry data or secrets.
    logError("unhandled error", error);
    return c.json(internalErrorBody, 500);
  });
  return app;
}
