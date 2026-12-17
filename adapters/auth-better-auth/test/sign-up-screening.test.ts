// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { SITEVERIFY_URL, type TurnstileSettings } from "../src/index";
import { verifyTurnstile } from "../src/turnstile";
import { signInWithGoogle } from "./google";
import {
  call,
  codeFrom,
  cookieHeader,
  db,
  freshEmail,
  freshIp,
  harness,
  listOf,
  requestCode,
  type Harness,
} from "./harness";
import { controlPlane } from "./control-plane";

// Open sign-up's screening (ADR 0040, amendment of 2026-12-06): Turnstile on every code request
// where it is configured, and while anyone may sign in, no sign-up with a disposable address and
// per-IP limits on code requests and on the users created.

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SEND = "/api/auth/email-otp/send-verification-otp";
const SIGN_IN = "/api/auth/sign-in/email-otp";
const SECRET_KEY = "placeholder-turnstile-secret";
const PASSING_TOKEN = "placeholder-passing-token";

interface Siteverify {
  settings: TurnstileSettings;
  /** Each Siteverify request's URL and JSON body. */
  calls: { url: string; body: Record<string, unknown> }[];
}

/** Siteverify stubbed: it answers `answer` for each request; by default, success for `PASSING_TOKEN` only. */
function siteverify(
  answer: (body: Record<string, unknown>) => Promise<Response> = async (body) =>
    Response.json(
      body.response === PASSING_TOKEN
        ? { success: true }
        : { success: false, "error-codes": ["invalid-input-response"] },
    ),
): Siteverify {
  const calls: Siteverify["calls"] = [];
  const network: typeof fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url: String(input), body });
    return answer(body);
  };
  return { settings: { secretKey: SECRET_KEY, network }, calls };
}

const codeRequest = (h: Harness, email: string, ip: string, turnstileToken?: string) =>
  call(h, SEND, {
    body: {
      email,
      type: "sign-in",
      ...(turnstileToken === undefined ? {} : { turnstileToken }),
    },
    ip,
  });

/** Advances the clock past Better Auth's own limit of 3 code requests a minute per IP. */
function nextMinute() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 61_000);
}

const userCount = async (email: string) =>
  (await db().prepare("SELECT COUNT(*) AS n FROM users WHERE email = ?").bind(email).first<{
    n: number;
  }>())!.n;

describe("Turnstile on the code request", () => {
  it("mails a code for a token Siteverify passes, sending it the secret, the token, and the client IP", async () => {
    const verify = siteverify();
    const h = harness({ turnstile: verify.settings });
    const email = freshEmail();
    const ip = freshIp();
    const response = await codeRequest(h, email, ip, PASSING_TOKEN);
    expect(response.status).toBe(200);
    expect(h.mails.map((m) => m.to)).toEqual([email]);
    expect(verify.calls).toEqual([
      {
        url: SITEVERIFY_URL,
        body: { secret: SECRET_KEY, response: PASSING_TOKEN, remoteip: ip },
      },
    ]);
  });

  it("refuses a request without a token, or with one Siteverify fails, and mails nothing", async () => {
    const verify = siteverify();
    const h = harness({ turnstile: verify.settings });
    for (const token of [undefined, "", "placeholder-failing-token", "x".repeat(2049)]) {
      const response = await codeRequest(h, freshEmail(), freshIp(), token);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    }
    expect(h.mails).toHaveLength(0);
    // Only a token that may be one reaches Siteverify.
    expect(verify.calls.map((c) => c.body.response)).toEqual(["placeholder-failing-token"]);
  });

  it("fails closed when Siteverify is unavailable, and logs no token, address, IP, or secret", async () => {
    const unavailable: Array<() => Promise<Response>> = [
      async () => new Response("bad gateway", { status: 502 }),
      async () => new Response("not json", { status: 200 }),
      async () => {
        throw new DOMException("timed out", "TimeoutError");
      },
      async () => Response.json(null),
      async () => Response.json("ok"),
      async () => Response.json({ success: false, "error-codes": ["missing-input-secret"] }),
      async () => Response.json({ success: false, "error-codes": ["invalid-input-secret"] }),
      async () => Response.json({ success: false, "error-codes": ["internal-error"] }),
    ];
    for (const answer of unavailable) {
      const h = harness({ turnstile: siteverify(answer).settings });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const email = freshEmail();
      const ip = freshIp();
      const response = await codeRequest(h, email, ip, PASSING_TOKEN);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "HUMAN_CHECK_UNAVAILABLE" });
      expect(h.mails).toHaveLength(0);
      const logged = JSON.stringify(errors.mock.calls);
      expect(logged).toMatch(/turnstile siteverify/);
      for (const secret of [PASSING_TOKEN, email, ip, SECRET_KEY]) {
        expect(logged).not.toContain(secret);
      }
      errors.mockRestore();
    }
  });

  it("passes only an answer whose success is true", async () => {
    for (const answer of [{ success: "true" }, { success: 1 }, {}]) {
      const h = harness({ turnstile: siteverify(async () => Response.json(answer)).settings });
      const response = await codeRequest(h, freshEmail(), freshIp(), PASSING_TOKEN);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    }
  });

  it("logs only Siteverify's error codes, never free text it answers", async () => {
    const h = harness({
      turnstile: siteverify(async () =>
        Response.json({ success: false, "error-codes": ["internal-error", "Bad abc@x.test"] }),
      ).settings,
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await codeRequest(h, freshEmail(), freshIp(), PASSING_TOKEN)).status).toBe(503);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("internal-error");
    expect(logged).not.toContain("abc@x.test");
  });

  it("gives Siteverify a deadline, and sends no client IP it does not know", async () => {
    let init: RequestInit | undefined;
    const network: typeof fetch = async (_input, given) => {
      init = given;
      return Response.json({ success: true });
    };
    const settings = { secretKey: SECRET_KEY, network };
    expect(await verifyTurnstile(settings, PASSING_TOKEN, null)).toBe("passed");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({ secret: SECRET_KEY, response: PASSING_TOKEN });
  });

  it("runs where a list says who may sign in too", async () => {
    const email = freshEmail();
    const h = harness({ turnstile: siteverify().settings, allowlist: listOf(email) });
    const refused = await codeRequest(h, email, freshIp());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "HUMAN_CHECK_FAILED" });
    expect((await codeRequest(h, email, freshIp(), PASSING_TOKEN)).status).toBe(200);
  });

  it("runs before the per-address limits, so a failed check spends none of them", async () => {
    const h = harness({ turnstile: siteverify().settings });
    const email = freshEmail();
    for (let i = 0; i < 8; i++) {
      expect((await codeRequest(h, email, freshIp(), "placeholder-failing-token")).status).toBe(
        403,
      );
    }
    expect((await codeRequest(h, email, freshIp(), PASSING_TOKEN)).status).toBe(200);
  });

  it("asks nothing of the code sign-in, Google, or the session read, so existing users sign in", async () => {
    const h = harness({ turnstile: siteverify().settings });
    const email = freshEmail();
    const sent = await codeRequest(h, email, freshIp(), PASSING_TOKEN);
    expect(sent.status).toBe(200);
    const otp = codeFrom(h.mails.at(-1)!);
    // The code sign-in carries no token.
    const signedIn = await call(h, SIGN_IN, { body: { email, otp } });
    expect(signedIn.status).toBe(200);
    expect(await h.signIn.sessionVerifier.verify(cookieHeader(signedIn))).not.toBeNull();
    const google = freshEmail("google");
    const callback = await signInWithGoogle(h, {
      sub: `g-${google}`,
      email: google,
      email_verified: true,
    });
    expect(await h.signIn.sessionVerifier.verify(cookieHeader(callback))).not.toBeNull();
  });

  it("asks for no token where Turnstile is not configured", async () => {
    const h = harness();
    expect((await codeRequest(h, freshEmail(), freshIp())).status).toBe(200);
  });
});

describe("disposable addresses, while anyone may sign in", () => {
  it("refuses a code request for a disposable domain, a subdomain of one, in any case, and mails nothing", async () => {
    const h = harness();
    for (const email of [
      "someone@mailinator.com",
      "Someone@MAILINATOR.COM",
      "someone@inbox.mailinator.com",
    ]) {
      const response = await codeRequest(h, email, freshIp());
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "DISPOSABLE_EMAIL" });
    }
    expect(h.mails).toHaveLength(0);
  });

  it("creates no user for a disposable Google address, and logs why", async () => {
    const h = harness();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const email = `g-${Date.now()}@yopmail.com`;
    const callback = await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: true });
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toMatch(/\/sign-in\?error=/);
    expect(await userCount(email)).toBe(0);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("open sign-up screening refused: disposable address");
    expect(logged).not.toContain("yopmail");
  });

  it("asks a user whose domain was listed later to sign in with Google, which still works", async () => {
    const email = `earlier-${Date.now()}@mailinator.com`;
    const listed = harness({ allowlist: listOf(email) });
    const otp = await requestCode(listed, email);
    expect((await call(listed, SIGN_IN, { body: { email, otp } })).status).toBe(200);

    const open = harness();
    const refused = await codeRequest(open, email, freshIp());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "DISPOSABLE_EMAIL" });
    const callback = await signInWithGoogle(open, {
      sub: `g-${email}`,
      email,
      email_verified: true,
    });
    expect(await open.signIn.sessionVerifier.verify(cookieHeader(callback))).not.toBeNull();
    expect(await userCount(email)).toBe(1);
  });

  it("lets a listed disposable address sign in where a list says who may", async () => {
    const email = `listed-${Date.now()}@mailinator.com`;
    const h = harness({ allowlist: listOf(email) });
    await requestCode(h, email);
    const response = await call(h, SIGN_IN, { body: { email, otp: codeFrom(h.mails.at(-1)!) } });
    expect(response.status).toBe(200);
  });
});

describe("per-IP limits, while anyone may sign in", () => {
  it("allows 10 code requests an hour per IP, an IPv6 client counted by its /64", async () => {
    const h = harness();
    const prefix = `2001:db8:${(Date.now() % 0xffff).toString(16)}:1`;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      if (i > 0 && i % 3 === 0) nextMinute();
      statuses.push((await codeRequest(h, freshEmail(), `${prefix}::${i + 1}`)).status);
    }
    expect(statuses).toEqual([...Array(10).fill(200), 429]);
    expect(h.mails).toHaveLength(10);
    const refused = await codeRequest(h, freshEmail(), `${prefix}::99`);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(60);
    // Another client is not affected.
    expect((await codeRequest(h, freshEmail(), freshIp())).status).toBe(200);
  });

  it("counts only requests that pass the checks, so junk from a shared network locks no one out", async () => {
    const h = harness({ turnstile: siteverify().settings });
    const ip = freshIp();
    for (let i = 0; i < 12; i++) {
      nextMinute();
      const token = i % 2 === 0 ? "placeholder-failing-token" : undefined;
      expect((await codeRequest(h, freshEmail(), ip, token)).status).toBe(403);
      expect((await codeRequest(h, `x${i}@mailinator.com`, ip, PASSING_TOKEN)).status).toBe(403);
    }
    nextMinute();
    expect((await codeRequest(h, freshEmail(), ip, PASSING_TOKEN)).status).toBe(200);
  });

  it("allows 5 new users an hour per IP, by code or Google, and still signs in existing users", async () => {
    const h = harness();
    const ip = freshIp();
    const existing = freshEmail("existing");
    let signIns = 0;
    const signUp = async (email: string) => {
      const otp = await requestCode(h, email);
      // Past Better Auth's own limit of 3 code sign-ins a minute per IP.
      if (++signIns % 3 === 1 && signIns > 1) nextMinute();
      return call(h, SIGN_IN, { body: { email, otp }, ip });
    };
    expect((await signUp(existing)).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await signUp(freshEmail())).status).toBe(200);
    const google = freshEmail("google");
    const fifth = await signInWithGoogle(
      h,
      { sub: `g-${google}`, email: google, email_verified: true },
      undefined,
      ip,
    );
    expect(await h.signIn.sessionVerifier.verify(cookieHeader(fifth))).not.toBeNull();

    const sixth = freshEmail();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = await signUp(sixth);
    expect(refused.status).toBe(429);
    expect(JSON.stringify(errors.mock.calls)).toContain(
      "open sign-up screening refused: sign-up per-IP limit",
    );
    errors.mockRestore();
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(60);
    expect(await userCount(sixth)).toBe(0);
    const googleSixth = freshEmail("google");
    const refusedGoogle = await signInWithGoogle(
      h,
      { sub: `g-${googleSixth}`, email: googleSixth, email_verified: true },
      undefined,
      ip,
    );
    expect(refusedGoogle.headers.get("location")).toMatch(/\/sign-in\?error=/);
    expect(await userCount(googleSixth)).toBe(0);

    // Signing in is not signing up: the existing user still gets in from the same IP.
    expect((await signUp(existing)).status).toBe(200);
  });

  it("allows 20 new users a day per IP", async () => {
    const h = harness();
    const ip = freshIp();
    vi.useFakeTimers({ toFake: ["Date"] });
    const signUp = async () => {
      const email = freshEmail();
      const otp = await requestCode(h, email);
      return call(h, SIGN_IN, { body: { email, otp }, ip });
    };
    for (let hour = 0; hour < 4; hour++) {
      for (let i = 0; i < 5; i++) {
        vi.setSystemTime(Date.now() + 61_000);
        expect((await signUp()).status).toBe(200);
      }
      vi.setSystemTime(Date.now() + 61 * 60_000);
    }
    const refused = await signUp();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(60 * 60);
  });

  it("does not count a sign-up refused for the Terms", async () => {
    const h = harness({
      terms: {
        required: true,
        version: "2026-12-01",
        termsUrl: "https://site.example.test/terms",
        privacyUrl: "https://site.example.test/privacy",
        acceptances: controlPlane().termsAcceptances(),
      },
    });
    const ip = freshIp();
    for (let i = 0; i < 6; i++) {
      if (i > 0 && i % 3 === 0) nextMinute();
      const email = freshEmail();
      const otp = await requestCode(h, email);
      expect((await call(h, SIGN_IN, { body: { email, otp }, ip })).status).toBe(403);
    }
    nextMinute();
    const email = freshEmail();
    const otp = await requestCode(h, email);
    const accepted = await call(h, SIGN_IN, {
      body: { email, otp, acceptedTermsVersion: "2026-12-01" },
      ip,
    });
    expect(accepted.status).toBe(200);
  });

  it("does not count a sign-up refused for another reason", async () => {
    const h = harness();
    const ip = freshIp();
    for (let i = 0; i < 6; i++) {
      const email = `g-${i}-${Date.now()}@example.com`;
      // Google reports the address unverified: no user, and nothing counted.
      await signInWithGoogle(h, { sub: `g-${email}`, email, email_verified: false }, undefined, ip);
    }
    const email = freshEmail();
    const otp = await requestCode(h, email);
    expect((await call(h, SIGN_IN, { body: { email, otp }, ip })).status).toBe(200);
  });

  it("limits no one where a list says who may sign in, Turnstile or not", async () => {
    const emails = Array.from({ length: 12 }, () => freshEmail());
    const h = harness({ allowlist: listOf(...emails) });
    const ip = freshIp();
    for (const [i, email] of emails.entries()) {
      if (i > 0 && i % 3 === 0) nextMinute();
      expect((await codeRequest(h, email, ip)).status).toBe(200);
    }
    const verify = siteverify();
    const checked = harness({ allowlist: listOf(...emails), turnstile: verify.settings });
    const other = freshIp();
    for (const [i, email] of emails.entries()) {
      if (i % 3 === 0) nextMinute();
      expect((await codeRequest(checked, email, other, PASSING_TOKEN)).status).toBe(200);
    }
    expect(verify.calls).toHaveLength(12);
    for (const [i, email] of emails.slice(0, 6).entries()) {
      if (i % 3 === 0) nextMinute();
      const otp = await requestCode(h, email);
      expect((await call(h, SIGN_IN, { body: { email, otp }, ip })).status).toBe(200);
    }
  });

  it("logs each refusal by a fixed reason, never the address, the IP, or the token", async () => {
    const h = harness({ turnstile: siteverify().settings });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const ip = freshIp();
    const email = freshEmail();
    await codeRequest(h, email, ip, "placeholder-failing-token");
    await codeRequest(h, "someone@mailinator.com", ip, PASSING_TOKEN);
    await codeRequest(h, email, ip, PASSING_TOKEN);
    // Better Auth's own limit: the 4th code request in a minute from one IP.
    expect((await codeRequest(h, freshEmail(), ip, PASSING_TOKEN)).status).toBe(429);
    const limited = freshIp();
    for (let i = 0; i < 11; i++) {
      nextMinute();
      await codeRequest(h, freshEmail(), limited, PASSING_TOKEN);
    }
    // An address's own limits: the 6th code request for one address in 15 minutes.
    const busy = freshEmail();
    for (let i = 0; i < 6; i++) {
      nextMinute();
      await codeRequest(h, busy, freshIp(), PASSING_TOKEN);
    }
    const logged = errors.mock.calls.map((call) => String(call[0]));
    for (const reason of [
      "open sign-up screening refused: human check failed",
      "open sign-up screening refused: disposable address",
      "refused: Better Auth's per-IP limit",
      "open sign-up screening refused: code-request per-IP limit",
      "auth route /email-otp/send-verification-otp refused: per-address limit",
    ]) {
      expect(logged.some((line) => line.includes(reason))).toBe(true);
    }
    const all = JSON.stringify(errors.mock.calls);
    for (const secret of [
      email,
      busy,
      "mailinator",
      ip,
      limited,
      "placeholder-failing-token",
      PASSING_TOKEN,
    ]) {
      expect(all).not.toContain(secret);
    }
  });

  it("stores no IP address", async () => {
    const h = harness();
    const ip = "203.0.113.77";
    await codeRequest(h, freshEmail(), ip);
    const rows = JSON.stringify(
      (await db().prepare("SELECT * FROM auth_rate_limits").all()).results,
    );
    expect(rows).not.toContain("203.0.113");
  });
});
