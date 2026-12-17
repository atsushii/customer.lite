// SPDX-License-Identifier: AGPL-3.0-only
// What the dashboard needs from sign-in: the part of the contract of the auth
// module of surfaces/api-client for the `/api/auth/*` routes (ADR 0040) that the
// dashboard uses, with its method shapes and error codes. Its `createAuthClient()`
// satisfies `SignInClient` as it is (index.ts); test/sign-in.test.tsx checks the
// types at compile time.

export interface SignInUser {
  id: string;
  email: string;
}

export interface Session {
  user: SignInUser;
}

/**
 * Why a sign-in step was refused:
 * - `invalid_code`, `code_expired`, `too_many_attempts` (the code has no attempts left):
 *   refusals of `verifyCode`;
 * - `terms_not_accepted`: `verifyCode` would create a user, and the version it carries is not
 *   the current Terms' (ADR 0071);
 * - `human_check_failed`: `requestCode` came without a Turnstile token the server accepts
 *   (ADR 0040), or the page could not get one;
 * - `disposable_email`: `requestCode` was for an address at a disposable domain, which does not
 *   sign up while anyone may;
 * - `rate_limited`: too many requests from this browser, this network, or for this address;
 * - `temporarily_unavailable`: the server was busy (ADR 0079) and did nothing: try again soon;
 * - `unexpected`: anything else.
 * A network failure is not a `SignInError`: it is the `TypeError` `fetch` throws.
 */
export type SignInErrorCode =
  | "invalid_code"
  | "code_expired"
  | "too_many_attempts"
  | "terms_not_accepted"
  | "human_check_failed"
  | "disposable_email"
  | "rate_limited"
  | "temporarily_unavailable"
  | "unexpected";

/** The fake client's refusals; the auth module's `AuthError` carries the same `code`s. */
export class SignInError extends Error {
  readonly code: SignInErrorCode;

  constructor(code: SignInErrorCode) {
    super(code);
    this.name = "SignInError";
    this.code = code;
  }
}

/**
 * A refusal of the session read: the server's `status`, the `code` read from its answer,
 * and on a `429` or a `temporarily_unavailable` the whole seconds its `Retry-After` gave,
 * or null. The auth module's `AuthError` has these fields (test/sign-in.test.tsx checks it
 * at compile time).
 */
export interface SignInRefusal {
  readonly status: number;
  readonly code: SignInErrorCode;
  readonly retryAfter: number | null;
}

export interface SignInClient {
  /**
   * Mails a one-time code. Succeeds whatever happens to the address, so it reveals nothing about
   * it. `turnstileToken` is the Turnstile widget's token, which the installation asks for where it
   * configures Turnstile (ADR 0040).
   */
  requestCode(email: string, turnstileToken?: string): Promise<void>;
  /**
   * Signs in with the mailed code; the response sets the session cookie. `acceptedTermsVersion`
   * is the version of the Terms the sign-in page's box was ticked for (ADR 0071), which a
   * sign-up needs where the installation asks for Terms.
   */
  verifyCode(email: string, code: string, acceptedTermsVersion?: string): Promise<SignInUser>;
  /**
   * Starts Google sign-in and returns the URL to send the browser to. Google returns the
   * browser to `callbackURL`; a refused sign-in returns it to `errorCallbackURL` with
   * `?error=<code>` added. `acceptedTermsVersion` is as for `verifyCode`, carried through
   * Google's round trip.
   */
  startGoogle(start: {
    callbackURL: string;
    errorCallbackURL: string;
    acceptedTermsVersion?: string;
  }): Promise<string>;
  /**
   * The signed-in session, or null. Reading it also extends the session (ADR 0040).
   * A read the server refused rejects with a `SignInRefusal`; a read with no answer
   * rejects as `fetch` does.
   */
  getSession(): Promise<Session | null>;
  signOut(): Promise<void>;
}
