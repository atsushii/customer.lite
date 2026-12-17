// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migratePostgres, type SchemaMigrations } from "../src/index";
import { APP_ROLE, OWNER_ROLE, openPgliteDatabase, type PgliteDatabase } from "./pglite";

const control: SchemaMigrations = {
  schema: "control",
  migrations: [
    [
      "CREATE SCHEMA control",
      "CREATE TABLE control.steps (version INTEGER NOT NULL, note TEXT NOT NULL)",
      "INSERT INTO control.steps VALUES (1, 'created')",
    ],
    ["INSERT INTO control.steps VALUES (2, 'second')"],
  ],
};
const runtime: SchemaMigrations = {
  schema: "runtime",
  migrations: [["CREATE TABLE runtime.pacing (region TEXT PRIMARY KEY)"]],
};

describe("migratePostgres", () => {
  let database: PgliteDatabase;
  beforeEach(async () => {
    database = await openPgliteDatabase();
  });
  afterEach(() => database.close());

  const migrate = (schemas: readonly SchemaMigrations[], now: number) =>
    database.asOwner(() => migratePostgres(database.db, schemas, now, APP_ROLE));
  const owner = (query: string) =>
    database.asOwner(async () => (await database.db.query(query)).rows);
  const versions = () =>
    owner(
      "SELECT schema_name, version, applied_at FROM runtime.schema_versions ORDER BY schema_name, version",
    );

  it("applies each schema's migrations in order, as the owner role, and records them", async () => {
    await migrate([control, runtime], 1_000);

    expect(await owner("SELECT version, note FROM control.steps ORDER BY version")).toEqual([
      { version: 1, note: "created" },
      { version: 2, note: "second" },
    ]);
    expect(await versions()).toEqual([
      { schema_name: "control", version: 1, applied_at: 1_000 },
      { schema_name: "control", version: 2, applied_at: 1_000 },
      { schema_name: "runtime", version: 1, applied_at: 1_000 },
    ]);
    expect(
      await owner(
        "SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname IN ('control', 'runtime')",
      ),
    ).toEqual([{ tableowner: OWNER_ROLE }]);
  });

  it("applies a migration once: a second run applies only what is new", async () => {
    await migrate([{ ...control, migrations: control.migrations.slice(0, 1) }], 1_000);
    await migrate([control], 2_000);
    await migrate([control], 3_000);

    expect(await owner("SELECT version FROM control.steps ORDER BY version")).toEqual([
      { version: 1 },
      { version: 2 },
    ]);
    expect(await versions()).toEqual([
      { schema_name: "control", version: 1, applied_at: 1_000 },
      { schema_name: "control", version: 2, applied_at: 2_000 },
    ]);
  });

  it("rolls a failing migration back whole and records nothing for it", async () => {
    const failing: SchemaMigrations = {
      schema: "control",
      migrations: [
        control.migrations[0]!,
        ["INSERT INTO control.steps VALUES (2, 'half')", "SELECT no_such_function()"],
      ],
    };
    await expect(migrate([failing], 1_000)).rejects.toThrow(/no_such_function/);

    expect(await owner("SELECT version FROM control.steps")).toEqual([{ version: 1 }]);
    expect(await versions()).toEqual([{ schema_name: "control", version: 1, applied_at: 1_000 }]);
    // The session is usable afterwards, and its migration lock was released.
    await migrate([control], 2_000);
    expect(
      await owner("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'"),
    ).toEqual([{ n: 0 }]);
  });

  it("refuses a schema at a newer version than this release knows", async () => {
    await migrate([control], 1_000);
    await expect(
      migrate([{ ...control, migrations: control.migrations.slice(0, 1) }], 2_000),
    ).rejects.toThrow("The control schema is at version 2, newer than this release's 1");
  });

  it("refuses before applying anything when a later schema is newer", async () => {
    await migrate([runtime], 1_000);
    await expect(migrate([control, { ...runtime, migrations: [] }], 2_000)).rejects.toThrow(
      "The runtime schema is at version 1, newer than this release's 0",
    );
    expect(await owner("SELECT to_regnamespace('control') IS NULL AS absent")).toEqual([
      { absent: true },
    ]);
  });
});
