// SPDX-License-Identifier: AGPL-3.0-only
import { createPostgresAuthDatabase, type PostgresPool } from "@customer-lite/adapter-postgres";
import { beforeEach, describe, expect, it } from "vitest";
import { createSignIn } from "../../src/index";
import { call, db, freshEmail, listOf, newHarnessState, signInOptions } from "../harness";
import { realPool } from "./real-pool";

// Two concurrent bootstraps on a real Postgres (ADR 0079, decisions 15 and 22), stepped: the
// bootstrap's insert of the first user is one statement, which checks that `users` is empty and
// inserts, at the connection's SERIALIZABLE default. The test holds each request's first try of
// that statement open in a transaction until both have checked and inserted, the widest window
// two requests' statements can share, so neither sees the other's user. Postgres fails one to
// serialize; it runs again, finds the other's user, and answers 404.

const TOKEN = "cl_boot_placeholder_token_0123456789abcdefghij";
const FIRST_USER_INSERT = /^\s*INSERT INTO users /;

beforeEach(async () => {
  await db().batch([
    db().prepare("DELETE FROM sessions"),
    db().prepare("DELETE FROM memberships"),
    db().prepare("DELETE FROM users"),
  ]);
});

/** Resolves once `count` holders have arrived, or rejects after `timeoutMs`. */
function barrier(count: number, timeoutMs = 10_000) {
  let arrived = 0;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    async arrive() {
      arrived += 1;
      if (arrived >= count) open();
      await Promise.race([
        opened,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("timed out at the barrier")), timeoutMs),
        ),
      ]);
    },
  };
}

/**
 * The real pool, except that the first try of the first user's insert on each of `requests`
 * sessions runs in an explicit transaction that commits only once every request's try has
 * checked and inserted (or failed). Records the serialization failures it saw.
 */
function steppedPool(requests: number) {
  const pool = realPool();
  const inserted = barrier(requests);
  let stepped = 0;
  const failures: string[] = [];
  const stepping: PostgresPool = {
    async connect() {
      const session = await pool.connect();
      return {
        async query(text: string, params?: unknown[]) {
          if (!FIRST_USER_INSERT.test(text) || stepped >= requests) {
            return session.query(text, params);
          }
          stepped += 1;
          await session.query("BEGIN");
          try {
            let result;
            try {
              result = await session.query(text, params);
            } finally {
              await inserted.arrive();
            }
            await session.query("COMMIT");
            return result;
          } catch (error) {
            failures.push(String((error as { code?: unknown }).code));
            await session.query("ROLLBACK").catch(() => undefined);
            throw error;
          }
        },
        release: (error?: Error) => session.release(error),
      };
    },
  };
  return { pool: stepping, failures };
}

describe("two concurrent bootstraps on Postgres", () => {
  it("make one user and one session: the other fails to serialize, runs again, and answers 404", async () => {
    const [first, second] = [freshEmail("admin"), freshEmail("admin")];
    const { pool, failures } = steppedPool(2);
    const state = newHarnessState();
    const signIn = createSignIn({
      ...signInOptions(state),
      db: createPostgresAuthDatabase(pool),
      dialect: "postgres",
      allowlist: listOf(first, second),
      bootstrapToken: TOKEN,
    });
    const h = { ...state, signIn };

    const statuses = (
      await Promise.all(
        [first, second].map((email) =>
          call(h, "/api/auth/bootstrap", { body: { token: TOKEN, email } }),
        ),
      )
    ).map((r) => r.status);

    expect(failures).toEqual(["40001"]);
    expect(statuses.sort()).toEqual([200, 404]);
    const users = await db().prepare("SELECT count(*) AS n FROM users").first<{ n: number }>();
    const sessions = await db()
      .prepare("SELECT count(*) AS n FROM sessions")
      .first<{ n: number }>();
    expect({ users: users!.n, sessions: sessions!.n }).toEqual({ users: 1, sessions: 1 });
  });
});
