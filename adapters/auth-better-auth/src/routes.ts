// SPDX-License-Identifier: AGPL-3.0-only
/** Where the auth routes are mounted (ADR 0040). */
export const AUTH_BASE_PATH = "/api/auth";

/**
 * The only routes the mount forwards to Better Auth (ADR 0040). Every other
 * path under `/api/auth/` answers 404, whatever Better Auth itself would serve.
 * The fallback adapter keeps exactly these, and `surfaces/api-client` pins them.
 */
/** The code request and the code sign-in, which the per-address limits also key on. */
export const SEND_CODE_PATH = "/email-otp/send-verification-otp";
export const CODE_SIGN_IN_PATH = "/sign-in/email-otp";
/** Google sign-in's start, which sends the browser to Google. */
export const GOOGLE_SIGN_IN_PATH = "/sign-in/social";
/**
 * Better Auth's router pattern for the provider callback, as a hook's `ctx.path` names it: only
 * Google's, `/callback/google` below, is forwarded, so a session it creates was signed in with
 * Google. Forwarding another provider's callback must tell the providers apart there first.
 */
export const PROVIDER_CALLBACK_PATTERN = "/callback/:id";
/** The session read. */
export const GET_SESSION_PATH = "/get-session";
/** The first user's sign-in on a self-hosted installation. */
export const BOOTSTRAP_PATH = "/bootstrap";

export const AUTH_ROUTES = [
  { method: "POST", path: SEND_CODE_PATH },
  { method: "POST", path: CODE_SIGN_IN_PATH },
  { method: "POST", path: GOOGLE_SIGN_IN_PATH },
  { method: "GET", path: "/callback/google" },
  { method: "GET", path: GET_SESSION_PATH },
  { method: "POST", path: "/sign-out" },
  { method: "POST", path: BOOTSTRAP_PATH },
] as const;

export type AuthRoute = (typeof AUTH_ROUTES)[number];

/** The listed route a request asks for, or null. */
export function authRouteOf(method: string, pathname: string): AuthRoute | null {
  if (!pathname.startsWith(`${AUTH_BASE_PATH}/`)) return null;
  const path = pathname.slice(AUTH_BASE_PATH.length);
  return AUTH_ROUTES.find((r) => r.method === method && r.path === path) ?? null;
}
