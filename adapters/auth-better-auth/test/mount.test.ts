// SPDX-License-Identifier: AGPL-3.0-only
import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBetterAuth } from "../src/better-auth";
import { AUTH_ROUTES } from "../src/index";
import {
  call,
  cookieHeader,
  freshEmail,
  harness,
  ORIGIN,
  requestCode,
  failingStatements,
  listOf,
  newHarnessState,
  signInOptions,
  signInWithCode,
} from "./harness";

afterEach(() => vi.restoreAllMocks());

/** Every endpoint Better Auth serves with this configuration, as `METHOD /path`. */
function betterAuthEndpoints(): string[] {
  const auth = createBetterAuth(signInOptions(newHarnessState()));
  return Object.values(
    auth.api as Record<string, { path?: string; options?: { method?: unknown } }>,
  )
    .filter((endpoint) => typeof endpoint.path === "string")
    .flatMap((endpoint) => {
      const method = endpoint.options?.method;
      const methods = Array.isArray(method) ? method : [method === "*" ? "POST" : method];
      // The callback serves every provider; Google is the one configured.
      const path = endpoint.path!.replace("/callback/:id", "/callback/google");
      return methods.map((m) => `${String(m)} ${path}`);
    });
}

const listed = new Set(AUTH_ROUTES.map((r) => `${r.method} ${r.path}`));

describe("the route table", () => {
  it("is what the mount forwards: every other Better Auth endpoint answers 404", async () => {
    const h = harness();
    const cookie = cookieHeader(await signInWithCode(h, freshEmail()));
    const unlisted = betterAuthEndpoints().filter((e) => !listed.has(e));
    // Email and password, account and session management, user update and deletion, the
    // server-only OTP endpoints: the configuration enables them, the mount does not serve them.
    expect(unlisted).toEqual(
      expect.arrayContaining([
        "POST /email-otp/check-verification-otp",
        "POST /email-otp/verify-email",
        "POST /update-user",
        "POST /delete-user",
        "GET /list-sessions",
        "POST /revoke-sessions",
        "GET /list-accounts",
        "POST /link-social",
      ]),
    );
    for (const endpoint of unlisted) {
      const [method, path] = endpoint.split(" ") as [string, string];
      const response = await call(h, `/api/auth${path}`, {
        method,
        cookie,
        ...(method === "GET" ? {} : { body: {} }),
      });
      expect([endpoint, response.status]).toEqual([endpoint, 404]);
    }
  });

  it("names only endpoints Better Auth serves, and each reaches it", async () => {
    const endpoints = new Set(betterAuthEndpoints());
    for (const route of listed) expect(endpoints.has(route), route).toBe(true);
    const h = harness();
    for (const { method, path } of AUTH_ROUTES) {
      const response = await call(h, `/api/auth${path}`, {
        method,
        ...(method === "GET" ? {} : { body: {} }),
      });
      // The bootstrap route answers 404 by design while no BOOTSTRAP_TOKEN is set.
      if (path !== "/bootstrap") expect([path, response.status]).not.toEqual([path, 404]);
    }
  });

  it("answers 404 to a listed path with another method, and to unknown paths", async () => {
    const h = harness();
    expect((await call(h, "/api/auth/get-session", { method: "POST", body: {} })).status).toBe(404);
    expect((await call(h, "/api/auth/nope")).status).toBe(404);
    expect((await call(h, "/api/auth/error")).status).toBe(404);
  });
});

describe("the client IP", () => {
  it("refuses an auth request without one, naming CLIENT_IP_HEADER and TRUSTED_PROXIES, before Better Auth", async () => {
    const h = harness();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const ip of [null, "", "unknown", "198.51.100.1, 203.0.113.9"]) {
      const response = await call(h, "/api/auth/email-otp/send-verification-otp", {
        body: { email: freshEmail(), type: "sign-in" },
        ip,
      });
      expect(response.status).toBe(500);
    }
    expect(h.mails).toHaveLength(0);
    expect(errors.mock.calls.flat().join("\n")).toContain("CLIENT_IP_HEADER");
    expect(errors.mock.calls.flat().join("\n")).toContain("TRUSTED_PROXIES");
  });

  it("accepts an IPv6 address", async () => {
    const response = await call(harness(), "/api/auth/get-session", { ip: "2001:db8::1" });
    expect(response.status).toBe(200);
  });
});

describe("APP_ORIGIN", () => {
  it("is compared as an origin, so a trailing slash in the setting changes nothing", async () => {
    const h = harness({ appOrigin: `${ORIGIN}/` });
    const response = await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email: freshEmail(), type: "sign-in" },
    });
    expect(response.status).toBe(200);
    expect(h.mails).toHaveLength(1);
  });
});

describe("CSRF", () => {
  it("refuses a cookie-carrying POST from another Origin or none, and keeps the session", async () => {
    const h = harness();
    const cookie = cookieHeader(await signInWithCode(h, freshEmail()));
    for (const origin of ["https://evil.example", null]) {
      const response = await call(h, "/api/auth/sign-out", { body: {}, cookie, origin });
      expect(response.status).toBe(403);
    }
    expect(await h.signIn.sessionVerifier.verify(cookie)).not.toBeNull();
  });

  it("refuses a code request from another Origin and mails nothing", async () => {
    const h = harness();
    const response = await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email: freshEmail(), type: "sign-in" },
      origin: "https://evil.example",
    });
    expect(response.status).toBe(403);
    expect(h.mails).toHaveLength(0);
  });

  it("refuses a body that is not JSON with 415", async () => {
    const h = harness();
    const response = await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email: freshEmail(), type: "sign-in" },
      contentType: "application/x-www-form-urlencoded",
    });
    expect(response.status).toBe(415);
    expect(h.mails).toHaveLength(0);
  });
});

/** Every key of a JSON value, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

describe("tokens", () => {
  it("leave no forwarded response, errors included", async () => {
    const h = harness();
    const email = freshEmail();
    const bodies: Array<[string, unknown]> = [];
    const record = async (label: string, response: Response) => {
      const text = await response.clone().text();
      bodies.push([label, text === "" ? null : JSON.parse(text)]);
      return response;
    };
    const otp = await requestCode(h, email);
    await record(
      "wrong code",
      await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp: "x" } }),
    );
    const signedIn = await record(
      "sign-in",
      await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp } }),
    );
    const cookie = cookieHeader(signedIn);
    await record("session read", await call(h, "/api/auth/get-session", { cookie }));
    await record("signed-out read", await call(h, "/api/auth/get-session"));
    await record(
      "social start",
      await call(h, "/api/auth/sign-in/social", { body: { provider: "google", callbackURL: "/" } }),
    );
    await record("bad social start", await call(h, "/api/auth/sign-in/social", { body: {} }));
    await record("bootstrap", await call(h, "/api/auth/bootstrap", { body: {} }));
    await record("sign-out", await call(h, "/api/auth/sign-out", { body: {}, cookie }));

    for (const [label, body] of bodies) expect(keysOf(body), label).not.toContain("token");
    // What the mount strips is there: Better Auth's own session read carries the token.
    const fresh = cookieHeader(await signInWithCode(h, freshEmail()));
    const raw = await createBetterAuth(signInOptions(newHarnessState())).handler(
      new Request(`${ORIGIN}/api/auth/get-session`, {
        headers: { cookie: fresh, "cf-connecting-ip": "198.51.100.200" },
      }),
    );
    expect(keysOf(await raw.json())).toContain("token");
    // What was stripped was there: Better Auth puts the session token in both bodies.
    expect(keysOf(bodies.find(([l]) => l === "session read")![1])).toContain("expiresAt");
    expect(keysOf(bodies.find(([l]) => l === "sign-in")![1])).toContain("user");
  });
});

describe("an unexpected error", () => {
  it("in the session read's revocation answers 500 and logs the route and the name only", async () => {
    const email = freshEmail();
    const cookie = cookieHeader(await signInWithCode(harness({ allowlist: listOf(email) }), email));
    const { hook } = failingStatements(/^delete from "sessions"/i);
    const h = harness({
      ...signInOptions(newHarnessState(), hook),
      allowlist: listOf(freshEmail()),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(h, "/api/auth/get-session", { cookie });
    expect(response.status).toBe(500);
    expect(errors.mock.calls).toEqual([["auth route /get-session threw Error"]]);
  });

  it("answers 500 and logs the route and the error's name only", async () => {
    const h = harness({
      rateLimits: {
        consume: async () => {
          throw new TypeError(`cannot count ann@example.com from ${ORIGIN}`);
        },
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email: freshEmail(), type: "sign-in" },
    });
    expect(response.status).toBe(500);
    expect(errors.mock.calls).toEqual([
      ["auth route /email-otp/send-verification-otp threw TypeError"],
    ]);
  });
});

describe("a server error Better Auth's handler answers itself", () => {
  it("is logged with the route, the status, and the code it answered with", async () => {
    const email = freshEmail();
    const cookie = cookieHeader(await signInWithCode(harness(), email));
    const { hook } = failingStatements(/^select .* from "sessions"/i);
    const h = harness({ ...signInOptions(newHarnessState(), hook) });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(h, "/api/auth/get-session", { cookie });
    expect(response.status).toBe(500);
    expect(errors.mock.calls).toContainEqual([
      "auth route /get-session answered 500 FAILED_TO_GET_SESSION",
    ]);
    expect(errors.mock.calls.flat().join("\n")).not.toContain(email);
  });
});

describe("a Better Auth refusal that leaves the handler", () => {
  /** A harness whose rate-limit store throws `error`: Better Auth's limiter runs outside its handler's catch. */
  const throwing = (error: unknown) =>
    harness({
      rateLimits: {
        consume: async () => {
          throw error;
        },
      },
    });
  const sendCode = (h: ReturnType<typeof harness>) =>
    call(h, "/api/auth/email-otp/send-verification-otp", {
      body: { email: freshEmail(), type: "sign-in" },
    });

  it("answers with its own status, a fixed message, and Retry-After when it is a 429", async () => {
    const h = throwing(
      new APIError(
        "TOO_MANY_REQUESTS",
        { code: "RATE_LIMITED", message: `too many for ann@example.com from ${ORIGIN}` },
        { "Retry-After": "42" },
      ),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await sendCode(h);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("cache-control")).toBe("no-store");
    // As Better Auth's handler answers a refusal it returns.
    expect(await response.json()).toEqual({ code: "RATE_LIMITED", message: "too many requests" });
  });

  it("answers 401 to an unauthorized one, without Retry-After", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await sendCode(
      throwing(APIError.from("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "Unauthorized" })),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).toEqual({ code: "UNAUTHORIZED", message: "unauthorized" });
  });

  it("answers one built from a bare status code with that status, a fixed code, and Retry-After of at least 1", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await sendCode(throwing(new APIError(429, undefined, { "retry-after": "0" })));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual({ code: "REFUSED", message: "refused" });
  });

  it("answers 500 to one whose status is not a number, and logs it without one", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const odd = Object.assign(new APIError("BAD_REQUEST"), { statusCode: "ann@example.com" });
    const response = await sendCode(throwing(odd));
    expect(response.status).toBe(500);
    expect(errors.mock.calls).toEqual([
      ["auth route /email-otp/send-verification-otp threw APIError with no status"],
    ]);
  });

  it("answers 500 to an internal one, as to any unexpected error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await sendCode(
      throwing(new APIError("INTERNAL_SERVER_ERROR", { code: "FAILED", message: "boom" })),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "internal error" },
    });
  });

  it("answers and logs its status and code, and never its message or a code that is not a constant", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = await sendCode(
      throwing(
        new APIError("FORBIDDEN", {
          code: "ann@example.com",
          message: `refused ann@example.com from ${ORIGIN}`,
        }),
      ),
    );
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ code: "FORBIDDEN", message: "forbidden" });
    await sendCode(throwing(new APIError("TOO_MANY_REQUESTS", { code: "RATE_LIMITED" })));
    expect(errors.mock.calls).toEqual([
      ["auth route /email-otp/send-verification-otp threw APIError 403"],
      ["auth route /email-otp/send-verification-otp threw APIError 429 RATE_LIMITED"],
    ]);
  });

  it("from a failed session read names FAILED_TO_GET_SESSION, never the address", async () => {
    const email = freshEmail();
    const cookie = cookieHeader(await signInWithCode(harness({ allowlist: listOf(email) }), email));
    // Better Auth wraps the failed read in an APIError, which the handler answers itself.
    const { hook } = failingStatements(/^select .* from "sessions"/i);
    const h = harness({
      ...signInOptions(newHarnessState(), hook),
      allowlist: listOf(email),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(h, "/api/auth/get-session", { cookie });
    expect(response.status).toBe(500);
    expect(errors.mock.calls).toContainEqual([
      "auth route /get-session answered 500 FAILED_TO_GET_SESSION",
    ]);
    expect(errors.mock.calls.flat().join("\n")).not.toContain(email);
  });

  it("from a failed session read behind the API rejects naming FAILED_TO_GET_SESSION, never the address", async () => {
    const email = freshEmail();
    const cookie = cookieHeader(await signInWithCode(harness({ allowlist: listOf(email) }), email));
    const { hook } = failingStatements(/^select .* from "sessions"/i);
    const h = harness({
      ...signInOptions(newHarnessState(), hook),
      allowlist: listOf(email),
    });
    const rejection = await h.signIn.sessionVerifier.verify(cookie).catch((e: Error) => e);
    expect(rejection).toEqual(new Error("session read threw APIError 500 FAILED_TO_GET_SESSION"));
  });
});
