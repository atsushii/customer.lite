// SPDX-License-Identifier: AGPL-3.0-only
import type { PostgresSession } from "./session";

/** The schemas of ADR 0079, decision 5. */
export type SchemaName = "project" | "control" | "runtime";

/**
 * A schema's forward-only migrations: version `n` is `migrations[n - 1]`, a list
 * of statements applied in one transaction.
 */
export interface SchemaMigrations {
  readonly schema: SchemaName;
  readonly migrations: readonly (readonly string[])[];
}

// A session advisory lock in the two-key space, apart from the one-key
// transaction locks taken per project.
const LOCK = [0x436c, 1];

/**
 * Whether a runner holds the migrations' lock now, as the catalogs show it to every role: a
 * service waiting for the migrations keeps waiting while one does, even where the runner has not
 * yet given the app role its grants.
 */
export async function migrationsRunning(db: PostgresSession): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()) AND classid = $1 AND objid = $2 AND objsubid = 2 AND granted) AS running",
    LOCK,
  );
  return (rows[0] as { running: boolean }).running;
}

/**
 * A refusal of the app role `migratePostgres` was given, the role of `DATABASE_URL`, rather than
 * of the owner it runs as: the caller names the app role's setting, not the owner's.
 */
export class AppRoleError extends Error {
  override readonly name = "AppRoleError";
}

/**
 * Applies the pending migrations of each schema in turn, and records each
 * version in `runtime.schema_versions` (ADR 0079, decision 9); then gives
 * `appRole`, the role of `DATABASE_URL`, its data grants. Run it as the
 * owner role of `MIGRATION_DATABASE_URL`, over a direct connection: the session
 * lock that keeps two runners from applying a migration twice does not hold
 * through a transaction-mode pooler. Refuses a schema at a version newer than
 * `schemas` knows, which a later release wrote.
 */
export async function migratePostgres(
  db: PostgresSession,
  schemas: readonly SchemaMigrations[],
  now: number,
  appRole: string,
): Promise<void> {
  if (!PLAIN_ROLE.test(appRole)) {
    throw new AppRoleError(
      "The app role's name must be a plain role name: lower-case letters, digits, and underscores, not starting with a digit or pg_.",
    );
  }
  const { owner, exists } = (
    await db.query(
      "SELECT current_user AS owner, EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists",
      [appRole],
    )
  ).rows[0] as { owner: string; exists: boolean };
  // `public`, `current_user`, and the like are not roles in pg_roles: granting to one would reach
  // every role, or one other than the app's.
  if (!exists) throw new AppRoleError("The app role does not exist: create it before migrating.");
  if (appRole === owner) {
    throw new AppRoleError(
      "The app role must not be the migration owner: an owner of the project tables can turn row-level security off.",
    );
  }
  await db.query("SELECT pg_advisory_lock($1, $2)", LOCK);
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS runtime");
    await db.query(
      "CREATE TABLE IF NOT EXISTS runtime.schema_versions (schema_name TEXT NOT NULL, version INTEGER NOT NULL, applied_at BIGINT NOT NULL, PRIMARY KEY (schema_name, version))",
    );
    const current = new Map<SchemaName, number>();
    for (const { schema, migrations } of schemas) {
      const { rows } = await db.query(
        "SELECT coalesce(max(version), 0) AS version FROM runtime.schema_versions WHERE schema_name = $1",
        [schema],
      );
      const version = (rows[0] as { version: number }).version;
      if (version > migrations.length) {
        throw new Error(
          `The ${schema} schema is at version ${String(version)}, newer than this release's ${String(migrations.length)}: run the release that migrated it, or a later one.`,
        );
      }
      current.set(schema, version);
    }
    for (const { schema, migrations } of schemas) {
      for (let version = current.get(schema)! + 1; version <= migrations.length; version += 1) {
        await db.query("BEGIN");
        try {
          for (const statement of migrations[version - 1]!) await db.query(statement);
          await db.query(
            "INSERT INTO runtime.schema_versions (schema_name, version, applied_at) VALUES ($1, $2, $3)",
            [schema, version, now],
          );
          await db.query("COMMIT");
        } catch (error) {
          // A lost connection fails the rollback too; the first error is the one to report.
          await db.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      }
    }
    await grantAppRole(db, schemas, appRole);
  } catch (error) {
    // The session lock ends with the session, should the unlock fail too.
    await db.query("SELECT pg_advisory_unlock($1, $2)", LOCK).catch(() => undefined);
    throw error;
  }
  await db.query("SELECT pg_advisory_unlock($1, $2)", LOCK);
}

/**
 * A role name written as SQL needs no quoting: what compose's init script and the URLs use. The
 * `pg_` names are Postgres's built-in roles.
 */
const PLAIN_ROLE = /^(?!pg_)[a-z_][a-z0-9_]{0,62}$/;

/**
 * Gives the app role the data grants on every table of `runtime` and of `schemas`, and only
 * reads on `runtime.schema_versions`, which the services that wait for a version read (ADR 0079,
 * decision 7). Default privileges extend the grants to the tables a later migration adds. It
 * gives no `CREATE`, `TRUNCATE`, or ownership, so the app role can change no schema. Run under
 * the runner's lock, since two sessions granting on one object at once can fail.
 */
async function grantAppRole(
  db: PostgresSession,
  schemas: readonly SchemaMigrations[],
  appRole: string,
): Promise<void> {
  const names = [...new Set(["runtime", ...schemas.map(({ schema }) => schema)])].join(", ");
  await db.query("BEGIN");
  try {
    await db.query(`GRANT USAGE ON SCHEMA ${names} TO ${appRole}`);
    await db.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${names} TO ${appRole}`,
    );
    await db.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA ${names} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${appRole}`,
    );
    await db.query(`REVOKE INSERT, UPDATE, DELETE ON runtime.schema_versions FROM ${appRole}`);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
