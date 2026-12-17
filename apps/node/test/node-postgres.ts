// SPDX-License-Identifier: AGPL-3.0-only
import type pg from "pg";
import { TestServer, type TestRole } from "../../../adapters/postgres/test/real-postgres";

// A fresh database of the real-Postgres tier (ADR 0079, decision 26) as an installation has it:
// an owner role that migrations run as, and an app role that `DATABASE_URL` names.

export interface InstallationDatabase {
  readonly server: TestServer;
  readonly owner: TestRole;
  readonly app: TestRole;
  readonly name: string;
  /** `DATABASE_URL`: the app role's. */
  readonly databaseUrl: string;
  /** `MIGRATION_DATABASE_URL`: the owner role's. */
  readonly migrationDatabaseUrl: string;
  /** A superuser session on the database, as an operator's psql would be. */
  admin(): Promise<pg.Client>;
}

export async function openInstallationDatabase(
  server: TestServer,
  locale?: string,
  ctype?: string,
): Promise<InstallationDatabase> {
  const owner = await server.createRole();
  const app = await server.createRole();
  const name = await server.createDatabase(owner.name, locale, ctype);
  return {
    server,
    owner,
    app,
    name,
    databaseUrl: app.urlFor(name),
    migrationDatabaseUrl: owner.urlFor(name),
    admin: () => server.adminOn(name),
  };
}

export { TestServer, type TestRole };
