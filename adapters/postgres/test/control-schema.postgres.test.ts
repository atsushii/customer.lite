// SPDX-License-Identifier: AGPL-3.0-only
import { connectPostgres, migratePostgres, postgresControlMigrations } from "../src/index";
import { describeControlSchemaParity } from "./control-schema-parity";
import { TestServer } from "./real-postgres";

// The control parity checks on a real Postgres 17 as well as on PGlite, whose server is a later
// major version.
describeControlSchemaParity(async () => {
  const server = await TestServer.open();
  const ownerRole = await server.createRole();
  const appRole = await server.createRole();
  const database = await server.createDatabase(ownerRole.name);
  const owner = await connectPostgres(
    "MIGRATION_DATABASE_URL",
    ownerRole.urlFor(database),
    "read committed",
  );
  await migratePostgres(
    owner,
    [{ schema: "control", migrations: postgresControlMigrations }],
    1,
    appRole.name,
  );
  return {
    owner,
    async close() {
      await owner.end();
      await server.close();
    },
  };
});
