// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { call, freshEmail, harness, listOf } from "./harness";

// No open redirect through sign-in: Better Auth checks every URL a request asks to be sent back
// to against the app's origin. Runs on every project, workerd and Node (PGlite and Postgres),
// with NODE_ENV=test, which would turn the check off without better-auth.ts's `disableOriginCheck`.

/** URLs off the app's origin, https://app.test, as a browser would resolve them. */
const OFF_SITE = [
  "https://evil.example/",
  "http://evil.example/",
  "//evil.example",
  "/\\evil.example",
  "\\\\evil.example",
  "/%5Cevil.example",
  "/%2F/evil.example",
  "/\t/evil.example",
  "https://app.test.evil.example/",
  "https://app.test@evil.example/",
  "https://evil.example\\@app.test/",
  " //evil.example",
  "javascript:alert(1)",
];

/** The body fields Better Auth sends the browser to, with the code of its refusal of each. */
const CALLBACK_FIELDS = [
  ["callbackURL", "INVALID_CALLBACK_URL"],
  ["errorCallbackURL", "INVALID_ERROR_CALLBACK_URL"],
  ["newUserCallbackURL", "INVALID_NEW_USER_CALLBACK_URL"],
  ["redirectTo", "INVALID_REDIRECT_URL"],
] as const;

const BOOTSTRAP_TOKEN = "cl_boot_placeholder_token_0123456789abcdefghij";

/** A 403 that is the callback-URL check's own, not another refusal's (allowlist, CSRF). */
async function expectRefused(response: Response, code: string) {
  expect(response.status).toBe(403);
  expect(response.headers.get("location")).toBeNull();
  expect(((await response.json()) as { code?: string }).code).toBe(code);
}

describe("callback URLs off the app's origin", () => {
  describe.each(CALLBACK_FIELDS)("Google sign-in's %s", (field, code) => {
    it.each(OFF_SITE)("refuses %j", async (url) => {
      const response = await call(harness(), "/api/auth/sign-in/social", {
        body: { provider: "google", callbackURL: "/", [field]: url },
      });
      await expectRefused(response, code);
    });
  });

  // Better Auth also reads `callbackURL` from the query when the body has none.
  it.each(OFF_SITE)("refuses %j as the query's callbackURL", async (url) => {
    const response = await call(
      harness(),
      `/api/auth/sign-in/social?callbackURL=${encodeURIComponent(url)}`,
      { body: { provider: "google" } },
    );
    await expectRefused(response, "INVALID_CALLBACK_URL");
  });

  it("accepts the app's own pages, relative or absolute", async () => {
    for (const callbackURL of ["/", "/sign-in?next=x", "https://app.test/workflows"]) {
      const response = await call(harness(), "/api/auth/sign-in/social", {
        body: {
          provider: "google",
          callbackURL,
          errorCallbackURL: callbackURL,
          newUserCallbackURL: callbackURL,
        },
      });
      expect(response.status).toBe(200);
    }
  });

  // Better Auth reads `callbackURL` on every POST route, so none forwarded can carry one off-site.
  it.each([
    ["/api/auth/email-otp/send-verification-otp", { email: freshEmail(), type: "sign-in" }],
    ["/api/auth/sign-in/email-otp", { email: freshEmail(), otp: "000000" }],
    ["/api/auth/sign-out", {}],
    ["/api/auth/bootstrap", { token: BOOTSTRAP_TOKEN, email: "first@example.com" }],
  ] as const)("refuses a callbackURL off the app's origin on %s", async (path, body) => {
    const h = harness({ allowlist: listOf("first@example.com"), bootstrapToken: BOOTSTRAP_TOKEN });
    for (const callbackURL of ["https://evil.example/", "//evil.example"]) {
      const response = await call(h, path, { body: { ...body, callbackURL } });
      await expectRefused(response, "INVALID_CALLBACK_URL");
    }
  });
});
