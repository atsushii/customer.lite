// SPDX-License-Identifier: AGPL-3.0-only
import type { components } from "./generated/openapi";

// The transport of the API actions: same-origin by default, so the browser
// sends the session cookie. It reads errors as the API's envelope only; the
// `/api/auth/*` calls, which are not in the OpenAPI document and answer with
// the auth library's own errors, have their own transport in `auth.ts`.

export type ErrorBody = components["schemas"]["Error"];
export type ErrorCode = ErrorBody["error"]["code"];

/**
 * A response that is not 2xx, with the API's error envelope (`{ error: { code, message, … } }`)
 * as `body`. A network failure is not one: it surfaces as the `TypeError` `fetch` throws.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly body: ErrorBody;

  constructor(status: number, body: ErrorBody) {
    super(body.error.message);
    this.name = "ApiError";
    this.status = status;
    this.code = body.error.code;
    this.body = body;
  }
}

export interface ClientOptions {
  /** Prefix of every path; empty (the default) means the page's own origin. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /**
   * Extra headers for every request, read per request: for example the
   * `Customer-Lite-Project` header that selects the project of a cookie session.
   */
  headers?: () => Record<string, string>;
}

export interface ApiRequest {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
}

function isErrorBody(value: unknown): value is ErrorBody {
  const error = (value as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return typeof error?.code === "string" && typeof error.message === "string";
}

/** Sends a JSON request; resolves with the parsed body of a 2xx response and throws `ApiError` otherwise. */
export async function sendRequest(options: ClientOptions, request: ApiRequest): Promise<unknown> {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(request.query ?? {})) {
    if (value === undefined || value === null) continue;
    // The same rule as the registry's for GET inputs (core/test/actions.test.ts).
    if (typeof value !== "string" && typeof value !== "number") {
      throw new TypeError(`query field ${name} must be a string or a number`);
    }
    query.set(name, String(value));
  }
  const search = query.toString();
  const hasBody = request.method !== "GET";
  if (!hasBody && Object.keys(request.body ?? {}).length > 0) {
    throw new TypeError(`a GET request has no body: ${Object.keys(request.body!).join(", ")}`);
  }
  const headers: Record<string, string> = { ...options.headers?.() };
  if (hasBody && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  // Not typed as RequestInit: the Workers runtime types leave out `credentials`, which the runtime accepts.
  const init = {
    method: request.method,
    credentials: "same-origin" as const,
    headers,
    ...(hasBody ? { body: JSON.stringify(request.body ?? {}) } : {}),
  };

  const response = await (options.fetch ?? fetch)(
    `${options.baseUrl ?? ""}${request.path}${search === "" ? "" : `?${search}`}`,
    init,
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok && body !== undefined) return body;
  // Anything else, such as a proxy's error page, is an unexpected failure.
  throw new ApiError(
    response.status,
    isErrorBody(body)
      ? body
      : { error: { code: "internal_error", message: `unexpected ${response.status} response` } },
  );
}
