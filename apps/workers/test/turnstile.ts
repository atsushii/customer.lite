// SPDX-License-Identifier: AGPL-3.0-only
// Turnstile in the Worker's tests (ADR 0040): placeholder keys, and a Siteverify stub that passes
// only `PASSING_TURNSTILE_TOKEN`.

/** Open sign-up on the managed service needs Turnstile's keys beside `SIGN_IN_OPEN`. */
export const openSignUpTestEnv = {
  SIGN_IN_OPEN: "true",
  TURNSTILE_SITE_KEY: "placeholder-site-key",
  TURNSTILE_SECRET_KEY: "placeholder-secret-key",
};

export const PASSING_TURNSTILE_TOKEN = "placeholder-turnstile-token";

/** Siteverify, stubbed: success only for `PASSING_TURNSTILE_TOKEN`. */
export const passingTurnstileFetch: typeof fetch = async (_input, init) => {
  const { response } = JSON.parse(String(init?.body)) as { response?: unknown };
  return response === PASSING_TURNSTILE_TOKEN
    ? Response.json({ success: true })
    : Response.json({ success: false, "error-codes": ["invalid-input-response"] });
};
