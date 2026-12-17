// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  call,
  cookieHeader,
  db,
  freshEmail,
  GOOGLE_CLIENT_ID,
  harness,
  listOf,
  ORIGIN,
  sessionCookieOf,
  signInWithCode,
  userIdOf,
} from "./harness";
import { b64url, signInWithGoogle, startGoogle, stubGoogle } from "./google";

afterEach(() => vi.restoreAllMocks());

const accountRows = (userId: string) =>
  db()
    .prepare(
      "SELECT provider_id, access_token, refresh_token, id_token, updated_at FROM accounts WHERE user_id = ?",
    )
    .bind(userId)
    .all<Record<string, unknown>>()
    .then((r) => r.results);

describe("Google", () => {
  it("sends the browser to Google with our callback, a state, PKCE S256, and select_account", async () => {
    const { url } = await startGoogle(harness());
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
    expect(url.searchParams.get("state")).toMatch(/^.{20,}$/);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining(["openid", "email", "profile"]),
    );
  });

  it("refuses a state it did not issue, back to the dashboard's sign-in page", async () => {
    const h = harness();
    const { cookie } = await startGoogle(h);
    stubGoogle({ sub: "g-forged", email: freshEmail(), email_verified: true });
    const response = await call(h, "/api/auth/callback/google?code=c&state=forged", { cookie });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/sign-in\\?error=`));
    expect(sessionCookieOf(response)).toBeUndefined();
  });

  it("refuses a valid state without the browser's state cookie", async () => {
    const h = harness();
    const { url } = await startGoogle(h);
    stubGoogle({ sub: "g-nocookie", email: freshEmail(), email_verified: true });
    const response = await call(
      h,
      `/api/auth/callback/google?code=c&state=${url.searchParams.get("state")}`,
    );
    expect(response.status).toBe(302);
    expect(sessionCookieOf(response)).toBeUndefined();
  });

  it("creates a user from a verified address and keeps none of Google's tokens", async () => {
    const h = harness();
    const email = freshEmail("google");
    const response = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: true });
    expect(response.status).toBe(302);
    expect(await h.signIn.sessionVerifier.verify(cookieHeader(response))).not.toBeNull();
    const [account] = await accountRows(await userIdOf(email));
    expect(account).toMatchObject({
      provider_id: "google",
      access_token: null,
      refresh_token: null,
      id_token: null,
    });
  });

  it("clears Google's tokens again when the same Google account signs in later (re-link)", async () => {
    const h = harness();
    const email = freshEmail("relink");
    const claims = { sub: `g-${email}`, email, email_verified: true };
    await signInWithGoogle(h, claims);
    const userId = await userIdOf(email);
    const [before] = await accountRows(userId);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    const again = await signInWithGoogle(h, claims);
    vi.useRealTimers();
    expect(again.status).toBe(302);
    const accounts = await accountRows(userId);
    expect(accounts).toHaveLength(1);
    // The account row was updated with Google's new tokens, and the update kept none of them.
    expect(accounts[0]!.updated_at).not.toBe(before!.updated_at);
    expect(accounts[0]).toMatchObject({ access_token: null, refresh_token: null, id_token: null });
  });

  it("links to an existing code user when Google reports the address verified", async () => {
    const h = harness();
    const email = freshEmail("link");
    await signInWithCode(h, email);
    const userId = await userIdOf(email);
    const response = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: true });
    expect(await h.signIn.sessionVerifier.verify(cookieHeader(response))).toEqual({
      userId,
      signInMethod: "google",
    });
    expect(await accountRows(userId)).toEqual([
      expect.objectContaining({ provider_id: "google", access_token: null, id_token: null }),
    ]);
  });

  it("does not link when Google reports the address unverified", async () => {
    const h = harness();
    const email = freshEmail("nolink");
    await signInWithCode(h, email);
    const response = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: false });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/sign-in\\?error=`));
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(await accountRows(await userIdOf(email))).toEqual([]);
  });

  it("creates no user from an unverified address, and redirects to the sign-in page", async () => {
    const h = harness();
    const email = freshEmail("unverified");
    const response = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: false });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/sign-in\\?error=`));
    expect(sessionCookieOf(response)).toBeUndefined();
    const row = await db().prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    expect(row).toBeNull();
  });

  it("refuses a removed user: a redirect, no cookie, and no session row", async () => {
    const email = freshEmail("removed");
    await signInWithGoogle(harness({ allowlist: listOf(email) }), {
      sub: `g-${email}`,
      email,
      email_verified: true,
    });
    const userId = await userIdOf(email);
    await db().prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
    const h = harness({ allowlist: listOf(freshEmail()) });
    const response = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: true });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/sign-in\\?error=`));
    expect(sessionCookieOf(response)).toBeUndefined();
    const sessions = await db()
      .prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    expect(sessions!.n).toBe(0);
  });

  it("creates no user for a new address off the list", async () => {
    const email = freshEmail("unlisted");
    const h = harness({ allowlist: listOf(freshEmail()) });
    const response = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: true });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(new RegExp(`^${ORIGIN}/sign-in\\?error=`));
    expect(sessionCookieOf(response)).toBeUndefined();
    const row = await db().prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    expect(row).toBeNull();
  });

  it("refuses an ID token sign-in without asking Google for its keys", async () => {
    // Well formed and addressed to the client, so only disableIdTokenSignIn stops the key fetch.
    const now = Math.floor(Date.now() / 1000);
    const token = [
      b64url({ alg: "RS256", kid: "k", typ: "JWT" }),
      b64url({
        iss: "https://accounts.google.com",
        aud: GOOGLE_CLIENT_ID,
        sub: "google-id-token-sub",
        email: freshEmail(),
        email_verified: true,
        iat: now,
        exp: now + 3600,
      }),
      "c2lnbmF0dXJl",
    ].join(".");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await call(harness(), "/api/auth/sign-in/social", {
      body: { provider: "google", idToken: { token } },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(sessionCookieOf(response)).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // The dashboard asks Google to come back to its sign-in page, with the page to go on to
  // percent-encoded in `next`, whatever that page's URL holds (apps/dashboard SignIn).
  const DASHBOARD_RETURN = "/sign-in?next=%2Fworkflows%2Fa%252Fb%3Fq%3D%5C%23fr%5Cag";

  it("returns the browser to the dashboard's sign-in page with its next page, signed in", async () => {
    const h = harness();
    const email = freshEmail("return");
    const response = await signInWithGoogle(
      h,
      { sub: `g-${email}`, email, email_verified: true },
      { callbackURL: DASHBOARD_RETURN, errorCallbackURL: DASHBOARD_RETURN },
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(DASHBOARD_RETURN);
    expect(sessionCookieOf(response)).toBeDefined();
  });

  it("returns a refused sign-in to the dashboard's sign-in page with its next page", async () => {
    const h = harness();
    const { url, cookie } = await startGoogle(h, {
      callbackURL: DASHBOARD_RETURN,
      errorCallbackURL: DASHBOARD_RETURN,
    });
    const response = await call(
      h,
      `/api/auth/callback/google?error=access_denied&state=${url.searchParams.get("state")}`,
      { cookie },
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${DASHBOARD_RETURN}&error=access_denied`);
  });

  // Another site, as a callback URL or any other URL sign-in sends the browser to: callback-urls.test.ts.

  // Why the dashboard does not pass its next page as the callback URL itself.
  it.each(["/workflows/a%2Fb", "/workflows?q=\\"])(
    "refuses a callback URL a dashboard page could have (%s)",
    async (callbackURL) => {
      const response = await call(harness(), "/api/auth/sign-in/social", {
        body: { provider: "google", callbackURL },
      });
      expect(response.status).toBe(403);
    },
  );

  it("is not offered without a Google client", async () => {
    const response = await call(harness({ google: null }), "/api/auth/sign-in/social", {
      body: { provider: "google", callbackURL: "/" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});
