// SPDX-License-Identifier: AGPL-3.0-only
import type { GenericEndpointContext } from "@better-auth/core";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";

// Every call into Better Auth's internals in one place (ADR 0040): an upgrade
// that changes them changes this file, and the tests that reach each.

type Context = GenericEndpointContext["context"];

/** The part of Better Auth's context these calls use, whatever the options it was built with. */
interface AuthContext {
  internalAdapter: Pick<Context["internalAdapter"], "findUserById" | "deleteUser">;
  adapter: Pick<Context["adapter"], "deleteMany">;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Creates a session for the user and sets its cookie on the endpoint's response. */
export async function startSession(ctx: GenericEndpointContext, user: AuthUser): Promise<void> {
  const session = await ctx.context.internalAdapter.createSession(user.id);
  await setSessionCookie(ctx, { session, user });
}

/**
 * The user of the session that `/get-session` found, in an `after` hook of that endpoint;
 * null when it found none. The endpoint leaves it on `ctx.context.session` when it reads the
 * row; with no cookie cache (better-auth.ts) it reads the row on every call.
 */
export function sessionReadUser(ctx: GenericEndpointContext): AuthUser | null {
  return (ctx.context.session?.user as AuthUser | undefined) ?? null;
}

/**
 * In an `after` hook of `/get-session`: deletes every session of the user and answers
 * signed out, the cookie cleared. The clearing cookie replaces any the read set, such as
 * a renewal's (email-codes.test.ts).
 */
export async function endEverySessionInRead(ctx: GenericEndpointContext, userId: string) {
  await ctx.context.internalAdapter.deleteUserSessions(userId);
  // No later hook of this read sees the session as signed in.
  ctx.context.session = null;
  deleteSessionCookie(ctx);
  return ctx.json(null);
}

export async function findUserEmail(context: AuthContext, userId: string): Promise<string | null> {
  return (await context.internalAdapter.findUserById(userId))?.email ?? null;
}

export function deleteUser(context: AuthContext, userId: string): Promise<void> {
  return context.internalAdapter.deleteUser(userId);
}

/** Deletes the sessions and verifications that expired before `now`. */
export async function deleteExpiredSessionsAndVerifications(
  context: AuthContext,
  now: Date,
): Promise<void> {
  const expired = [{ field: "expiresAt", operator: "lt" as const, value: now }];
  await context.adapter.deleteMany({ model: "session", where: expired });
  await context.adapter.deleteMany({ model: "verification", where: expired });
}
