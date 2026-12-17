// SPDX-License-Identifier: AGPL-3.0-only
import {
  Kysely,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type QueryResult,
} from "kysely";

/**
 * The parameters as D1 binds them. A Date or undefined is refused by name: D1
 * would refuse undefined with a vaguer error and has no date type, so a caller
 * converts dates itself (Better Auth writes ISO strings on SQLite).
 */
export function bindable(parameters: readonly unknown[]): unknown[] {
  return parameters.map((value, index) => {
    if (value instanceof Date)
      throw new TypeError(`D1 cannot bind a Date (parameter ${index + 1})`);
    if (value === undefined)
      throw new TypeError(`D1 cannot bind undefined (parameter ${index + 1})`);
    return value;
  });
}

class D1Connection implements DatabaseConnection {
  constructor(private readonly db: D1Database) {}

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const result = await this.db
      .prepare(query.sql)
      .bind(...bindable(query.parameters))
      .all<R>();
    return { rows: result.results, numAffectedRows: BigInt(result.meta.changes) };
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("D1 does not stream query results");
  }
}

const NO_INTERACTIVE_TRANSACTIONS =
  "D1 has no interactive transactions; write with one statement or one batch";

class D1Driver implements Driver {
  constructor(private readonly db: D1Database) {}
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return new D1Connection(this.db);
  }
  async beginTransaction(): Promise<void> {
    throw new Error(NO_INTERACTIVE_TRANSACTIONS);
  }
  async commitTransaction(): Promise<void> {
    throw new Error(NO_INTERACTIVE_TRANSACTIONS);
  }
  async rollbackTransaction(): Promise<void> {
    throw new Error(NO_INTERACTIVE_TRANSACTIONS);
  }
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/**
 * SQLite's adapter, except that queries need not take turns: each runs as its own
 * D1 call. Kysely otherwise holds a lock across a query's I/O, and the Kysely
 * instance is shared by an isolate's requests, so a request canceled mid-query
 * would keep the lock for ever, and every later query would wait on a promise of
 * an ended request: on Workers that throws, or hangs. Better Auth's own D1 dialect
 * makes the same choice. The migration lock stays SQLite's no-op, which is safe only
 * because no Kysely migrator runs over D1: wrangler applies D1's SQL migrations.
 */
class D1Adapter extends SqliteAdapter {
  override get supportsMultipleConnections(): boolean {
    return true;
  }
}

/** Our own small Kysely dialect over a D1 binding (ADR 0040). */
class D1Dialect implements Dialect {
  constructor(private readonly db: D1Database) {}
  createAdapter() {
    return new D1Adapter();
  }
  createDriver(): Driver {
    return new D1Driver(this.db);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createIntrospector(db: Kysely<any>) {
    return new SqliteIntrospector(db);
  }
  createQueryCompiler() {
    return new SqliteQueryCompiler();
  }
}

/** A Kysely instance over the D1 binding: SQLite dialect, no interactive transactions. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createD1Kysely(db: D1Database): Kysely<any> {
  return new Kysely({ dialect: new D1Dialect(db) });
}
