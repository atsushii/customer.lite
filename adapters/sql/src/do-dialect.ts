// SPDX-License-Identifier: AGPL-3.0-only
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
} from "kysely";

/** The part of a Durable Object's `ctx.storage.sql` this dialect uses. */
export interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): { toArray(): unknown[]; rowsWritten: number };
}

class DurableObjectSqlConnection implements DatabaseConnection {
  constructor(private readonly sql: SqlStorageLike) {}

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const cursor = this.sql.exec(query.sql, ...query.parameters);
    const rows = cursor.toArray() as R[];
    return { rows, numAffectedRows: BigInt(cursor.rowsWritten) };
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("streaming is not supported on Durable Object SQLite");
  }
}

const NO_EXPLICIT_TRANSACTIONS =
  "Durable Object SQLite rejects explicit transactions; the executor wraps each command in ctx.storage.transaction()";

class DurableObjectSqlDriver implements Driver {
  constructor(private readonly sql: SqlStorageLike) {}
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return new DurableObjectSqlConnection(this.sql);
  }
  async beginTransaction(): Promise<void> {
    throw new Error(NO_EXPLICIT_TRANSACTIONS);
  }
  async commitTransaction(): Promise<void> {
    throw new Error(NO_EXPLICIT_TRANSACTIONS);
  }
  async rollbackTransaction(): Promise<void> {
    throw new Error(NO_EXPLICIT_TRANSACTIONS);
  }
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/** Our own small Kysely dialect over `ctx.storage.sql` (ADR 0010). */
export class DurableObjectSqlDialect implements Dialect {
  constructor(private readonly sql: SqlStorageLike) {}
  createAdapter() {
    return new SqliteAdapter();
  }
  createDriver(): Driver {
    return new DurableObjectSqlDriver(this.sql);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createIntrospector(db: Kysely<any>) {
    return new SqliteIntrospector(db);
  }
  createQueryCompiler() {
    return new SqliteQueryCompiler();
  }
}
