// SPDX-License-Identifier: AGPL-3.0-only
import type { TermsOfService } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signInWithGoogle, startGoogle } from "./google";
import { call, freshEmail, harness, listOf, requestCode, signInWithCode } from "./harness";
import type { SignInOptions } from "../src/index";
import { controlPlane } from "./control-plane";

// The hooks the composition root counts the sign-up funnel's sign-in steps through (ADR 0080):
// `onSignInStarted` for a code request or a Google start that sign-in answered with success, and
// `onSignUp` once a sign-up's first session is written. A hook that throws changes no answer.

afterEach(() => vi.restoreAllMocks());

const SEND = "/api/auth/email-otp/send-verification-otp";

/** A harness whose hooks record what they report, in order. */
function reporting(overrides: Partial<SignInOptions> = {}) {
  const reported: string[] = [];
  const h = harness({
    onSignInStarted: () => void reported.push("started"),
    onSignUp: () => void reported.push("signed_up"),
    ...overrides,
  });
  return { h, reported };
}

describe("the sign-in hooks", () => {
  it("report a code request it answers, and the sign-up at its session", async () => {
    const { h, reported } = reporting();
    expect((await signInWithCode(h, freshEmail())).status).toBe(200);
    expect(reported).toEqual(["started", "signed_up"]);
  });

  it("report no sign-up for a user who signs in again", async () => {
    const { h, reported } = reporting();
    const email = freshEmail();
    await signInWithCode(h, email);
    reported.length = 0;
    expect((await signInWithCode(h, email)).status).toBe(200);
    expect(reported).toEqual(["started"]);
  });

  it("report a code request for an address that may not sign in, as it gets the same answer", async () => {
    const { h, reported } = reporting({ allowlist: listOf(freshEmail()) });
    expect((await call(h, SEND, { body: { email: freshEmail(), type: "sign-in" } })).status).toBe(
      200,
    );
    expect(reported).toEqual(["started"]);
  });

  it("report no code request it refuses or limits", async () => {
    const { h, reported } = reporting();
    const refused = await call(h, SEND, {
      body: { email: freshEmail(), type: "email-verification" },
    });
    expect(refused.status).toBe(400);
    const email = freshEmail();
    const statuses = [];
    for (let i = 0; i < 6; i++)
      statuses.push((await call(h, SEND, { body: { email, type: "sign-in" } })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(reported).toEqual(["started", "started", "started", "started", "started"]);
  });

  it("report a Google start, and a Google sign-up", async () => {
    const { h, reported } = reporting();
    await startGoogle(h);
    expect(reported).toEqual(["started"]);
    reported.length = 0;
    const callback = await signInWithGoogle(h, {
      sub: `g-funnel-${Date.now()}`,
      email: freshEmail(),
      email_verified: true,
    });
    expect(callback.status).toBe(302);
    expect(reported).toEqual(["started", "signed_up"]);
  });

  // ADR 0080: why a sign-up is reported at its session, not at its user's creation.
  it("report no sign-up that a failed acceptance of the Terms undid", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const terms: TermsOfService = {
      required: true,
      version: "2026-12-01",
      termsUrl: "https://site.example.test/terms",
      privacyUrl: "https://site.example.test/privacy",
      acceptances: { record: () => Promise.reject(new Error("store down")) },
    };
    const { h, reported } = reporting({ terms });
    const response = await signInWithCode(h, freshEmail(), undefined, {
      acceptedTermsVersion: "2026-12-01",
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(reported).toEqual(["started"]);
    // The same sign-up with a store that records it is reported.
    const { h: recording, reported: again } = reporting({
      terms: { ...terms, acceptances: controlPlane().termsAcceptances() },
    });
    await signInWithCode(recording, freshEmail(), undefined, {
      acceptedTermsVersion: "2026-12-01",
    });
    expect(again).toEqual(["started", "signed_up"]);
  });

  it("sign up and in all the same when a hook throws, logging the hook", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = harness({
      onSignInStarted: () => {
        throw new Error("down");
      },
      onSignUp: () => {
        throw new Error("down");
      },
    });
    const email = freshEmail();
    await requestCode(h, email);
    const response = await signInWithCode(h, email);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().some((c) => c.startsWith("__Host-cl_session="))).toBe(
      true,
    );
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("onSignInStarted");
    expect(logged).toContain("onSignUp");
    expect(logged).not.toContain(email);
  });
});
