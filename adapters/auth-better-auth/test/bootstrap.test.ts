// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignIn } from "../src/index";
import {
  call,
  cookieHeader,
  db,
  failingStatements,
  freshEmail,
  harness,
  listOf,
  sessionCookieOf,
  newHarnessState,
  signInOptions,
} from "./harness";
import { controlPlane } from "./control-plane";

afterEach(() => vi.restoreAllMocks());

// sha256Hex as the route calls it, to see whether it hashes a presented token.
const hashing = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@customer-lite/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@customer-lite/core")>();
  return {
    ...core,
    sha256Hex: (value: string) => {
      hashing.calls += 1;
      return core.sha256Hex(value);
    },
  };
});

// BOOTSTRAP_TOKEN (ADR 0040): the first user and session of a self-hosted
// installation, before mail works, and nothing once a user exists.

const TOKEN = "cl_boot_placeholder_token_0123456789abcdefghij";

// The control plane of this file starts without users.
beforeEach(async () => {
  await db().batch([
    db().prepare("DELETE FROM sessions"),
    db().prepare("DELETE FROM memberships"),
    db().prepare("DELETE FROM users"),
  ]);
});

const counts = async () => ({
  users: (await db().prepare("SELECT count(*) AS n FROM users").first<{ n: number }>())!.n,
  sessions: (await db().prepare("SELECT count(*) AS n FROM sessions").first<{ n: number }>())!.n,
});

describe("the bootstrap route", () => {
  it("creates the first user, verified, and signs them in, recording the bootstrap as the session's method", async () => {
    const email = freshEmail("admin");
    const h = harness({ allowlist: listOf(email), bootstrapToken: TOKEN });
    const r = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(r.status).toBe(200);
    const verified = await h.signIn.sessionVerifier.verify(cookieHeader(r));
    const user = await db()
      .prepare("SELECT id, email, email_verified FROM users")
      .first<{ id: string; email: string; email_verified: unknown }>();
    expect(user).toMatchObject({ email, email_verified: controlPlane().bool(true) });
    expect(verified).toEqual({ userId: user!.id, signInMethod: "bootstrap" });
    expect(sessionCookieOf(r)).toMatch(/^__Host-cl_session=/);
    // The row reads back through Better Auth like one it wrote itself.
    const read = await call(h, "/api/auth/get-session", { cookie: cookieHeader(r) });
    expect(await read.json()).toMatchObject({ user: { id: user!.id, email, emailVerified: true } });
  });

  it("runs the sign-in step for the first user, as every sign-in does", async () => {
    const email = freshEmail("admin");
    const seen: string[] = [];
    const h = harness({
      allowlist: listOf(email),
      bootstrapToken: TOKEN,
      onSignIn: async (userId) => void seen.push(userId),
    });
    const r = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(r.status).toBe(200);
    const user = await db().prepare("SELECT id FROM users").first<{ id: string }>();
    expect(seen).toEqual([user!.id]);
  });

  it("lets exactly one of two concurrent requests through", async () => {
    const [a, b] = [freshEmail("a"), freshEmail("b")];
    const h = harness({ allowlist: listOf(a, b), bootstrapToken: TOKEN });
    const responses = await Promise.all([
      call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email: a } }),
      call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email: b } }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await counts()).toEqual({ users: 1, sessions: 1 });
  });

  it("answers the same 404 to a wrong token, an unlisted address, an existing user, or no token", async () => {
    const email = freshEmail("admin");
    const listed = listOf(email);
    const h = harness({ allowlist: listed, bootstrapToken: TOKEN });
    const refusals = [
      await call(h, "/api/auth/bootstrap", { body: { token: `${TOKEN}x`, email } }),
      await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email: freshEmail() } }),
      await call(harness({ allowlist: listed, bootstrapToken: null }), "/api/auth/bootstrap", {
        body: { token: TOKEN, email },
      }),
      await call(
        harness({ allowlist: { mode: "open" }, bootstrapToken: TOKEN }),
        "/api/auth/bootstrap",
        {
          body: { token: TOKEN, email },
        },
      ),
      await call(h, "/api/auth/bootstrap", { body: {} }),
    ];
    expect((await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } })).status).toBe(
      200,
    );
    refusals.push(await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } }));
    const unknownRoute = await call(h, "/api/auth/nope", { body: {} });
    const expected = { status: unknownRoute.status, body: await unknownRoute.text() };
    for (const r of refusals) expect({ status: r.status, body: await r.text() }).toEqual(expected);
    expect(await counts()).toEqual({ users: 1, sessions: 1 });
  });

  it("is rate limited per IP: 3 a minute", async () => {
    const h = harness({ allowlist: listOf(freshEmail()), bootstrapToken: TOKEN });
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const r = await call(h, "/api/auth/bootstrap", {
        body: { token: "cl_boot_wrong", email: freshEmail() },
        ip: "192.0.2.60",
      });
      statuses.push(r.status);
    }
    expect(statuses).toEqual([404, 404, 404, 429]);
  });

  it("removes the user when the session cannot be created, so the token works again", async () => {
    const email = freshEmail("admin");
    const { hook, failing } = failingStatements(/^insert into "sessions"/i);
    const h = harness({
      ...signInOptions(newHarnessState(), hook),
      allowlist: listOf(email),
      bootstrapToken: TOKEN,
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(failed.status).toBe(500);
    expect(errors.mock.calls).toEqual([["auth route /bootstrap threw Error"]]);
    expect(await counts()).toEqual({ users: 0, sessions: 0 });
    failing.on = false;
    const retried = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(retried.status).toBe(200);
    expect(await counts()).toEqual({ users: 1, sessions: 1 });
  });
});

describe("the bootstrap route's failures after the sign-in step", () => {
  it("undoes the step before it removes the user, so the token works again", async () => {
    const email = freshEmail("admin");
    const workspace = `wsp_bootstrap_${crypto.randomUUID().slice(0, 8)}`;
    await db()
      .prepare("INSERT INTO workspaces (id, created_at) VALUES (?, 0)")
      .bind(workspace)
      .run();
    const { hook, failing } = failingStatements(/^insert into "sessions"/i);
    // As the Worker's step does for an installation admin: a membership before the session,
    // which keeps the user row from being deleted until it is undone.
    const membership = (userId: string) =>
      db()
        .prepare(
          "INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', 0)",
        )
        .bind(workspace, userId);
    const undone: string[] = [];
    const h = harness({
      ...signInOptions(newHarnessState(), hook),
      allowlist: listOf(email),
      bootstrapToken: TOKEN,
      onSignIn: async (userId) => void (await membership(userId).run()),
      undoSignIn: async (userId) => {
        undone.push(userId);
        await db().prepare("DELETE FROM memberships WHERE user_id = ?").bind(userId).run();
      },
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(failed.status).toBe(500);
    expect(errors.mock.calls).toEqual([["auth route /bootstrap threw Error"]]);
    expect(undone).toHaveLength(1);
    expect(await counts()).toEqual({ users: 0, sessions: 0 });
    failing.on = false;
    const retried = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(retried.status).toBe(200);
  });
});

describe("the bootstrap route's failures", () => {
  it("logs a failed removal by name and rethrows the session's error", async () => {
    const email = freshEmail("admin");
    const { hook } = failingStatements(/^(insert into "sessions"|delete from "users")/i);
    const h = harness({
      ...signInOptions(newHarnessState(), hook),
      allowlist: listOf(email),
      bootstrapToken: TOKEN,
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } });
    expect(failed.status).toBe(500);
    expect(errors.mock.calls).toEqual([
      ["bootstrap could not remove its user after a failed session: Error"],
      ["auth route /bootstrap threw Error"],
    ]);
    expect(await counts()).toEqual({ users: 1, sessions: 0 });
  });

  it("hashes no presented token longer than a BOOTSTRAP_TOKEN can be", async () => {
    const email = freshEmail("admin");
    const h = harness({ allowlist: listOf(email), bootstrapToken: TOKEN });
    hashing.calls = 0;
    const response = await call(h, "/api/auth/bootstrap", {
      body: { token: `cl_boot_${"a".repeat(129)}`, email },
    });
    expect(response.status).toBe(404);
    expect(hashing.calls).toBe(0);
  });
});

describe("BOOTSTRAP_TOKEN", () => {
  const options = () => signInOptions(newHarnessState());

  it.each([
    "cl_boot_short",
    `cl_op_${"a".repeat(40)}`,
    `cl_boot_${"a".repeat(129)}`,
    `cl_boot_${"a".repeat(31)}!`,
  ])(
    "is refused when built unless it is cl_boot_ and 32 to 128 letters, digits, _ or -: %s",
    (token) => {
      expect(() => createSignIn({ ...options(), bootstrapToken: token })).toThrow(
        "BOOTSTRAP_TOKEN must be cl_boot_ and 32 to 128 letters, digits, _ or -",
      );
    },
  );

  it("is accepted at 32 and at 128 characters", () => {
    for (const length of [32, 128]) {
      expect(() =>
        createSignIn({ ...options(), bootstrapToken: `cl_boot_${"a".repeat(length)}` }),
      ).not.toThrow();
    }
  });

  it("is accepted on SQLite and on Postgres (ADR 0079, decision 22)", () => {
    for (const dialect of ["sqlite", "postgres"] as const) {
      expect(() => createSignIn({ ...options(), dialect, bootstrapToken: TOKEN })).not.toThrow();
    }
  });
});
