// SPDX-License-Identifier: AGPL-3.0-only
import { createAuthClient } from "@customer-lite/api-client";
import { createFakeSignInClient } from "./fake-sign-in-client";
import { googleSignInOfPage } from "./google-sign-in";
import type { SignInClient } from "./sign-in-client";
import { turnstileSiteKeyOfPage } from "./turnstile";

// The one place that chooses how the dashboard signs in. `vite` development uses
// the fake, which needs no server; a production build, served by the `api` Worker
// on the same origin, uses the auth module of surfaces/api-client (ADR 0040).

export function createSignInClient(): SignInClient {
  return import.meta.env.DEV ? createFakeSignInClient() : createAuthClient();
}

/**
 * The site key of the sign-in page's Turnstile widget (ADR 0040): none in `vite` development, whose
 * fake client asks for no token; in a production build, the one the page names.
 */
export function createTurnstileSiteKey(): string | null {
  return import.meta.env.DEV ? null : turnstileSiteKeyOfPage();
}

/**
 * Whether the sign-in page offers Google (ADR 0040): in `vite` development, whose fake client
 * signs in with Google too, it does; in a production build, where the page says so.
 */
export function createGoogleSignIn(): boolean {
  return import.meta.env.DEV ? true : googleSignInOfPage();
}
