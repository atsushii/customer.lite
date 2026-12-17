// SPDX-License-Identifier: AGPL-3.0-only
import type { ControlStore, TermsAcceptanceStore } from "@customer-lite/core";
import type { Kysely } from "kysely";
import type { SqlDialect } from "../src/options";

// The control plane the suite runs on: D1 in workerd, as the Workers wire it, or Postgres in
// Node (ADR 0079, decision 22), PGlite in `pnpm test` and a real Postgres in `pnpm
// test:postgres`. Each project's setup file sets it before any test runs.

/** A statement of `TestDatabase`, as D1 prepares one: `?` placeholders. */
export interface TestStatement {
  bind(...values: unknown[]): TestStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

/** The control database as the tests read and write it directly: D1's API, which Postgres's mirrors. */
export interface TestDatabase {
  prepare(query: string): TestStatement;
  /** Runs the statements in one transaction. */
  batch(statements: TestStatement[]): Promise<unknown>;
}

/** Sees the SQL of each statement before it runs; what it throws fails the statement. */
export type StatementHook = (sql: string) => void;

export interface ControlPlane {
  dialect: SqlDialect;
  db: TestDatabase;
  /** The adapter's database (`SignInOptions.db`), as the composition root builds it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  kysely(hook?: StatementHook): Kysely<any>;
  controlStore(hook?: StatementHook): ControlStore;
  termsAcceptances(): TermsAcceptanceStore;
  /** A stored boolean as a test's SQL writes it and a row reads it: 1 or 0 on D1, true or false on Postgres. */
  bool(value: boolean): number | boolean;
}

let current: ControlPlane | undefined;

export function setControlPlane(controlPlane: ControlPlane): void {
  current = controlPlane;
}

export function controlPlane(): ControlPlane {
  if (current === undefined) throw new Error("no control plane: the project's setup file sets it");
  return current;
}
