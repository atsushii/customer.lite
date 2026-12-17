// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  call,
  cookieHeader,
  freshEmail,
  harness,
  listOf,
  newHarnessState,
  signInOptions,
  signInWithCode,
} from "./harness";
import type { StatementHook } from "./control-plane";

// Every statement is a round trip, on D1 to the database's region, about 200 ms from a
// far edge, and the dashboard reads the session on every page and every API call. So
// each read costs a fixed number of statements: the session and its user in one, and
// on the dashboard's read the per-IP limit's one.

/** One statement that reads a session together with its user, however Better Auth words it. */
const SESSION_WITH_USER = /^select .*"sessions".* join "users"/i;

/** A hook for the control plane's database, recording the SQL of every statement run on it. */
function recording() {
  const statements: string[] = [];
  const hook: StatementHook = (query) => void statements.push(query.replace(/\s+/g, " ").trim());
  return { hook, statements };
}

/**
 * A signed-in cookie, and an adapter over a recording binding that has initialized
 * and served one read: Better Auth checks the tables' schema once per instance, on its
 * first call, not on every read.
 */
async function signedIn(mode: "open" | "list" | "removed") {
  const email = freshEmail();
  const allowlist = mode === "open" ? ({ mode: "open" } as const) : listOf(email);
  const cookie = cookieHeader(await signInWithCode(harness({ allowlist }), email));
  const { hook, statements } = recording();
  const h = harness({ ...signInOptions(newHarnessState(), hook), allowlist });
  await h.signIn.initialized;
  await h.signIn.sessionVerifier.verify(cookie);
  statements.length = 0;
  if (mode !== "removed") return { h, cookie, statements };
  // The same database, read by an installation whose list no longer has the address.
  const removed = harness({ ...signInOptions(newHarnessState(), hook), allowlist: listOf() });
  await removed.signIn.initialized;
  // Any cookie runs Better Auth's one-time schema check; this one names no session.
  await removed.signIn.sessionVerifier.verify("__Host-cl_session=warm-up");
  statements.length = 0;
  return { h: removed, cookie, statements };
}

describe.each(["open", "list"] as const)("with the %s allowlist, a session read", (mode) => {
  it("on the dashboard's get-session is the per-IP limit and one read of the session with its user", async () => {
    const { h, cookie, statements } = await signedIn(mode);
    const read = await call(h, "/api/auth/get-session", { cookie });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ user: { id: expect.any(String) } });
    expect(statements).toEqual([
      expect.stringMatching(/^INSERT INTO auth_rate_limits /),
      expect.stringMatching(SESSION_WITH_USER),
    ]);
  });

  it("behind the API is one read of the session with its user", async () => {
    const { h, cookie, statements } = await signedIn(mode);
    expect(await h.signIn.sessionVerifier.verify(cookie)).toEqual({
      userId: expect.any(String),
      signInMethod: "email_code",
    });
    expect(statements).toEqual([expect.stringMatching(SESSION_WITH_USER)]);
  });
});

describe("a removed address's session read", () => {
  it("on get-session is the per-IP limit and one read, never a second read, before the deletion", async () => {
    const { h, cookie, statements } = await signedIn("removed");
    const read = await call(h, "/api/auth/get-session", { cookie });
    expect(await read.json()).toBeNull();
    expect(statements.slice(0, 2)).toEqual([
      expect.stringMatching(/^INSERT INTO auth_rate_limits /),
      expect.stringMatching(SESSION_WITH_USER),
    ]);
    expect(statements.filter((s) => SESSION_WITH_USER.test(s))).toHaveLength(1);
    // However Better Auth deletes them (email-codes.test.ts checks none is left).
    expect(statements.slice(2).every((s) => /"sessions"/.test(s))).toBe(true);
  });
});
