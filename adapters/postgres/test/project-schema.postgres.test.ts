// SPDX-License-Identifier: AGPL-3.0-only
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import { connectPostgres, migratePostgres } from "../src/index";
import { describeProjectSchemaParity } from "./project-schema-parity";
import { TestServer } from "./real-postgres";

// The parity and isolation checks on a real Postgres 17 as well as on PGlite,
// whose server is a later major version.
describeProjectSchemaParity(async () => {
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
    [{ schema: "project", migrations: postgresProjectMigrations }],
    1,
    appRole.name,
  );
  const app = await connectPostgres("DATABASE_URL", appRole.urlFor(database), "read committed");
  return {
    owner,
    app,
    appRole: appRole.name,
    async close() {
      await Promise.all([owner.end(), app.end()]);
      await server.close();
    },
  };
});
