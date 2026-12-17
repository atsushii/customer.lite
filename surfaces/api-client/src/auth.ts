// SPDX-License-Identifier: AGPL-3.0-only
import type { ClientOptions } from "./request";

// Sign-in and sessions over the `/api/auth/*` routes (ADR 0040). They are not
// registry actions and not in OpenAPI, so this module is written by hand and
// pins their contract: the fallback auth adapter keeps the same routes, bodies,
// and answers. It names no auth library type; the mount strips every `token`
// key from what it forwards, and this module returns only the fields below.

/**
 * `baseUrl` and `fetch` as for the API client; the auth routes take no extra headers.
 * `baseUrl` must be the page's own origin (or empty): the session cookie is a `__Host-`
 * cookie and every call is `credentials: "same-origin"`, so a cross-origin call has no session.
 */
export type AuthClientOptions = Pick<ClientOptions, "baseUrl" | "fetch">;

export interface AuthUser {
  id: string;
  email: string;
  emailVerified: boolean;
  /** Empty when the user gave none. */
  name: string;
  image: string | null;
}

export interface AuthSession {
  user: AuthUser;
  /** ISO 8601 time the session ends unless a session read extends it. */
  expiresAt: string;
}

/**
 * What went wrong, in this module's terms rather than the auth library's:
 * - `invalid_code`, `code_expired`, `too_many_attempts`: `verifyCode`'s refusals. After
 *   `code_expired` or `too_many_attempts` (the code has no attempts left) the code is spent:
 *   offer to request a new one;
 * - `terms_not_accepted`: `verifyCode` would create a user, and the Terms version it carries is
 *   not the installation's current one (ADR 0071). The code is spent: read the Terms again;
 * - `human_check_failed`: `requestCode` came without a Turnstile token the server accepts
 *   (ADR 0040): get a fresh one from the widget and try again;
 * - `disposable_email`: `requestCode` was for an address at a disposable domain, which does not
 *   sign up while anyone may;
 * - `rate_limited`: any `429`, per IP or per address;
 * - `temporarily_unavailable`: a `503` whose store stayed busy (ADR 0079), with nothing written:
 *   try again after `retryAfter`;
 * - `unexpected`: anything else, such as the mount's cross-origin `403`, a proxy's page, or the
 *   `503` of a code request while Turnstile's Siteverify cannot be reached, which reads as
 *   sign-in being unavailable.
 */
export type AuthErrorCode =
  | "invalid_code"
  | "code_expired"
  | "too_many_attempts"
  | "terms_not_accepted"
  | "human_check_failed"
  | "disposable_email"
  | "rate_limited"
  | "temporarily_unavailable"
  | "unexpected";

/**
 * A response that is not 2xx, or a 2xx one without the expected body. `status` and
 * `message` are the server's; `code` is read from its answer. `retryAfter` is the
 * whole seconds, at least one, that the `Retry-After` of a `429` or of a
 * `temporarily_unavailable` gives, or null.
 *
 * A network failure is not one: it surfaces as the `TypeError` `fetch` throws.
 */
export class AuthError extends Error {
  readonly status: number;
  readonly code: AuthErrorCode;
  readonly retryAfter: number | null;

  constructor(
    status: number,
    code: AuthErrorCode,
    message: string,
    retryAfter: number | null = null,
  ) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface AuthClient {
  /**
   * Mails a sign-in code. Succeeds whatever happens to the address, so it reveals nothing
   * about it; any 2xx answer counts, whatever its body. `turnstileToken` is a token of Cloudflare
   * Turnstile's widget, single use, which an installation that configures Turnstile requires
   * (ADR 0040).
   */
  requestCode(email: string, turnstileToken?: string): Promise<void>;
  /**
   * Signs in with the mailed code; the response sets the session cookie. After a
   * `code_expired` or `too_many_attempts` AuthError, request a new code with `requestCode`.
   * `acceptedTermsVersion` is the version of the Terms of Service the user ticked a box to agree
   * to (ADR 0071): where the installation asks for Terms, a sign-in that creates a user needs
   * their current version, and any sign-in that carries it records the acceptance.
   */
  verifyCode(email: string, code: string, acceptedTermsVersion?: string): Promise<AuthUser>;
  /**
   * Starts Google sign-in and returns the URL to send the browser to (`location.assign(url)`).
   * Google returns the browser to `callbackURL`. A refused sign-in returns it with
   * `?error=<code>` to `errorCallbackURL`, or to `{APP_ORIGIN}/sign-in` when none is given
   * or the failure leaves no redirect; the sign-in page reads its `error` query parameter.
   * `acceptedTermsVersion` is as for `verifyCode`: the server keeps it for the callback, which
   * creates the user, and a refusal for it returns the browser with `?error=`.
   */
  startGoogle(start: {
    callbackURL: string;
    errorCallbackURL?: string;
    acceptedTermsVersion?: string;
  }): Promise<string>;
  /**
   * Reads the session, or null when signed out, which includes a `401`: the server
   * refused the session. This read is what extends the session
   * and its cookie (7 days, rolling); `api` actions do not. Call it on load, on window
   * focus, and at least hourly while the dashboard is open.
   */
  getSession(): Promise<AuthSession | null>;
  /** Signs out; any 2xx answer counts, whatever its body. */
  signOut(): Promise<void>;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null;
}

/** The codes the auth routes answer with (`{ code, message }`) that the dashboard acts on. */
const routeCodes: ReadonlyMap<string, AuthErrorCode> = new Map([
  ["INVALID_OTP", "invalid_code"],
  ["OTP_EXPIRED", "code_expired"],
  ["TOO_MANY_ATTEMPTS", "too_many_attempts"],
  ["TERMS_NOT_ACCEPTED", "terms_not_accepted"],
  ["HUMAN_CHECK_FAILED", "human_check_failed"],
  ["DISPOSABLE_EMAIL", "disposable_email"],
]);

/** Whole seconds, at least one; the date form of `Retry-After` is not used by the auth routes. */
function retryAfterOf(headers: Headers): number | null {
  const value = headers.get("retry-after");
  return value !== null && /^[1-9]\d*$/.test(value) ? Number(value) : null;
}

/** Reads the routes' answer (`{ code?, message }`) or the mount's envelope (`{ error: { code, message } }`). */
function readError(status: number, body: unknown, headers: Headers): AuthError {
  const error = isObject(body) && isObject(body.error) ? body.error : body;
  const named =
    isObject(error) && typeof error.code === "string" ? routeCodes.get(error.code) : undefined;
  // A busy store answers with the mount's envelope, as REST does (ADR 0079).
  const busy = status === 503 && isObject(error) && error.code === "temporarily_unavailable";
  const code =
    status === 429 ? "rate_limited" : busy ? "temporarily_unavailable" : (named ?? "unexpected");
  const message =
    isObject(error) && typeof error.message === "string"
      ? error.message
      : `unexpected ${status} response`;
  const retryAfter = status === 429 || busy ? retryAfterOf(headers) : null;
  return new AuthError(status, code, message, retryAfter);
}

function unexpected(status: number): AuthError {
  return new AuthError(status, "unexpected", `unexpected ${status} response`);
}

/** Only an absolute `http:` or `https:` URL is safe to hand to `location.assign`. */
function isWebUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function readUser(status: number, value: unknown): AuthUser {
  if (!isObject(value) || typeof value.id !== "string" || typeof value.email !== "string") {
    throw unexpected(status);
  }
  return {
    id: value.id,
    email: value.email,
    emailVerified: value.emailVerified === true,
    name: typeof value.name === "string" ? value.name : "",
    image: typeof value.image === "string" ? value.image : null,
  };
}

export function createAuthClient(options: AuthClientOptions = {}): AuthClient {
  /**
   * Resolves with the status and parsed body of a 2xx response (undefined when it is not
   * JSON); throws `AuthError` otherwise. Each call checks the body it needs.
   */
  async function send(method: "GET" | "POST", path: string, body?: Json) {
    // Not typed as RequestInit: the Workers runtime types leave out `credentials`, which the runtime accepts.
    const headers: Record<string, string> =
      body === undefined ? {} : { "content-type": "application/json" };
    const init = {
      method,
      credentials: "same-origin" as const,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };
    const response = await (options.fetch ?? fetch)(`${options.baseUrl ?? ""}${path}`, init);
    const parsed: unknown = await response.json().catch(() => undefined);
    if (!response.ok) throw readError(response.status, parsed, response.headers);
    return { status: response.status, body: parsed };
  }

  return {
    async requestCode(email, turnstileToken) {
      await send("POST", "/api/auth/email-otp/send-verification-otp", {
        email,
        type: "sign-in",
        ...(turnstileToken === undefined ? {} : { turnstileToken }),
      });
    },

    async verifyCode(email, code, acceptedTermsVersion) {
      const { status, body } = await send("POST", "/api/auth/sign-in/email-otp", {
        email,
        otp: code,
        ...(acceptedTermsVersion === undefined ? {} : { acceptedTermsVersion }),
      });
      return readUser(status, isObject(body) ? body.user : undefined);
    },

    async startGoogle({ callbackURL, errorCallbackURL, acceptedTermsVersion }) {
      const { status, body } = await send("POST", "/api/auth/sign-in/social", {
        provider: "google",
        callbackURL,
        ...(errorCallbackURL === undefined ? {} : { errorCallbackURL }),
        ...(acceptedTermsVersion === undefined ? {} : { acceptedTermsVersion }),
      });
      if (!isObject(body) || typeof body.url !== "string" || !isWebUrl(body.url)) {
        throw unexpected(status);
      }
      return body.url;
    },

    async getSession() {
      const answer = await send("GET", "/api/auth/get-session").catch((error: unknown) => {
        if (error instanceof AuthError && error.status === 401) return null;
        throw error;
      });
      if (answer === null) return null;
      const { status, body } = answer;
      if (body === null) return null;
      if (!isObject(body) || !isObject(body.session)) throw unexpected(status);
      const { expiresAt } = body.session;
      if (typeof expiresAt !== "string") throw unexpected(status);
      return { user: readUser(status, body.user), expiresAt };
    },

    async signOut() {
      await send("POST", "/api/auth/sign-out", {});
    },
  };
}
