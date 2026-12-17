// SPDX-License-Identifier: AGPL-3.0-only
import {
  postgresStoreDialect,
  type ControlDatabase,
  type ControlDB,
} from "@customer-lite/adapter-sql";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from "kysely";
import { withPooledSession } from "./pooled-session";
import { inSerializableTransaction, retryingSerializationFailures } from "./serializable";
import type { PostgresPool, PostgresSession } from "./session";

/** Kysely's Postgres SQL, used only to compile the shared statements. */
const compiler = new Kysely<ControlDB>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

/**
 * The search path of the control plane's sessions: Better Auth's table names and the shared
 * statements' are bare.
 */
export const CONTROL_SEARCH_PATH = "control";

/** Postgres's SQLSTATE for a row a unique index refused. */
const UNIQUE_VIOLATION = "23505";

const run = (session: PostgresSession, statement: CompiledQuery) =>
  session.query(statement.sql, [...statement.parameters]);

/**
 * The Postgres control plane as the shared control-plane stores use it (ADR 0079, decision 14):
 * each read and each write borrows one session from `pool`, the control plane's pool, whose
 * sessions default to SERIALIZABLE (decision 15) and keep the `control` schema as their search
 * path once first lent. A read is its one statement, so one SERIALIZABLE transaction of its own; a
 * write is one SERIALIZABLE transaction. Either is tried at most three times.
 */
export function postgresControlDatabase(pool: PostgresPool): ControlDatabase {
  const onControlSession = <T>(work: (session: PostgresSession) => Promise<T>) =>
    withPooledSession(pool, work, { searchPath: CONTROL_SEARCH_PATH });
  return {
    compiler,
    dialect: postgresStoreDialect,
    read: <R>(statement: CompiledQuery<R>) =>
      onControlSession((session) =>
        retryingSerializationFailures(async () => (await run(session, statement)).rows as R[]),
      ),
    batch: (statements) =>
      onControlSession((session) =>
        inSerializableTransaction(session, async (tx) => {
          const results = [];
          for (const statement of statements) {
            const { rows, rowCount } = await run(tx, statement);
            results.push({ rows, changes: rowCount ?? 0 });
          }
          return results;
        }),
      ),
    isUniqueViolation: (error) =>
      typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === UNIQUE_VIOLATION,
  };
}
