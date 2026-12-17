// SPDX-License-Identifier: AGPL-3.0-only
import { StoreBusyError, temporarilyUnavailableBody } from "@customer-lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StatementHook } from "../control-plane";
import { call, cookieHeader, freshEmail, harness, requestCode, signInWithCode } from "../harness";

// On Postgres, Better Auth's own statements run one at a time at the connection's SERIALIZABLE
// default, outside the control plane's transaction runner (ADR 0079, decisions 15 and 22). One
// that fails to serialize runs again; the third failure is `StoreBusyError`, answered as REST and
// MCP answer it, never with the database's error.

afterEach(() => vi.restoreAllMocks());

/** Postgres's serialization failure, as `pg` raises it, with a message no answer may carry. */
const serializationFailure = () =>
  Object.assign(new Error("could not serialize access due to read/write dependencies"), {
    code: "40001",
  });

/** A hook that fails the statements matching `pattern` to serialize, `times` times; counts tries. */
function failingToSerialize(pattern: RegExp, times = Infinity) {
  const tries = { n: 0 };
  const hook: StatementHook = (query) => {
    if (!pattern.test(query)) return;
    tries.n += 1;
    if (tries.n <= times) throw serializationFailure();
  };
  return { hook, tries };
}

describe("a Better Auth write that fails to serialize", () => {
  it("runs again, and the sign-in succeeds", async () => {
    const { hook, tries } = failingToSerialize(/^insert into "sessions"/i, 2);
    const h = harness({}, hook);
    const response = await signInWithCode(h, freshEmail());
    expect(response.status).toBe(200);
    expect(tries.n).toBe(3);
  });

  it("answers 503 with Retry-After after the third failure, carrying nothing of the database's error", async () => {
    const { hook, tries } = failingToSerialize(/^insert into "sessions"/i);
    const h = harness({}, hook);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const email = freshEmail();
    const otp = await requestCode(h, email);
    const response = await call(h, "/api/auth/sign-in/email-otp", { body: { email, otp } });
    expect(tries.n).toBe(3);
    expect(response.status).toBe(503);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual(temporarilyUnavailableBody);
    expect(body).not.toMatch(/40001|serialize/);
    const logged = errors.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("answered temporarily_unavailable: StoreBusyError");
    expect(logged).not.toMatch(/40001|serialize/);
  });

  it("in a session read, rejects the verifier with StoreBusyError and answers get-session 503", async () => {
    const email = freshEmail();
    const cookie = cookieHeader(await signInWithCode(harness(), email));
    const { hook } = failingToSerialize(/^select .* from "sessions"/i);
    const h = harness({}, hook);
    await h.signIn.initialized;
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Better Auth turns the read's error into its own 500, keeping it as the cause.
    await expect(h.signIn.sessionVerifier.verify(cookie)).rejects.toBeInstanceOf(StoreBusyError);
    const read = await call(h, "/api/auth/get-session", { cookie });
    expect(read.status).toBe(503);
    expect(await read.json()).toEqual(temporarilyUnavailableBody);
  });

  it("in the rate limiter's upsert, runs again", async () => {
    const { hook, tries } = failingToSerialize(/^\s*insert into auth_rate_limits/i, 1);
    const h = harness({}, hook);
    expect(await requestCode(h, freshEmail())).toMatch(/^\d{6}$/);
    // The failed upsert, its second try, and the request's other limits' upserts.
    expect(tries.n).toBeGreaterThan(2);
  });
});
