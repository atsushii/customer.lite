// SPDX-License-Identifier: AGPL-3.0-only
import { PGlite } from "@electric-sql/pglite";
import type { TestProject } from "vitest/node";
import { APP_ROLE, OWNER_ROLE } from "./pglite";

declare module "vitest" {
  export interface ProvidedContext {
    /** The PGlite template's data directory, a gzipped tarball that `openPgliteDatabase` loads. */
    pgliteTemplate: Uint8Array<ArrayBuffer>;
  }
}

/**
 * The project's global setup: creates the PGlite tier's database once, with its two roles, and
 * dumps its data directory. `PGlite.create()` runs initdb in WebAssembly, about a second and a
 * half on an idle laptop and several under a full `pnpm check`; loading the dump takes a tenth of
 * that, so each test's database starts from it instead.
 */
export default async function setup(project: TestProject): Promise<void> {
  const database = await PGlite.create();
  await database.exec(`
    CREATE ROLE ${OWNER_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE ${APP_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE ON DATABASE postgres TO ${OWNER_ROLE};
  `);
  const dump = await database.dumpDataDir("gzip");
  await database.close();
  project.provide("pgliteTemplate", new Uint8Array(await dump.arrayBuffer()));
}
