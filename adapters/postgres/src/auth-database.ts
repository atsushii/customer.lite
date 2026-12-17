// SPDX-License-Identifier: AGPL-3.0-only
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type QueryResult,
} from "kysely";
import { noteCommittedWrite } from "./committed-writes";
import { jitteredWait, retryingSerializationFailures, type WaitBeforeRetry } from "./serializable";
import { CONTROL_SEARCH_PATH } from "./control-database";
import { withPooledSession } from "./pooled-session";
import type { PostgresPool } from "./session";

// The control plane as the auth adapter reads and writes it on Postgres (ADR 0079, decision 22):
// Better Auth's own statements, which it runs one at a time outside a transaction, and the
// adapter's raw SQL.

const NO_TRANSACTIONS =
  "The auth database runs each statement on its own, at the connection's SERIALIZABLE default; it opens no transaction";

/** A statement that only reads: any other is noted as a committed write of the call being served. */
const READ = /^\s*select\b/i;

class PoolConnection implements DatabaseConnection {
  constructor(
    private readonly pool: PostgresPool,
    private readonly waitBeforeRetry: WaitBeforeRetry,
  ) {}

  executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    return retryingSerializationFailures(() => this.runOnce<R>(query), this.waitBeforeRetry);
  }

  /** One try: the statement on a session borrowed for it alone, so a failed try leaves nothing behind. */
  private runOnce<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    return withPooledSession(
      this.pool,
      async (session) => {
        const { rows, rowCount } = await session.query(query.sql, [...query.parameters]);
        if (!READ.test(query.sql)) noteCommittedWrite();
        return {
          rows: rows as R[],
          ...(rowCount == null ? {} : { numAffectedRows: BigInt(rowCount) }),
        };
      },
      { searchPath: CONTROL_SEARCH_PATH },
    );
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("streaming is not supported on the auth database");
  }
}

class PoolDriver implements Driver {
  private readonly connection: PoolConnection;
  constructor(pool: PostgresPool, waitBeforeRetry: WaitBeforeRetry) {
    this.connection = new PoolConnection(pool, waitBeforeRetry);
  }
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return this.connection;
  }
  async beginTransaction(): Promise<void> {
    throw new Error(NO_TRANSACTIONS);
  }
  async commitTransaction(): Promise<void> {
    throw new Error(NO_TRANSACTIONS);
  }
  async rollbackTransaction(): Promise<void> {
    throw new Error(NO_TRANSACTIONS);
  }
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/**
 * The control plane's database as the auth adapter takes it (`SignInOptions.db`, with the
 * `postgres` dialect) over `pool`, the control plane's pool, whose connections default to
 * SERIALIZABLE (ADR 0079, decision 15). Only that pool: the `control` search path it sets stays
 * on each session after it is released, as the control-plane stores set it too. Each statement borrows a session for itself alone and
 * runs outside any transaction, as Better Auth runs them with `transaction: false`, so a single
 * statement's check and write, such as the bootstrap's insert of the first user, are serialized.
 * A statement that fails to serialize leaves nothing behind and runs again (at most three tries
 * in all); the third failure throws `StoreBusyError`, which the auth mount answers with 503, or,
 * once a statement other than a read committed in the call being served, `StoreBusyAfterWriteError`.
 */
export function createPostgresAuthDatabase(
  pool: PostgresPool,
  waitBeforeRetry: WaitBeforeRetry = jitteredWait(),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Kysely<any> {
  const dialect: Dialect = {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new PoolDriver(pool, waitBeforeRetry),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  };
  return new Kysely({ dialect });
}
