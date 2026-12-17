// SPDX-License-Identifier: AGPL-3.0-only
import { migratePostgres, postgresControlMigrations } from "@customer-lite/adapter-postgres";
import { PGlite } from "@electric-sql/pglite";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** The migrated PGlite template's data directory, a gzipped tarball that pglite-setup.ts loads. */
    pgliteTemplate: Uint8Array<ArrayBuffer>;
  }
}

export const OWNER_ROLE = "customer_lite_owner";
export const APP_ROLE = "customer_lite_app";

/**
 * The PGlite project's global setup: creates the database once, with both roles and the control
 * schema migrated as the owner role, as on an installation, and dumps its data directory. Each
 * test file loads that dump instead of running initdb and every control migration again, which
 * took seconds a file under a full `pnpm check`.
 */
export default async function setup(project: TestProject): Promise<void> {
  const database = await PGlite.create();
  await database.exec(`
    CREATE ROLE ${OWNER_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE ${APP_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE ON DATABASE postgres TO ${OWNER_ROLE};
    SET ROLE ${OWNER_ROLE};
  `);
  await migratePostgres(
    database,
    [{ schema: "control", migrations: postgresControlMigrations }],
    1,
    APP_ROLE,
  );
  await database.exec("RESET ROLE;");
  const dump = await database.dumpDataDir("gzip");
  await database.close();
  project.provide("pgliteTemplate", new Uint8Array(await dump.arrayBuffer()));
}
