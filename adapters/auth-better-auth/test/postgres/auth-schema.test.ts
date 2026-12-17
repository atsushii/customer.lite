// SPDX-License-Identifier: AGPL-3.0-only
import {
  createPostgresAuthDatabase,
  postgresControlMigrations,
  type PostgresPool,
} from "@customer-lite/adapter-postgres";
import { unrestrictedApiAccess } from "@customer-lite/core";
import { PGlite } from "@electric-sql/pglite";
import { getMigrations } from "better-auth/db/migration";
import { afterAll, describe, expect, it } from "vitest";
import { createBetterAuth } from "../../src/better-auth";
import { controlPlane } from "../control-plane";
import { newHarnessState, SINGLE_ORIGIN, signInOptions } from "../harness";

// The control plane's Postgres baseline (adapters/postgres's control-schema.ts) holds Better
// Auth's tables as its getMigrations generates them for `postgres` from this adapter's
// configuration, MCP OAuth on (ADR 0079, decision 22). getMigrations finds nothing missing
// (lifecycle.test.ts), but it compares names only: here every column's type, nullability, and
// default is compared with what it generates into an empty `control` schema. A Better Auth
// upgrade that changes them fails here.

const opened: PGlite[] = [];
afterAll(() => Promise.all(opened.map((database) => database.close())));

/** A pool of one PGlite session, which runs one statement at a time. */
function poolOf(database: PGlite): PostgresPool {
  return {
    async connect() {
      return {
        async query(text, params) {
          const result = await database.query(text, params);
          return { rows: result.rows, rowCount: result.affectedRows ?? null };
        },
        release: () => {},
      };
    },
  };
}

/** Each column of `tables` in the `control` schema: its type, nullability, and default. */
async function columnsOf(database: PGlite, tables: readonly string[]) {
  const { rows } = await database.query<Record<string, unknown>>(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = 'control' AND table_name = ANY($1)
      ORDER BY table_name, column_name`,
    [tables],
  );
  return rows;
}

describe("the auth schema on Postgres", () => {
  it("has Better Auth's columns exactly as its getMigrations generates them", async () => {
    const empty = await PGlite.create();
    opened.push(empty);
    await empty.exec("CREATE SCHEMA control");
    const { compileMigrations, toBeCreated } = await getMigrations(
      createBetterAuth({
        ...signInOptions(newHarnessState()),
        db: createPostgresAuthDatabase(poolOf(empty)),
        dialect: "postgres",
        mcpOAuth: {
          control: controlPlane().controlStore(),
          network: fetch,
          apiAccess: unrestrictedApiAccess,
          ...SINGLE_ORIGIN,
        },
      }).options,
    );
    const tables = toBeCreated.map((table) => table.table);
    expect(tables).toContain("users");
    expect(tables).toContain("oauth_access_tokens");
    await empty.exec(`SET search_path TO control; ${await compileMigrations()}`);

    const migrated = await PGlite.create();
    opened.push(migrated);
    for (const statement of postgresControlMigrations.flat()) await migrated.exec(statement);

    const generated = await columnsOf(empty, tables);
    expect(generated.length).toBeGreaterThan(100);
    expect(await columnsOf(migrated, tables)).toEqual(generated);
  });
});
