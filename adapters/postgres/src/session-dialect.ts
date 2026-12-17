// SPDX-License-Identifier: AGPL-3.0-only
import {
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
} from "kysely";
import type { PostgresSession } from "./session";

// Kysely's Postgres SQL over one session whose transaction the project executor opens and ends
// itself (ADR 0079, decision 10), as the Durable Object's dialect leaves transactions to its
// executor.

const NO_KYSELY_TRANSACTIONS =
  "The project executor opens and ends each transaction on its session; Kysely does not";

class SessionConnection implements DatabaseConnection {
  constructor(private readonly session: PostgresSession) {}

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const { rows, rowCount } = await this.session.query(query.sql, [...query.parameters]);
    return {
      rows: rows as R[],
      ...(rowCount == null ? {} : { numAffectedRows: BigInt(rowCount) }),
    };
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("streaming is not supported on the project executor's session");
  }
}

class SessionDriver implements Driver {
  constructor(private readonly session: PostgresSession) {}
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return new SessionConnection(this.session);
  }
  async beginTransaction(): Promise<void> {
    throw new Error(NO_KYSELY_TRANSACTIONS);
  }
  async commitTransaction(): Promise<void> {
    throw new Error(NO_KYSELY_TRANSACTIONS);
  }
  async rollbackTransaction(): Promise<void> {
    throw new Error(NO_KYSELY_TRANSACTIONS);
  }
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/** Kysely's Postgres dialect over `session`, inside a transaction its caller holds open. */
export class PostgresSessionDialect implements Dialect {
  constructor(private readonly session: PostgresSession) {}
  createAdapter() {
    return new PostgresAdapter();
  }
  createDriver(): Driver {
    return new SessionDriver(this.session);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createIntrospector(db: Kysely<any>) {
    return new PostgresIntrospector(db);
  }
  createQueryCompiler() {
    return new PostgresQueryCompiler();
  }
}
