// SPDX-License-Identifier: AGPL-3.0-only
import { createD1ControlStore, createD1Kysely } from "@customer-lite/adapter-cloudflare";
import { unrestrictedApiAccess } from "@customer-lite/core";
import { getMigrations } from "better-auth/db/migration";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createBetterAuth } from "../../src/better-auth";
import { newHarnessState, SINGLE_ORIGIN, signInOptions } from "../harness";

// The auth tables are generated from the configuration by Better Auth's
// getMigrations and checked in as a numbered control-plane migration (ADR 0040).
// A Better Auth upgrade that changes them fails here and prints the new SQL.

// With MCP OAuth on, so the migrations hold the authorization server's tables too (ADR 0051).
const optionsOver = (database: D1Database) =>
  createBetterAuth({
    ...signInOptions(newHarnessState()),
    db: createD1Kysely(database),
    mcpOAuth: {
      control: createD1ControlStore(database),
      network: fetch,
      apiAccess: unrestrictedApiAccess,
      ...SINGLE_ORIGIN,
    },
  }).options;

/** One statement without its comment lines, on one line. */
const normalize = (statement: string) =>
  statement
    .replace(/^\s*--.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();

describe("the auth schema on D1", () => {
  it("is in the control-plane migrations exactly as Better Auth generates it", async () => {
    const { compileMigrations } = await getMigrations(optionsOver(env.EMPTY_DB));
    const generated = (await compileMigrations())
      .split(/;\s*$/m)
      .map(normalize)
      .filter((s) => s !== "");
    const migrated = env.TEST_MIGRATIONS.flatMap((m) => m.queries).map((q) =>
      normalize(q.replace(/;\s*$/, "")),
    );
    // A column a later migration adds, as Better Auth generates its `alter table` (0025's
    // `sessions.sign_in_method`), is last in the generated `create table`: without it, the table
    // is the one an earlier migration created. For example, `alter table "sessions" add column
    // "sign_in_method" text` turns `create table "sessions" (…, "sign_in_method" text)` back into
    // `create table "sessions" (…)`.
    const created = generated.map((statement) =>
      migrated.reduce((table, query) => {
        const added = /^alter table ("\w+") add column (.+)$/.exec(query);
        if (added === null || !table.startsWith(`create table ${added[1]} (`)) return table;
        return table.replace(`, ${added[2]})`, ")");
      }, statement),
    );
    expect(created.filter((statement) => !migrated.includes(statement))).toEqual([]);
  });
});
