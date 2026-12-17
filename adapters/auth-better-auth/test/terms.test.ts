// SPDX-License-Identifier: AGPL-3.0-only
import type { TermsOfService } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signInWithGoogle, startGoogle, stubGoogle } from "./google";
import {
  call,
  db,
  freshEmail,
  harness,
  ORIGIN,
  sessionCookieOf,
  signInWithCode,
  userIdOf,
} from "./harness";
import { controlPlane } from "./control-plane";

// The Terms of Service at sign-up (ADR 0071): where the installation asks for them, a sign-in
// creates a user only when it carries the version of the Terms the sign-in screen's box was ticked
// for, the current one; the sign-in records that acceptance with its time and method. A user who
// already exists signs in whatever it carries, and is recorded when it carries the current version.

afterEach(() => vi.restoreAllMocks());

const VERSION = "2026-12-01";

const TERMS: TermsOfService = {
  required: true,
  version: VERSION,
  termsUrl: "https://site.example.test/terms",
  privacyUrl: "https://site.example.test/privacy",
  acceptances: controlPlane().termsAcceptances(),
};

const withTerms = () => harness({ terms: TERMS });

const acceptancesOf = async (userId: string) =>
  (
    await db()
      .prepare(
        "SELECT version, accepted_at, sign_in_method FROM terms_acceptances WHERE user_id = ? ORDER BY version",
      )
      .bind(userId)
      .all<{ version: string; accepted_at: number; sign_in_method: string }>()
  ).results;

const userExists = async (email: string) =>
  (await db().prepare("SELECT id FROM users WHERE email = ?").bind(email).first()) !== null;

const googleClaims = (email: string) => ({ sub: `g-${email}`, email, email_verified: true });

describe("signing up with an email code, where the Terms are asked for", () => {
  it("creates the user and records the version the box was ticked for", async () => {
    const email = freshEmail("terms");
    const before = Date.now();
    const response = await signInWithCode(withTerms(), email, undefined, {
      acceptedTermsVersion: VERSION,
    });
    expect(response.status).toBe(200);
    expect(await acceptancesOf(await userIdOf(email))).toEqual([
      { version: VERSION, accepted_at: expect.any(Number), sign_in_method: "email_code" },
    ]);
    const [row] = await acceptancesOf(await userIdOf(email));
    expect(row!.accepted_at).toBeGreaterThanOrEqual(before);
  });

  it.each([
    ["carries no version", {}],
    ["carries another version", { acceptedTermsVersion: "2026-01-01" }],
    ["carries a version that is not a date", { acceptedTermsVersion: true }],
  ])("creates no user and no session when it %s", async (_, extra) => {
    const email = freshEmail("noterms");
    const response = await signInWithCode(withTerms(), email, undefined, extra);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "TERMS_NOT_ACCEPTED" });
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(await userExists(email)).toBe(false);
  });
});

describe("a sign-in whose acceptance cannot be recorded, where the Terms are asked for", () => {
  /** Terms whose acceptances cannot be written, and the sign-in step that must not have run. */
  const failingRecord = () => {
    const onSignIn = vi.fn(async () => {});
    const terms: TermsOfService = {
      ...TERMS,
      acceptances: { record: () => Promise.reject(new Error("store down")) },
    };
    return { h: harness({ terms, onSignIn }), onSignIn };
  };

  it("leaves no user behind from a sign-up, so the next one can create it", async () => {
    const email = freshEmail("unrecorded");
    const { h, onSignIn } = failingRecord();
    const response = await signInWithCode(h, email, undefined, { acceptedTermsVersion: VERSION });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(onSignIn).not.toHaveBeenCalled();
    expect(await userExists(email)).toBe(false);

    const again = await signInWithCode(withTerms(), email, undefined, {
      acceptedTermsVersion: VERSION,
    });
    expect(again.status).toBe(200);
    expect(await acceptancesOf(await userIdOf(email))).toHaveLength(1);
  });

  it("leaves no user or Google account behind from a Google sign-up", async () => {
    const email = freshEmail("gunrecorded");
    const { h } = failingRecord();
    const response = await signInWithGoogle(h, googleClaims(email), {
      callbackURL: "/",
      acceptedTermsVersion: VERSION,
    });
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(await userExists(email)).toBe(false);
    const accounts = await db()
      .prepare("SELECT COUNT(*) AS n FROM accounts WHERE account_id = ?")
      .bind(`g-${email}`)
      .first<{ n: number }>();
    expect(accounts!.n).toBe(0);
  });

  it("keeps a user who existed before, refusing only this sign-in", async () => {
    const email = freshEmail("unrecordedexisting");
    await signInWithCode(withTerms(), email, undefined, { acceptedTermsVersion: VERSION });
    const { h } = failingRecord();
    const response = await signInWithCode(h, email, undefined, { acceptedTermsVersion: VERSION });
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(await userExists(email)).toBe(true);
  });
});

describe("signing in again, where the Terms are asked for", () => {
  it("lets in a user who exists without asking, and records nothing it does not carry", async () => {
    const email = freshEmail("existing");
    // Created before the installation asked for Terms: no acceptance on record.
    await signInWithCode(harness(), email);
    const response = await signInWithCode(withTerms(), email);
    expect(response.status).toBe(200);
    expect(sessionCookieOf(response)).toBeDefined();
    expect(await acceptancesOf(await userIdOf(email))).toEqual([]);
  });

  it("records the current version a later sign-in carries, keeping the earlier one", async () => {
    const email = freshEmail("later");
    const earlier = harness({ terms: { ...TERMS, version: "2026-01-01" } });
    await signInWithCode(earlier, email, undefined, { acceptedTermsVersion: "2026-01-01" });
    const stale = await signInWithCode(withTerms(), email, undefined, {
      acceptedTermsVersion: "2026-01-01",
    });
    // An open page's older version does not keep a user who exists from signing in.
    expect(stale.status).toBe(200);
    await signInWithCode(withTerms(), email, undefined, { acceptedTermsVersion: VERSION });
    expect((await acceptancesOf(await userIdOf(email))).map((r) => r.version)).toEqual([
      "2026-01-01",
      VERSION,
    ]);
  });
});

describe("signing up with Google, where the Terms are asked for", () => {
  it("carries the version through Google's round trip, and records it with the user", async () => {
    const email = freshEmail("gterms");
    const response = await signInWithGoogle(withTerms(), googleClaims(email), {
      callbackURL: "/",
      acceptedTermsVersion: VERSION,
    });
    expect(response.status).toBe(302);
    expect(sessionCookieOf(response)).toBeDefined();
    expect(await acceptancesOf(await userIdOf(email))).toEqual([
      { version: VERSION, accepted_at: expect.any(Number), sign_in_method: "google" },
    ]);
  });

  it("creates no user when the sign-in was started without the version", async () => {
    const email = freshEmail("gnoterms");
    const response = await signInWithGoogle(withTerms(), googleClaims(email));
    expect(response.status).toBe(302);
    // The refusal's code comes back to the sign-in page, which explains it.
    expect(response.headers.get("location")).toMatch(
      new RegExp(`^${ORIGIN}/sign-in\\?error=TERMS_NOT_ACCEPTED(&|$)`),
    );
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(await userExists(email)).toBe(false);
  });

  it("lets in a Google user who exists without asking", async () => {
    const email = freshEmail("greturning");
    await signInWithGoogle(withTerms(), googleClaims(email), {
      callbackURL: "/",
      acceptedTermsVersion: VERSION,
    });
    const response = await signInWithGoogle(withTerms(), googleClaims(email));
    expect(sessionCookieOf(response)).toBeDefined();
    expect(await acceptancesOf(await userIdOf(email))).toHaveLength(1);
  });

  it("takes the version only from the start: one added to the callback counts for nothing", async () => {
    const h = withTerms();
    const email = freshEmail("gforged");
    const { url, cookie } = await startGoogle(h);
    stubGoogle(googleClaims(email));
    const response = await call(
      h,
      `/api/auth/callback/google?code=c&state=${url.searchParams.get("state")}&acceptedTermsVersion=${VERSION}`,
      { cookie },
    );
    // Refused for the Terms, not for the state or the address.
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(
      new RegExp(`^${ORIGIN}/sign-in\\?error=TERMS_NOT_ACCEPTED(&|$)`),
    );
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(await userExists(email)).toBe(false);
  });
});

describe("where the installation asks for no Terms", () => {
  it("creates a user from a sign-in that carries none, and records nothing", async () => {
    const email = freshEmail("noask");
    const response = await signInWithCode(harness(), email, undefined, {
      acceptedTermsVersion: VERSION,
    });
    expect(response.status).toBe(200);
    expect(await acceptancesOf(await userIdOf(email))).toEqual([]);
  });
});
