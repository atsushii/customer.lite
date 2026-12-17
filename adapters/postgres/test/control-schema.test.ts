// SPDX-License-Identifier: AGPL-3.0-only
import { migratePostgres, postgresControlMigrations } from "../src/index";
import { describeControlSchemaParity } from "./control-schema-parity";
import { APP_ROLE, OWNER_ROLE, openPgliteDatabase } from "./pglite";

describeControlSchemaParity(async () => {
  const database = await openPgliteDatabase();
  await database.asOwner(() =>
    migratePostgres(
      database.db,
      [{ schema: "control", migrations: postgresControlMigrations }],
      1,
      APP_ROLE,
    ),
  );
  // The cases read the catalog and change the schema as its owner.
  await database.db.exec(`RESET ROLE; SET ROLE ${OWNER_ROLE};`);
  return { owner: database.db, close: () => database.close() };
});
