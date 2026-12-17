// SPDX-License-Identifier: AGPL-3.0-only
import { expect, vi } from "vitest";
import { call, cookieHeader, GOOGLE_CLIENT_ID, type Harness } from "./harness";

// Google sign-in through the mount, with Google's token endpoint stubbed.

export const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Stubs Google's token endpoint. Better Auth takes the ID token from it over
 * TLS and only decodes it, so it needs no signature here.
 */
export function stubGoogle(claims: { sub: string; email: string; email_verified: boolean }) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://oauth2.googleapis.com/token")) return realFetch(input, init);
    const now = Math.floor(Date.now() / 1000);
    const idToken = [
      b64url({ alg: "RS256", kid: "k" }),
      b64url({
        iss: "https://accounts.google.com",
        aud: GOOGLE_CLIENT_ID,
        iat: now,
        exp: now + 3600,
        ...claims,
      }),
      "signature",
    ].join(".");
    return Response.json({
      access_token: "ya29.placeholder-access-token",
      refresh_token: "placeholder-refresh-token",
      expires_in: 3599,
      scope: "openid email profile",
      token_type: "Bearer",
      id_token: idToken,
    });
  });
}

/** What the dashboard sends to start Google sign-in, beside the provider. */
export interface GoogleStart {
  callbackURL: string;
  errorCallbackURL?: string;
  /** The Terms version the sign-in screen's box was ticked for (ADR 0071). */
  acceptedTermsVersion?: string;
}

export async function startGoogle(h: Harness, start: GoogleStart = { callbackURL: "/" }) {
  const response = await call(h, "/api/auth/sign-in/social", {
    body: { provider: "google", ...start },
  });
  expect(response.status).toBe(200);
  const { url } = (await response.json()) as { url: string };
  return { url: new URL(url), cookie: cookieHeader(response) };
}

/** Starts Google, lets Google answer with `claims`, and follows the callback, from `ip` when given. */
export async function signInWithGoogle(
  h: Harness,
  claims: { sub: string; email: string; email_verified: boolean },
  start?: GoogleStart,
  ip?: string,
) {
  const { url, cookie } = await startGoogle(h, start);
  const stub = stubGoogle(claims);
  const callback = await call(
    h,
    `/api/auth/callback/google?code=placeholder-code&state=${url.searchParams.get("state")}`,
    { cookie, ip },
  );
  stub.mockRestore();
  return callback;
}
