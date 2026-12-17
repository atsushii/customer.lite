// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { AuthError, createAuthClient, type AuthClientOptions } from "../src/index";

// The auth module pins the route contract of ADR 0040: each call's method,
// path, headers, credentials, and JSON body, and how it reads the answers.

interface Sent {
  url: string;
  init: RequestInit;
}

function stubFetch(
  status: number,
  body: unknown,
  sent: Sent[] = [],
  headers: Record<string, string> = {},
): typeof fetch {
  return async (url, init) => {
    sent.push({ url: String(url), init: init ?? {} });
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  };
}

function auth(fetchStub: typeof fetch, options: AuthClientOptions = {}) {
  return createAuthClient({ fetch: fetchStub, ...options });
}

const signedInUser = {
  id: "usr_1",
  email: "a@example.test",
  emailVerified: true,
  name: "",
  image: null,
};
/** As the server sends it, with fields the module leaves out. */
const user = {
  ...signedInUser,
  createdAt: "2026-11-18T00:00:00.000Z",
  updatedAt: "2026-11-18T00:00:00.000Z",
};

function expectPost(sent: Sent, path: string, body: unknown) {
  expect(sent.url).toBe(path);
  expect(sent.init).toMatchObject({
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
  });
  expect(JSON.parse(String(sent.init.body))).toEqual(body);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.unreachable("expected a rejection"),
    (error: unknown) => error,
  );
}

describe("requestCode", () => {
  it("asks for a sign-in code for the address", async () => {
    const sent: Sent[] = [];
    await expect(
      auth(stubFetch(200, { success: true }, sent)).requestCode("a@example.test"),
    ).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
    expectPost(sent[0]!, "/api/auth/email-otp/send-verification-otp", {
      email: "a@example.test",
      type: "sign-in",
    });
  });

  it("sends the Turnstile widget's token when given (ADR 0040)", async () => {
    const sent: Sent[] = [];
    await auth(stubFetch(200, { success: true }, sent)).requestCode("a@example.test", "tok");
    expectPost(sent[0]!, "/api/auth/email-otp/send-verification-otp", {
      email: "a@example.test",
      type: "sign-in",
      turnstileToken: "tok",
    });
  });

  it.each([
    [403, "HUMAN_CHECK_FAILED", "human_check_failed"],
    [403, "DISPOSABLE_EMAIL", "disposable_email"],
    [503, "HUMAN_CHECK_UNAVAILABLE", "unexpected"],
  ])("throws a %i %s answer as an AuthError %s", async (status, routeCode, code) => {
    const error = await rejection(
      auth(stubFetch(status, { code: routeCode, message: "refused" })).requestCode(
        "a@example.test",
      ),
    );
    expect(error).toMatchObject({ status, code });
  });

  it("prefixes the base URL", async () => {
    const sent: Sent[] = [];
    await auth(stubFetch(200, { success: true }, sent), {
      baseUrl: "https://app.test",
    }).requestCode("a@example.test");
    expect(sent[0]!.url).toBe("https://app.test/api/auth/email-otp/send-verification-otp");
  });

  it.each([[{}], [""], ["<html>ok</html>"]])(
    "accepts any 2xx answer, whatever its body (%j)",
    async (body) => {
      await expect(
        auth(stubFetch(200, body)).requestCode("a@example.test"),
      ).resolves.toBeUndefined();
    },
  );
});

describe("verifyCode", () => {
  it("signs in with the code and returns the user", async () => {
    const sent: Sent[] = [];
    const result = await auth(stubFetch(200, { user, redirect: false }, sent)).verifyCode(
      "a@example.test",
      "123456",
    );
    expect(result).toEqual(signedInUser);
    expectPost(sent[0]!, "/api/auth/sign-in/email-otp", {
      email: "a@example.test",
      otp: "123456",
    });
  });

  it("sends the Terms version the user agreed to when given (ADR 0071)", async () => {
    const sent: Sent[] = [];
    await auth(stubFetch(200, { user }, sent)).verifyCode("a@example.test", "123456", "2026-12-01");
    expectPost(sent[0]!, "/api/auth/sign-in/email-otp", {
      email: "a@example.test",
      otp: "123456",
      acceptedTermsVersion: "2026-12-01",
    });
  });

  it.each([
    [400, "INVALID_OTP", "invalid_code"],
    [400, "OTP_EXPIRED", "code_expired"],
    [403, "TOO_MANY_ATTEMPTS", "too_many_attempts"],
    [403, "TERMS_NOT_ACCEPTED", "terms_not_accepted"],
    [400, "SOMETHING_ELSE", "unexpected"],
    [400, "constructor", "unexpected"],
  ])("throws a %i %s answer as an AuthError %s", async (status, routeCode, code) => {
    const error = await rejection(
      auth(stubFetch(status, { code: routeCode, message: "refused" })).verifyCode(
        "a@example.test",
        "1",
      ),
    );
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status, code, message: "refused" });
  });

  it("throws a per-IP rate-limited answer, which names no code, as rate_limited", async () => {
    const error = await rejection(
      auth(stubFetch(429, { message: "Too many requests." })).verifyCode("a@example.test", "1"),
    );
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "Too many requests.",
    });
  });

  it("throws a per-address rate-limited answer, which has an empty body, as rate_limited", async () => {
    const error = await rejection(auth(stubFetch(429, "")).verifyCode("a@example.test", "1"));
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status: 429, code: "rate_limited" });
  });

  it("throws a 2xx answer without a user as an AuthError", async () => {
    const error = await rejection(
      auth(stubFetch(200, { success: true })).verifyCode("a@example.test", "1"),
    );
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status: 200, code: "unexpected" });
  });
});

describe("startGoogle", () => {
  it("returns the URL to send the browser to", async () => {
    const sent: Sent[] = [];
    const url = await auth(
      stubFetch(200, { url: "https://accounts.example.test/o/oauth2/auth", redirect: true }, sent),
    ).startGoogle({ callbackURL: "/" });
    expect(url).toBe("https://accounts.example.test/o/oauth2/auth");
    expectPost(sent[0]!, "/api/auth/sign-in/social", { provider: "google", callbackURL: "/" });
  });

  it("sends the error callback when given", async () => {
    const sent: Sent[] = [];
    await auth(stubFetch(200, { url: "https://g.test", redirect: true }, sent)).startGoogle({
      callbackURL: "/",
      errorCallbackURL: "/sign-in",
    });
    expectPost(sent[0]!, "/api/auth/sign-in/social", {
      provider: "google",
      callbackURL: "/",
      errorCallbackURL: "/sign-in",
    });
  });

  it("sends the Terms version the user agreed to when given (ADR 0071)", async () => {
    const sent: Sent[] = [];
    await auth(stubFetch(200, { url: "https://g.test", redirect: true }, sent)).startGoogle({
      callbackURL: "/",
      acceptedTermsVersion: "2026-12-01",
    });
    expectPost(sent[0]!, "/api/auth/sign-in/social", {
      provider: "google",
      callbackURL: "/",
      acceptedTermsVersion: "2026-12-01",
    });
  });

  it("throws a 2xx answer without a URL as an AuthError", async () => {
    const error = await rejection(auth(stubFetch(200, {})).startGoogle({ callbackURL: "/" }));
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status: 200, code: "unexpected" });
  });

  it.each([["javascript:alert(1)"], ["data:text/html,hi"], ["/relative"], ["not a url"]])(
    "refuses a URL that is not http or https (%s)",
    async (url) => {
      const error = await rejection(
        auth(stubFetch(200, { url, redirect: true })).startGoogle({ callbackURL: "/" }),
      );
      expect(error).toBeInstanceOf(AuthError);
      expect(error).toMatchObject({ status: 200, code: "unexpected" });
    },
  );
});

describe("getSession", () => {
  it("reads the session with a GET and no body", async () => {
    const sent: Sent[] = [];
    const session = await auth(
      stubFetch(
        200,
        {
          session: {
            id: "ses_1",
            userId: "usr_1",
            expiresAt: "2026-11-25T00:00:00.000Z",
            createdAt: "2026-11-18T00:00:00.000Z",
          },
          user,
        },
        sent,
      ),
    ).getSession();
    expect(session).toEqual({ user: signedInUser, expiresAt: "2026-11-25T00:00:00.000Z" });
    expect(sent[0]!.url).toBe("/api/auth/get-session");
    expect(sent[0]!.init).toMatchObject({ method: "GET", credentials: "same-origin" });
    expect(sent[0]!.init.body).toBeUndefined();
    expect(sent[0]!.init.headers).toEqual({});
  });

  it("returns null when signed out", async () => {
    await expect(auth(stubFetch(200, null)).getSession()).resolves.toBeNull();
  });

  it("returns null when the server refuses the session as unauthorized", async () => {
    const refused = { code: "FAILED_TO_GET_SESSION", message: "Failed to get session" };
    await expect(auth(stubFetch(401, refused)).getSession()).resolves.toBeNull();
  });

  it("throws a 429 as rate_limited, with the seconds of its Retry-After", async () => {
    const limited = stubFetch(429, { message: "Too many requests." }, [], { "retry-after": "17" });
    const error = await rejection(auth(limited).getSession());
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 17 });
  });

  it.each([
    ["no Retry-After", {}],
    ["a Retry-After that is a date", { "retry-after": "Wed, 25 Nov 2026 00:00:00 GMT" }],
    ["a Retry-After of 0", { "retry-after": "0" }],
  ])("throws a 429 with %s as rate_limited, with no retry time", async (_, headers) => {
    const error = await rejection(auth(stubFetch(429, "", [], headers)).getSession());
    expect(error).toMatchObject({ status: 429, code: "rate_limited", retryAfter: null });
  });

  it("throws a busy store's 503 as temporarily_unavailable, with the seconds of its Retry-After", async () => {
    const body = {
      error: { code: "temporarily_unavailable", message: "the service is busy; try again shortly" },
    };
    const busy = stubFetch(503, body, [], { "retry-after": "1" });
    const error = await rejection(auth(busy).getSession());
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status: 503, code: "temporarily_unavailable", retryAfter: 1 });
  });

  it("throws a server error as unexpected, with its status and no retry time, Retry-After or not", async () => {
    const body = { error: { code: "internal_error", message: "internal error" } };
    const failed = stubFetch(503, body, [], { "retry-after": "30" });
    const error = await rejection(auth(failed).getSession());
    expect(error).toMatchObject({ status: 503, code: "unexpected", retryAfter: null });
  });

  it.each([
    ["no body", ""],
    ["no session", { user }],
    ["no expiry", { session: { id: "ses_1" }, user }],
    ["an expiry that is not a string", { session: { expiresAt: 1 }, user }],
    ["no user", { session: { expiresAt: "2026-11-25T00:00:00.000Z" } }],
    [
      "a user without an id",
      { session: { expiresAt: "2026-11-25T00:00:00.000Z" }, user: { email: "a@example.test" } },
    ],
    ["an array", []],
  ])("throws a 2xx answer with %s as unexpected", async (_, body) => {
    const error = await rejection(auth(stubFetch(200, body)).getSession());
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ status: 200, code: "unexpected" });
  });
});

describe("signOut", () => {
  it("signs out with an empty JSON body", async () => {
    const sent: Sent[] = [];
    await expect(auth(stubFetch(200, { success: true }, sent)).signOut()).resolves.toBeUndefined();
    expectPost(sent[0]!, "/api/auth/sign-out", {});
  });

  it.each([[{}], [""]])("accepts any 2xx answer, whatever its body (%j)", async (body) => {
    await expect(auth(stubFetch(200, body)).signOut()).resolves.toBeUndefined();
  });
});

describe("errors", () => {
  it("reads the message of the mount's envelope; its refusals are unexpected", async () => {
    const error = await rejection(
      auth(
        stubFetch(403, { error: { code: "forbidden", message: "cross-origin request" } }),
      ).signOut(),
    );
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({
      status: 403,
      code: "unexpected",
      message: "cross-origin request",
    });
  });

  it("reports an answer that is not JSON as unexpected", async () => {
    const error = await rejection(auth(stubFetch(502, "<html>Bad gateway</html>")).signOut());
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({
      status: 502,
      code: "unexpected",
      message: "unexpected 502 response",
    });
  });

  it("leaves a network failure as the TypeError fetch throws", async () => {
    const failing: typeof fetch = async () => {
      throw new TypeError("network down");
    };
    await expect(auth(failing).getSession()).rejects.toThrow(TypeError);
  });
});
