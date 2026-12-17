// SPDX-License-Identifier: AGPL-3.0-only
import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness, ORIGIN } from "./harness";

// What `auth.api.getSession` throws next instead of reading the session; null reads it.
const sessionRead = vi.hoisted(() => ({ throws: null as unknown }));
vi.mock("../src/better-auth", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/better-auth")>();
  return {
    ...original,
    createBetterAuth: (...args: Parameters<typeof original.createBetterAuth>) => {
      const auth = original.createBetterAuth(...args);
      const getSession = auth.api.getSession;
      auth.api.getSession = ((...call: Parameters<typeof getSession>) => {
        if (sessionRead.throws !== null) throw sessionRead.throws;
        return getSession(...call);
      }) as typeof getSession;
      return auth;
    },
  };
});

afterEach(() => {
  sessionRead.throws = null;
  vi.restoreAllMocks();
});

const COOKIE = "__Host-cl_session=anything";

/** The verifier's answer when the session read throws `error`, and what it logged. */
async function verifyThrowing(error: unknown) {
  const { signIn } = harness();
  await signIn.initialized;
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  sessionRead.throws = error;
  const verified = await signIn.sessionVerifier.verify(COOKIE).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { verified, logged: errors.mock.calls };
}

describe("the session verifier, when Better Auth refuses the session read", () => {
  it("reads a 401 as no session, and logs its status and code", async () => {
    const { verified, logged } = await verifyThrowing(
      APIError.from("UNAUTHORIZED", {
        code: "FAILED_TO_GET_SESSION",
        message: "Failed to get session",
      }),
    );
    expect(verified).toEqual({ value: null });
    expect(logged).toEqual([["session read threw APIError 401 FAILED_TO_GET_SESSION"]]);
  });

  it("reads a 429 as rate limited, with its Retry-After, and logs its status and code only", async () => {
    const { verified, logged } = await verifyThrowing(
      new APIError(
        "TOO_MANY_REQUESTS",
        { code: "RATE_LIMITED", message: `too many for ann@example.com from ${ORIGIN}` },
        { "Retry-After": "42" },
      ),
    );
    expect(verified).toEqual({ value: { rateLimited: { retryAfterSeconds: 42 } } });
    expect(logged).toEqual([["session read threw APIError 429 RATE_LIMITED"]]);
  });

  it("reads a 429 without a usable Retry-After as rate limited, with no wait", async () => {
    const { verified } = await verifyThrowing(new APIError(429, undefined, { "retry-after": "x" }));
    expect(verified).toEqual({ value: { rateLimited: { retryAfterSeconds: null } } });
  });

  it.each([
    [
      "another refusal",
      new APIError("FORBIDDEN", { code: "ann@example.com", message: "refused ann@example.com" }),
      "session read threw APIError 403",
    ],
    [
      "a server error",
      new APIError("INTERNAL_SERVER_ERROR", {
        code: "FAILED_TO_GET_SESSION",
        message: `failed for ann@example.com from ${ORIGIN}`,
      }),
      "session read threw APIError 500 FAILED_TO_GET_SESSION",
    ],
  ])(
    "rejects %s with an error that names only its status and code, for the surface to log",
    async (_, refusal, message) => {
      const { verified, logged } = await verifyThrowing(refusal);
      expect(verified).toEqual({ error: new Error(message) });
      expect(logged).toEqual([]);
    },
  );

  it("passes any other error on as it is", async () => {
    const thrown = new TypeError("not a refusal");
    const { verified, logged } = await verifyThrowing(thrown);
    expect(verified).toEqual({ error: thrown });
    expect(logged).toEqual([]);
  });
});
