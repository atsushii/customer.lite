// SPDX-License-Identifier: AGPL-3.0-only
import { postgresProjectMigrations } from "@customer-lite/adapter-sql/postgres";
import { migratePostgres, type PostgresSession } from "../src/index";
import { APP_ROLE, OWNER_ROLE, openPgliteDatabase } from "./pglite";
import { describeProjectSchemaParity } from "./project-schema-parity";

describeProjectSchemaParity(async () => {
  const database = await openPgliteDatabase();
  await database.asOwner(() =>
    migratePostgres(
      database.db,
      [{ schema: "project", migrations: postgresProjectMigrations }],
      1,
      APP_ROLE,
    ),
  );
  // PGlite has one session: each statement runs as the role of the session it is sent on. The
  // role changes only between transactions, since the cases never interleave the two sessions.
  let current = "";
  const as = (role: string): PostgresSession => ({
    async query(text, params) {
      if (current !== role) await database.db.exec(`SET ROLE ${role}`);
      current = role;
      return database.db.query(text, params);
    },
  });
  return {
    owner: as(OWNER_ROLE),
    app: as(APP_ROLE),
    appRole: APP_ROLE,
    close: () => database.close(),
  };
});
