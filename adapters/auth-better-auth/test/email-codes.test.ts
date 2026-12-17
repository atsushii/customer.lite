// SPDX-License-Identifier: AGPL-3.0-only
import { SESSION_COOKIE_NAME, StoreBusyError, type SystemMail } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  call,
  codeFrom,
  cookieHeader,
  DAY,
  db,
  freshEmail,
  freshIp,
  harness,
  listOf,
  newHarnessState,
  requestCode,
  sessionCookieOf,
  signInOptions,
  signInWithCode,
  userIdOf,
} from "./harness";
import { createBetterAuth } from "../src/better-auth";
import { controlPlane } from "./control-plane";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SEND = "/api/auth/email-otp/send-verification-otp";
const SIGN_IN = "/api/auth/sign-in/email-otp";

describe("email one-time codes", () => {
  it("mails a 6-digit code, signs in, and creates the user with the address verified", async () => {
    const h = harness();
    const email = freshEmail();
    const response = await signInWithCode(h, email);
    expect(response.status).toBe(200);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.to).toBe(email);
    expect(h.mails[0]!.text).toMatch(/\b\d{6}\b/);
    const verified = await h.signIn.sessionVerifier.verify(cookieHeader(response));
    // The session records how it was signed in, which an acceptance of the Terms records (ADR 0071).
    expect(verified).toEqual({ userId: await userIdOf(email), signInMethod: "email_code" });
  });

  // ADR 0040: id, email, and email_verified are a stable contract, read through ControlStore.
  it("keeps the users columns core relies on, read through ControlStore", async () => {
    const h = harness();
    const email = freshEmail();
    await signInWithCode(h, email.toUpperCase());
    const id = await userIdOf(email);
    expect(await controlPlane().controlStore().findUser(id)).toEqual({
      id,
      email,
      emailVerified: true,
    });
    expect(await controlPlane().controlStore().findUser("usr_unknown")).toBeNull();
  });

  it("stores neither the code nor the address in plaintext", async () => {
    const h = harness();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    const { results } = await db().prepare("SELECT identifier, value FROM verifications").all();
    const dump = JSON.stringify(results);
    expect(dump).not.toContain(email);
    expect(dump).not.toContain(otp);
  });

  it("allows 3 attempts: the right code fails after 3 wrong ones", async () => {
    const h = harness();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    const wrong = otp === "000000" ? "111111" : "000000";
    for (let i = 0; i < 3; i++) {
      const r = await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp: wrong } });
      expect(r.status).toBe(400);
    }
    const r = await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp } });
    expect(r.status).toBe(403);
    expect(sessionCookieOf(r)).toBeUndefined();
  });

  it("lets no concurrent wrong guesses past the attempt limit", async () => {
    const h = harness();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    const wrong = otp === "000000" ? "111111" : "000000";
    const guesses = await Promise.all(
      Array.from({ length: 10 }, () =>
        call(h, "/api/auth/sign-in/email-otp", { body: { email, otp: wrong } }),
      ),
    );
    expect(guesses.every((g) => g.status >= 400)).toBe(true);
    const right = await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp } });
    expect(right.status).not.toBe(200);
  });

  it("expires a code after 5 minutes", async () => {
    const h = harness();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1000);
    const r = await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp } });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: "OTP_EXPIRED" });
  });

  it("answers a refused or unknown mail like a sent one, and logs only the outcome", async () => {
    for (const outcome of ["rejected", "unknown"] as const) {
      const h = harness();
      h.mailOutcome = outcome;
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const r = await call(h, "/api/auth/email-otp/send-verification-otp", {
        body: { email: freshEmail(), type: "sign-in" },
      });
      expect(r.status).toBe(200);
      expect(errors.mock.calls).toEqual([[`sign-in code mail ${outcome} (test_refusal)`]]);
      errors.mockRestore();
    }
  });

  it("serves only the sign-in type of code", async () => {
    const h = harness();
    const r = await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email: freshEmail(), type: "forget-password" },
    });
    expect(r.status).toBe(400);
    expect(h.mails).toHaveLength(0);
  });

  it("signs out: the cookie stops working at once", async () => {
    const h = harness();
    const cookie = cookieHeader(await signInWithCode(h, freshEmail()));
    expect(await h.signIn.sessionVerifier.verify(cookie)).not.toBeNull();
    const out = await call(h, "/api/auth/sign-out", { body: {}, cookie });
    expect(out.status).toBe(200);
    expect(await h.signIn.sessionVerifier.verify(cookie)).toBeNull();
  });

  it("names the session cookie SESSION_COOKIE_NAME, which the API and OpenAPI read", async () => {
    const response = await signInWithCode(harness(), freshEmail(), freshIp());
    const names = response.headers.getSetCookie().map((c) => c.split("=")[0]);
    expect(names).toContain(SESSION_COOKIE_NAME);
  });

  it("issues __Host-cl_session: Secure, HttpOnly, SameSite=Lax, Path=/, no Domain, 7 days", async () => {
    const session = sessionCookieOf(await signInWithCode(harness(), freshEmail(), freshIp()));
    const attributes = session!.split(";").map((a) => a.trim().toLowerCase());
    expect(attributes).toEqual(
      expect.arrayContaining(["secure", "httponly", "samesite=lax", "path=/", "max-age=604800"]),
    );
    expect(attributes.some((a) => a.startsWith("domain="))).toBe(false);
  });

  it("keeps no IP address or user agent on the session row", async () => {
    const h = harness();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    const signedIn = await call(h, SIGN_IN, {
      body: { email, otp },
      userAgent: "Mozilla/5.0 (placeholder)",
    });
    expect(signedIn.status).toBe(200);
    const row = await db()
      .prepare("SELECT ip_address, user_agent FROM sessions WHERE user_id = ?")
      .bind(await userIdOf(email))
      .first();
    expect(row).toEqual({ ip_address: null, user_agent: null });
  });

  it("puts the code and fixed text only in the mail", async () => {
    const h = harness();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    expect(h.mails[0]).toEqual({
      to: email,
      subject: "Your Customer.lite sign-in code",
      text: [
        "Hi,",
        "",
        "Here is your code to sign in to Customer.lite:",
        "",
        otp,
        "",
        "It works for the next 5 minutes. If you didn't try to sign in, you can ignore this email.",
      ].join("\n"),
    });
    expect(codeFrom(h.mails[0]!)).toBe(otp);
  });

  it("hands the code mail to runInBackground and answers before it is sent", async () => {
    const tasks: Promise<unknown>[] = [];
    const sent: SystemMail[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness({
      runInBackground: (task) => void tasks.push(task),
      mailer: {
        async send(mail) {
          await gate;
          sent.push(mail);
          return { status: "accepted", providerMessageId: "m" };
        },
      },
    });
    const answered = await Promise.race([
      call(h, SEND, { body: { email: freshEmail(), type: "sign-in" } }),
      new Promise<"waiting on the mail">((resolve) =>
        setTimeout(() => resolve("waiting on the mail"), 2000),
      ),
    ]);
    expect(answered).toBeInstanceOf(Response);
    expect((answered as Response).status).toBe(200);
    expect(sent).toHaveLength(0);
    expect(tasks).toHaveLength(1);
    release();
    await Promise.all(tasks);
    expect(sent).toHaveLength(1);
  });
});

// A self-hosted installation lets in only ALLOWED_EMAILS ∪ ADMIN_EMAILS (ADR 0040),
// checked at every sign-in, and on the next request after an address is removed.

const sessionCount = async (email: string) =>
  (await db()
    .prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?")
    .bind(await userIdOf(email))
    .first<{ n: number }>())!.n;

describe("the self-hosted allowlist", () => {
  it("signs in an unlisted address ADR 0070 lets in, and ends its sessions once it does not", async () => {
    const email = freshEmail();
    let admits = true;
    const asked: string[] = [];
    const h = harness({
      allowlist: listOf(freshEmail()),
      admitsUnlisted: async (address) => {
        asked.push(address);
        return admits;
      },
    });
    const response = await signInWithCode(h, email.toUpperCase());
    expect(response.status).toBe(200);
    expect(h.mails).toHaveLength(1);
    // Asked in normal form only.
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set([email]));
    const cookie = cookieHeader(response);
    expect(await h.signIn.sessionVerifier.verify(cookie)).toEqual({
      userId: await userIdOf(email),
      signInMethod: "email_code",
    });
    admits = false;
    expect(await h.signIn.sessionVerifier.verify(cookie)).toBeNull();
    // Once not let in, the request is answered alike, and no code is mailed.
    const sent = await call(h, SEND, { body: { email, type: "sign-in" } });
    expect(sent.status).toBe(200);
    await Promise.all(h.background);
    expect(h.mails).toHaveLength(1);
  });

  it("fails closed when the check cannot answer: no user, no session, and sessions kept", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fails = false;
    const h = harness({
      allowlist: listOf(freshEmail()),
      admitsUnlisted: async () => {
        if (fails) throw new Error("injected control plane failure");
        return true;
      },
    });
    const users = async (email: string) =>
      (await db()
        .prepare("SELECT count(*) AS n FROM users WHERE email = ?")
        .bind(email)
        .first<{ n: number }>())!.n;
    // A new address: the code was mailed while the check answered, the sign-in once it fails.
    const fresh = freshEmail();
    const otp = await requestCode(h, fresh);
    fails = true;
    const refused = await call(h, SIGN_IN, { body: { email: fresh, otp } });
    expect(refused.status).toBe(500);
    expect(sessionCookieOf(refused)).toBeUndefined();
    expect(await users(fresh)).toBe(0);
    // An existing user: no new session, and a session read errors without ending the session.
    fails = false;
    const known = freshEmail();
    const signedIn = await signInWithCode(h, known);
    expect(signedIn.status).toBe(200);
    const again = await requestCode(h, known);
    fails = true;
    const second = await call(h, SIGN_IN, { body: { email: known, otp: again } });
    expect(sessionCookieOf(second)).toBeUndefined();
    await expect(h.signIn.sessionVerifier.verify(cookieHeader(signedIn))).rejects.toThrow();
    expect(await sessionCount(known)).toBe(1);
  });

  it("answers a code request alike, and mails nothing, while the check cannot answer", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const listed = freshEmail();
    const unlisted = freshEmail();
    const h = harness({
      allowlist: listOf(listed),
      admitsUnlisted: async () => {
        throw new Error("injected control plane failure");
      },
    });
    const answer = async (email: string) => {
      const r = await call(h, SEND, { body: { email, type: "sign-in" } });
      return { status: r.status, body: await r.text() };
    };
    const unlistedAnswer = await answer(unlisted);
    expect(h.mails).toHaveLength(0);
    expect(unlistedAnswer).toEqual(await answer(listed));
    expect(unlistedAnswer.status).toBe(200);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(unlisted);
  });

  it("never asks about an invitation for a listed address, or when anyone may sign in", async () => {
    const listed = freshEmail();
    const admitsUnlisted = vi.fn(async () => false);
    const h = harness({ allowlist: listOf(listed), admitsUnlisted });
    const response = await signInWithCode(h, listed);
    expect(await h.signIn.sessionVerifier.verify(cookieHeader(response))).not.toBeNull();
    const open = harness({ admitsUnlisted });
    expect((await signInWithCode(open, freshEmail())).status).toBe(200);
    expect(admitsUnlisted).not.toHaveBeenCalled();
  });

  it("answers listed and unlisted code requests without waiting on a mail that never ends", async () => {
    const tasks: Promise<unknown>[] = [];
    const listed = freshEmail();
    const h = harness({
      allowlist: listOf(listed),
      runInBackground: (task) => void tasks.push(task),
      mailer: { send: () => new Promise(() => {}) },
    });
    for (const email of [listed, freshEmail()]) {
      const answered = await Promise.race([
        call(h, SEND, { body: { email, type: "sign-in" } }),
        new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 2000)),
      ]);
      expect(answered).toBeInstanceOf(Response);
      expect((answered as Response).status).toBe(200);
    }
  });

  it("refuses a session created outside an endpoint, which has no user to check", async () => {
    const email = freshEmail();
    await signInWithCode(harness({ allowlist: listOf(email) }), email);
    const auth = createBetterAuth({
      ...signInOptions(newHarnessState()),
      allowlist: listOf(email),
    });
    const context = await auth.$context;
    await expect(
      context.internalAdapter.createSession(await userIdOf(email)),
    ).rejects.toMatchObject({ status: "FORBIDDEN" });
  });

  it("mails no code to an unlisted address and answers as if it did", async () => {
    const listed = freshEmail();
    const h = harness({ allowlist: listOf(listed) });
    const r = await call(h, SEND, { body: { email: freshEmail(), type: "sign-in" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ success: true });
    expect(h.mails).toHaveLength(0);
    expect((await signInWithCode(h, listed.toUpperCase())).status).toBe(200);
  });

  it("limits an unlisted address's code requests like a listed one's", async () => {
    const listed = freshEmail();
    const unlisted = freshEmail();
    const h = harness({ allowlist: listOf(listed) });
    const statuses = async (email: string) => {
      const out = [];
      for (let i = 0; i < 6; i++)
        out.push((await call(h, SEND, { body: { email, type: "sign-in" } })).status);
      return out;
    };
    expect(await statuses(unlisted)).toEqual(await statuses(listed));
    expect(await statuses(freshEmail())).toEqual([200, 200, 200, 200, 200, 429]);
    expect(h.mails.every((m) => m.to === listed)).toBe(true);
  });

  it("answers an unlisted address's code sign-ins exactly like a listed one's", async () => {
    const listed = freshEmail();
    const h = harness({ allowlist: listOf(listed) });
    const unlisted = freshEmail();
    const otp = await requestCode(h, listed);
    await call(h, SEND, { body: { email: unlisted, type: "sign-in" } });
    const wrong = otp === "000000" ? "111111" : "000000";
    const attempts = async (email: string) => {
      const out = [];
      for (let i = 0; i < 6; i++) {
        const r = await call(h, SIGN_IN, { body: { email, otp: wrong } });
        out.push({ status: r.status, body: await r.text() });
      }
      return out;
    };
    const listedAnswers = await attempts(listed);
    // Three wrong codes, the void code, no code, then the per-address limit: for both.
    expect(listedAnswers.map((a) => a.status)).toEqual([400, 400, 400, 403, 400, 429]);
    expect(await attempts(unlisted)).toEqual(listedAnswers);
  });

  it("refuses the next sign-in of an address removed from the list", async () => {
    const email = freshEmail();
    const before = harness({ allowlist: listOf(email) });
    expect((await signInWithCode(before, email)).status).toBe(200);
    const otp = await requestCode(before, email);
    const after = harness({ allowlist: listOf(freshEmail()) });
    const r = await call(after, SIGN_IN, { body: { email, otp } });
    expect(r.status).toBe(403);
    expect(sessionCookieOf(r)).toBeUndefined();
    expect(await sessionCount(email)).toBe(1);
  });

  it("revokes every session of a removed address on its next api request", async () => {
    const email = freshEmail();
    const before = harness({ allowlist: listOf(email) });
    const first = cookieHeader(await signInWithCode(before, email));
    const second = cookieHeader(await signInWithCode(before, email));
    expect(await sessionCount(email)).toBe(2);

    const after = harness({ allowlist: listOf(freshEmail()) });
    expect(await after.signIn.sessionVerifier.verify(first)).toBeNull();
    expect(await sessionCount(email)).toBe(0);
    expect(await before.signIn.sessionVerifier.verify(second)).toBeNull();
  });

  it("revokes them on the dashboard's session read too", async () => {
    const email = freshEmail();
    const before = harness({ allowlist: listOf(email) });
    const cookie = cookieHeader(await signInWithCode(before, email));
    const after = harness({ allowlist: listOf(freshEmail()) });
    const read = await call(after, "/api/auth/get-session", { cookie });
    expect(read.status).toBe(200);
    expect(await read.json()).toBeNull();
    expect(sessionCookieOf(read)).toMatch(/^__Host-cl_session=;.*Max-Age=0/);
    expect(await sessionCount(email)).toBe(0);
  });

  it("clears the cookie once, with no renewed cookie before it, when the removed address's session was due for renewal", async () => {
    const email = freshEmail();
    const before = harness({ allowlist: listOf(email) });
    const cookie = cookieHeader(await signInWithCode(before, email));
    // Two days into seven, past the one-day `updateAge`: the read would renew it.
    await db()
      .prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
      .bind(new Date(Date.now() + 5 * DAY).toISOString(), await userIdOf(email))
      .run();
    const after = harness({ allowlist: listOf(freshEmail()) });
    const read = await call(after, "/api/auth/get-session", { cookie });
    expect(await read.json()).toBeNull();
    const sessionCookies = read.headers
      .getSetCookie()
      .filter((c) => c.startsWith("__Host-cl_session="));
    expect(sessionCookies).toEqual([expect.stringMatching(/^__Host-cl_session=;.*Max-Age=0/)]);
    expect(await sessionCount(email)).toBe(0);
  });

  it("keeps a listed address signed in", async () => {
    const email = freshEmail();
    const h = harness({ allowlist: listOf(email) });
    const cookie = cookieHeader(await signInWithCode(h, email));
    expect(await h.signIn.sessionVerifier.verify(cookie)).toEqual({
      userId: await userIdOf(email),
      signInMethod: "email_code",
    });
  });
});

// The composition root's step at every sign-in (ADR 0041): on a self-hosted
// installation, the installation admins' memberships.
describe("the sign-in step", () => {
  it("runs with the user's ID at each sign-in, before the session is written", async () => {
    const email = freshEmail();
    const seen: Array<{ userId: string; sessions: number }> = [];
    const h = harness({
      allowlist: listOf(email),
      onSignIn: async (userId) => {
        const row = await db()
          .prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?")
          .bind(userId)
          .first<{ n: number }>();
        seen.push({ userId, sessions: row!.n });
      },
    });
    expect((await signInWithCode(h, email)).status).toBe(200);
    expect((await signInWithCode(h, email)).status).toBe(200);
    const userId = await userIdOf(email);
    expect(seen).toEqual([
      { userId, sessions: 0 },
      { userId, sessions: 1 },
    ]);
  });

  it("refuses the sign-in, with no session, when the step fails", async () => {
    const email = freshEmail();
    const h = harness({
      allowlist: listOf(email),
      onSignIn: async () => {
        throw new Error("injected failure");
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await signInWithCode(h, email);
    expect(r.status).toBe(500);
    expect(sessionCookieOf(r)).toBeUndefined();
    expect(await sessionCount(email)).toBe(0);
  });

  // ADR 0079, decision 15: the step's write ran out of its tries under contention. The sign-in
  // may succeed when tried again, so it answers as REST and MCP do, never with the database's error.
  it("answers temporarily_unavailable with 503 and Retry-After, with no session, when the step finds a busy store", async () => {
    const email = freshEmail();
    const h = harness({
      allowlist: listOf(email),
      onSignIn: () => Promise.reject(new StoreBusyError()),
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await signInWithCode(h, email);
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("1");
    expect(await r.json()).toEqual({
      error: { code: "temporarily_unavailable", message: "the service is busy; try again shortly" },
    });
    expect(sessionCookieOf(r)).toBeUndefined();
    expect(await sessionCount(email)).toBe(0);
    expect(log).toHaveBeenCalledWith(
      "auth route /sign-in/email-otp answered temporarily_unavailable: StoreBusyError",
    );
  });

  // The user exists, so only the session hook's list check refuses: the step must come after it.
  it("does not run for an existing user whose address was removed from the list", async () => {
    const email = freshEmail();
    const before = harness({ allowlist: listOf(email) });
    expect((await signInWithCode(before, email)).status).toBe(200);
    const otp = await requestCode(before, email);
    const seen: string[] = [];
    const after = harness({
      allowlist: listOf(freshEmail()),
      onSignIn: async (userId) => void seen.push(userId),
    });
    expect((await call(after, SIGN_IN, { body: { email, otp } })).status).toBe(403);
    expect(seen).toEqual([]);
  });
});
