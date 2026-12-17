// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createBetterAuth } from "../src/better-auth";
import { controlPlane } from "./control-plane";
import {
  call,
  cookieHeader,
  DAY,
  db,
  freshEmail,
  newHarnessState,
  signInOptions,
  signInWithCode,
  harness,
  userIdOf,
} from "./harness";

// Better Auth reads back the booleans and dates it wrote, in each database's own types: 1 and ISO
// 8601 text on D1, `boolean` and `timestamptz` on Postgres (ADR 0079, decision 22).

describe("a boolean and a date column", () => {
  it("round-trip through Better Auth", async () => {
    const email = freshEmail("types");
    const before = Date.now();
    const h = harness();
    const signedIn = await signInWithCode(h, email);
    expect(signedIn.status).toBe(200);
    const userId = await userIdOf(email);

    // As stored, in the database's own type.
    const row = await db()
      .prepare("SELECT email_verified, created_at FROM users WHERE id = ?")
      .bind(userId)
      .first<{ email_verified: unknown; created_at: unknown }>();
    expect(row!.email_verified).toBe(controlPlane().bool(true));
    if (controlPlane().dialect === "postgres") expect(row!.created_at).toBeInstanceOf(Date);

    // As Better Auth reads it back.
    const context = await createBetterAuth(signInOptions(newHarnessState())).$context;
    const user = await context.internalAdapter.findUserById(userId);
    expect(user!.emailVerified).toBe(true);
    expect(user!.createdAt).toBeInstanceOf(Date);
    expect(user!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(user!.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);

    // A date Better Auth compares: the session it wrote reads as live, and ends 7 days on.
    const read = await call(h, "/api/auth/get-session", { cookie: cookieHeader(signedIn) });
    const { session } = (await read.json()) as { session: { expiresAt: string } };
    const expiresAt = new Date(session.expiresAt).getTime();
    expect(expiresAt).toBeGreaterThan(before + 7 * DAY - 60_000);
    expect(expiresAt).toBeLessThan(Date.now() + 7 * DAY + 60_000);
  });
});
