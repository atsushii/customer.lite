// SPDX-License-Identifier: AGPL-3.0-only
import type { CompiledQuery, Kysely } from "kysely";
import type { StoreDialect } from "./store-dialect";

// The control plane's database as the shared control-plane stores use it (ADR 0079, decision 14):
// statements are built once, compiled in the target's SQL, and run by the target, as one D1 batch
// on Cloudflare and as one SERIALIZABLE transaction on Postgres (decision 15).

/** The control-plane tables the shared stores build statements on with Kysely's query builder. */
export interface ControlDB {
  api_keys: {
    id: string;
    key_hash: string;
    project_id: string;
    prefix: string;
    last4: string;
    created_by: string | null;
    create_idempotency_key: string | null;
    created_at: number;
    revoked_at: number | null;
    name: string | null;
    last_used_at: number | null;
  };
  terms_acceptances: {
    user_id: string;
    version: string;
    accepted_at: number;
    sign_in_method: string | null;
  };
}

/** What one statement of a write did: the rows it returned, and how many rows it changed. */
export interface StatementResult {
  rows: unknown[];
  changes: number;
}

export interface ControlDatabase {
  /** Kysely in the target's SQL, used only to compile statements, never to run them. */
  readonly compiler: Kysely<ControlDB>;
  readonly dialect: StoreDialect;
  /** Runs one read. */
  read<R>(statement: CompiledQuery<R>): Promise<R[]>;
  /**
   * Runs `statements` in order as one transaction, and answers each one's result: one D1 batch,
   * or one SERIALIZABLE transaction on Postgres, tried again on a serialization failure.
   */
  batch(statements: readonly CompiledQuery[]): Promise<StatementResult[]>;
  /** Whether `error`, thrown by `batch`, is a unique index's refusal of a row. */
  isUniqueViolation(error: unknown): boolean;
}

/** The first row a statement returned, read as `T`. */
export const firstRow = <T>(result: StatementResult | undefined) =>
  result?.rows[0] as T | undefined;

/** Whether an `EXISTS` read as a column holds: `1` on SQLite, `true` on Postgres. */
export const isTrue = (value: unknown) => value === 1 || value === true;
