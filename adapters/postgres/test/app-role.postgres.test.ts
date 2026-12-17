// SPDX-License-Identifier: AGPL-3.0-only
import { connectPostgres } from "../src/index";
import { describeAppRoleGrants } from "./app-role-grants";
import { TestServer } from "./real-postgres";

describeAppRoleGrants(async () => {
  const server = await TestServer.open();
  const ownerRole = await server.createRole();
  const appRole = await server.createRole();
  const database = await server.createDatabase(ownerRole.name);
  const owner = await connectPostgres(
    "MIGRATION_DATABASE_URL",
    ownerRole.urlFor(database),
    "read committed",
  );
  const app = await connectPostgres("DATABASE_URL", appRole.urlFor(database), "serializable");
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
