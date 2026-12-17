// SPDX-License-Identifier: AGPL-3.0-only
import {
  constantTimeEqual,
  CREDENTIAL_PREFIXES,
  logError,
  normalizeEmail,
  sha256Hex,
} from "@customer-lite/core";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { sql, type Kysely } from "kysely";
import type { Allowlist } from "./allowlist";
import { deleteUser, startSession } from "./internals";
import type { SqlDialect } from "./options";

const TOKEN_PATTERN = new RegExp(`^${CREDENTIAL_PREFIXES.bootstrap}[A-Za-z0-9_-]{32,128}$`);

/** Refuses a `BOOTSTRAP_TOKEN` the route cannot serve, when sign-in is built rather than when it is used. */
export function checkBootstrapToken(token: string | null): void {
  if (token === null) return;
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error(
      `BOOTSTRAP_TOKEN must be ${CREDENTIAL_PREFIXES.bootstrap} and 32 to 128 letters, digits, _ or -`,
    );
  }
}

/**
 * The first user's row, inserted only while `users` is empty, as one statement so concurrent
 * requests cannot both insert: D1 runs it atomically, and Postgres at the connection's
 * SERIALIZABLE default (ADR 0079, decisions 15 and 22), where it fails to serialize instead and
 * runs again, finding the other's user. Dates and the boolean are written as Better Auth writes
 * them on each: ISO 8601 text and 1 on SQLite, `timestamptz` and `true` on Postgres.
 */
function insertFirstUser(dialect: SqlDialect, id: string, email: string, now: Date) {
  if (dialect === "postgres") {
    return sql`
          INSERT INTO users (id, name, email, email_verified, image, created_at, updated_at)
          SELECT ${id}, '', ${email}, TRUE, NULL, CAST(${now.toISOString()} AS timestamptz),
            CAST(${now.toISOString()} AS timestamptz)
          WHERE NOT EXISTS (SELECT 1 FROM users)`;
  }
  return sql`
          INSERT INTO users (id, name, email, email_verified, image, created_at, updated_at)
          SELECT ${id}, '', ${email}, 1, NULL, ${now.toISOString()}, ${now.toISOString()}
          WHERE NOT EXISTS (SELECT 1 FROM users)`;
}

/**
 * Hashed first, so the comparison takes the same time whatever the lengths. A
 * presented token no `BOOTSTRAP_TOKEN` could be is refused before any hashing.
 */
function tokensMatch(presented: string, configured: string): boolean {
  if (!TOKEN_PATTERN.test(presented)) return false;
  return constantTimeEqual(sha256Hex(presented), sha256Hex(configured));
}

export interface BootstrapOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  dialect: SqlDialect;
  /** `BOOTSTRAP_TOKEN`, already checked by `checkBootstrapToken`; null, the route answers 404. */
  token: string | null;
  /** Only a `list` has a first user; an open installation answers 404. */
  allowlist: Allowlist;
  /** `SignInOptions.undoSignIn`. */
  undoSignIn: (userId: string) => Promise<void>;
}

/**
 * `POST /api/auth/bootstrap` (ADR 0040): the first user and their session on a
 * self-hosted installation, before mail works. A wrong token, an address off
 * the list, or an existing user all answer the same 404.
 */
export function bootstrapPlugin(options: BootstrapOptions): BetterAuthPlugin {
  return {
    id: "customer-lite-bootstrap",
    endpoints: {
      bootstrap: createAuthEndpoint("/bootstrap", { method: "POST" }, async (ctx) => {
        const body = (ctx.body ?? {}) as { token?: unknown; email?: unknown };
        if (
          options.token === null ||
          typeof body.token !== "string" ||
          typeof body.email !== "string" ||
          !tokensMatch(body.token, options.token)
        ) {
          throw new APIError("NOT_FOUND");
        }
        const email = normalizeEmail(body.email);
        if (options.allowlist.mode !== "list" || !options.allowlist.emails.has(email)) {
          throw new APIError("NOT_FOUND");
        }

        const id = crypto.randomUUID().replaceAll("-", "");
        const now = new Date();
        const inserted = await insertFirstUser(options.dialect, id, email, now).execute(options.db);
        if (inserted.numAffectedRows !== 1n) throw new APIError("NOT_FOUND");

        const user = {
          id,
          name: "",
          email,
          emailVerified: true,
          image: null,
          createdAt: now,
          updatedAt: now,
        };
        try {
          await startSession(ctx, user);
        } catch (error) {
          // A user without a session would close the route for good: remove it, so the token works again.
          // What the sign-in step wrote goes first, since it may refer to the user.
          try {
            await options.undoSignIn(id);
            await deleteUser(ctx.context, id);
          } catch (removal) {
            const name = removal instanceof Error ? removal.name : "unknown";
            logError(`bootstrap could not remove its user after a failed session: ${name}`);
          }
          throw error;
        }
        return ctx.json({ user: { id, email } });
      }),
    },
    rateLimit: [{ pathMatcher: (path) => path === "/bootstrap", window: 60, max: 3 }],
  };
}
