// SPDX-License-Identifier: AGPL-3.0-only
import {
  createPostgresAuthDatabase,
  createPostgresControlStore,
  createPostgresTermsAcceptanceStore,
  type PostgresPool,
} from "@customer-lite/adapter-postgres";
import type { ControlPlane, StatementHook, TestDatabase, TestStatement } from "../control-plane";

// The suite on the Postgres control plane (ADR 0079, decision 22), as the container target wires
// it: the adapter's database from `createPostgresAuthDatabase` and the control-plane stores, all
// on one pool of the app role's sessions.

/** D1's `?` placeholders as Postgres's `$1`, `$2`, …; the tests' SQL quotes no `?`. */
const numbered = (query: string) => {
  let n = 0;
  return query.replace(/\?/g, () => `$${++n}`);
};

/** What the database's own plumbing runs on a session: the search path, and a transaction's bounds. */
const PLUMBING =
  /^(SET (LOCAL )?search_path|BEGIN|COMMIT|ROLLBACK|SELECT set_config\('search_path')/;

/** `pool`, with `hook` seeing every statement its sessions run, but the plumbing, as D1 runs none. */
function hooked(pool: PostgresPool, hook: StatementHook | undefined): PostgresPool {
  if (hook === undefined) return pool;
  return {
    async connect() {
      const session = await pool.connect();
      return {
        query(text, params) {
          if (!PLUMBING.test(text)) hook(text);
          return session.query(text, params);
        },
        release: (error) => session.release(error),
        on: session.on?.bind(session),
        removeListener: session.removeListener?.bind(session),
      };
    },
  };
}

/** Runs `work` on one session of `pool`, in one transaction with `control` on the search path. */
async function inTransaction<T>(
  pool: PostgresPool,
  work: (query: (text: string, params: unknown[]) => Promise<unknown[]>) => Promise<T>,
): Promise<T> {
  const session = await pool.connect();
  try {
    await session.query("BEGIN");
    try {
      await session.query("SET LOCAL search_path TO control");
      const result = await work(async (text, params) => (await session.query(text, params)).rows);
      await session.query("COMMIT");
      return result;
    } catch (error) {
      await session.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  } finally {
    session.release();
  }
}

class PostgresTestStatement implements TestStatement {
  constructor(
    private readonly pool: PostgresPool,
    readonly query: string,
    readonly params: unknown[] = [],
  ) {}
  bind(...values: unknown[]): TestStatement {
    return new PostgresTestStatement(this.pool, this.query, values);
  }
  rows(): Promise<unknown[]> {
    return inTransaction(this.pool, (run) => run(numbered(this.query), this.params));
  }
  async first<T>(): Promise<T | null> {
    return ((await this.rows())[0] as T | undefined) ?? null;
  }
  async all<T>(): Promise<{ results: T[] }> {
    return { results: (await this.rows()) as T[] };
  }
  run(): Promise<unknown> {
    return this.rows();
  }
}

export function postgresControlPlane(pool: PostgresPool): ControlPlane {
  const db: TestDatabase = {
    prepare: (query) => new PostgresTestStatement(pool, query),
    batch: (statements) =>
      inTransaction(pool, async (run) => {
        for (const statement of statements as PostgresTestStatement[]) {
          await run(numbered(statement.query), statement.params);
        }
      }),
  };
  return {
    dialect: "postgres",
    db,
    kysely: (hook) => createPostgresAuthDatabase(hooked(pool, hook)),
    controlStore: (hook) => createPostgresControlStore(hooked(pool, hook)),
    termsAcceptances: () => createPostgresTermsAcceptanceStore(pool),
    bool: (value) => value,
  };
}
