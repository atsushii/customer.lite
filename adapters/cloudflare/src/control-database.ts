// SPDX-License-Identifier: AGPL-3.0-only
import { sqliteStoreDialect, type ControlDatabase } from "@customer-lite/adapter-sql";
import type { CompiledQuery } from "kysely";
import { bindable, createD1Kysely } from "./d1-dialect";

/**
 * The D1 control plane as the shared control-plane stores use it (ADR 0079, decision 14): a write
 * is one batch, which D1 runs as a transaction, and a read is one statement.
 */
export function d1ControlDatabase(db: D1Database): ControlDatabase {
  const prepare = (statement: CompiledQuery) =>
    db.prepare(statement.sql).bind(...bindable(statement.parameters));
  return {
    compiler: createD1Kysely(db),
    dialect: sqliteStoreDialect,
    async read<R>(statement: CompiledQuery<R>) {
      return (await prepare(statement).all<R>()).results;
    },
    async batch(statements) {
      const results = await db.batch(statements.map(prepare));
      return results.map((result) => ({ rows: result.results, changes: result.meta.changes }));
    },
    isUniqueViolation: (error) =>
      error instanceof Error && /UNIQUE constraint failed/.test(error.message),
  };
}
